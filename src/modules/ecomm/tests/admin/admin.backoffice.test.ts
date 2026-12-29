import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../../app.js";
import { initDb, pool } from "../../../../db.js";
import { signAccessToken } from "../../../auth/auth.utils.js";
import { createEcommTestFixture } from "../test-helpers.js";

describe("Back office: stock adjustments, audit log, list filters", () => {
  let fixture: Awaited<ReturnType<typeof createEcommTestFixture>>;
  const admin = () => ({ Authorization: `Bearer ${signAccessToken({ userId: fixture.userId, role: "admin" })}` });

  beforeAll(() => initDb());
  afterEach(async () => {
    await fixture?.cleanup();
  });
  afterAll(() => pool.end());

  const adjust = (productId: number, body: Record<string, unknown>) =>
    request(app).post(`/api/admin/products/${productId}/stock-adjustments`).set(admin()).send(body);

  it("adds a signed amount to the current stock and records the reason", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ stockQuantity: 10 });

    const up = await adjust(productId, { delta: 5, reason: "restock" });
    expect(up.status).toBe(200);
    expect(up.body.product.stock_quantity).toBe(15);
    const down = await adjust(productId, { delta: -3, reason: "damage" });
    expect(down.body.product.stock_quantity).toBe(12);

    const log = await pool.query(
      "SELECT action, old_value, new_value FROM admin_audit_logs WHERE admin_id = $1 AND entity_id = $2 ORDER BY id",
      [fixture.userId, productId]
    );
    expect(log.rows).toEqual([
      { action: "product.stock_adjusted", old_value: { stock_quantity: 10 }, new_value: { stock_quantity: 15, delta: 5, reason: "restock" } },
      { action: "product.stock_adjusted", old_value: { stock_quantity: 15 }, new_value: { stock_quantity: 12, delta: -3, reason: "damage" } },
    ]);
  });

  it("applies simultaneous adjustments from two people without losing either", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ stockQuantity: 10 });
    const results = await Promise.all([
      adjust(productId, { delta: 4, reason: "restock" }),
      adjust(productId, { delta: 6, reason: "return" }),
      adjust(productId, { delta: -2, reason: "correction" }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const stock = await pool.query("SELECT stock_quantity FROM products WHERE id = $1", [productId]);
    expect(stock.rows[0].stock_quantity).toBe(18);
  });

  it("refuses to go below zero, reporting the current stock, and writes nothing", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ stockQuantity: 2 });
    const response = await adjust(productId, { delta: -3, reason: "shrinkage" });
    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ code: "STOCK_BELOW_ZERO", details: { current: 2 } });
    const stock = await pool.query("SELECT stock_quantity FROM products WHERE id = $1", [productId]);
    expect(stock.rows[0].stock_quantity).toBe(2);
    const log = await pool.query("SELECT 1 FROM admin_audit_logs WHERE admin_id = $1", [fixture.userId]);
    expect(log.rowCount).toBe(0);
  });

  it("validates the amount, the reason and the product", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ stockQuantity: 2 });
    for (const delta of [0, 1.5, "3", null, 1_000_000]) {
      const bad = await adjust(productId, { delta, reason: "restock" });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe("INVALID_DELTA");
    }
    const noReason = await adjust(productId, { delta: 1, reason: "because" });
    expect(noReason.status).toBe(400);
    expect(noReason.body.code).toBe("VALIDATION_FAILED");
    expect((await adjust(2_000_000_000, { delta: 1, reason: "restock" })).status).toBe(404);

    await request(app).delete(`/api/admin/products/${productId}`).set(admin());
    expect((await adjust(productId, { delta: 1, reason: "restock" })).status).toBe(404);
  });

  it("keeps shoppers out of the adjustment and audit endpoints", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct();
    const shopper = { Authorization: `Bearer ${fixture.token}` };
    const a = await request(app).post(`/api/admin/products/${productId}/stock-adjustments`).set(shopper).send({ delta: 1, reason: "restock" });
    const b = await request(app).get("/api/admin/audit-logs").set(shopper);
    expect([a.status, b.status]).toEqual([403, 403]);
    expect(a.body.code).toBe("FORBIDDEN");
  });

  it("lists audit entries with who and what, filtered by kind, person and search", async () => {
    fixture = await createEcommTestFixture();
    await pool.query("UPDATE users SET name = 'Audit Tester' WHERE id = $1", [fixture.userId]);
    const productId = await fixture.createProduct({ name: "Audit Lamp", priceCents: 4200, stockQuantity: 5 });
    await adjust(productId, { delta: 2, reason: "restock" });
    await request(app).patch(`/api/admin/products/${productId}`).set(admin()).send({ price_cents: 3900 });
    await request(app).delete(`/api/admin/products/${productId}`).set(admin());

    const all = await request(app).get(`/api/admin/audit-logs?admin_id=${fixture.userId}`).set(admin());
    expect(all.status).toBe(200);
    expect(all.body.kind_counts).toMatchObject({ all: 3, stock: 1, price: 1, archive: 1, status: 0 });
    expect(all.body.entries[0]).toMatchObject({ kind: "archive", admin_name: "Audit Tester", target_label: "Audit Lamp", entity_id: productId });
    expect(all.body.admins).toContainEqual({ id: fixture.userId, name: "Audit Tester" });

    const price = await request(app).get(`/api/admin/audit-logs?admin_id=${fixture.userId}&kind=price`).set(admin());
    expect(price.body.entries).toHaveLength(1);
    expect(price.body.entries[0].old_value.price_cents).toBe(4200);
    expect(price.body.entries[0].new_value.price_cents).toBe(3900);
    // Chip counts ignore the kind filter.
    expect(price.body.kind_counts.all).toBe(3);

    const byName = await request(app).get(`/api/admin/audit-logs?admin_id=${fixture.userId}&q=audit%20lamp`).set(admin());
    expect(byName.body.entries).toHaveLength(3);
    const byRef = await request(app).get(`/api/admin/audit-logs?admin_id=${fixture.userId}&q=prd_${productId}`).set(admin());
    expect(byRef.body.entries).toHaveLength(3);
    const none = await request(app).get(`/api/admin/audit-logs?admin_id=${fixture.userId}&q=nothing-like-this`).set(admin());
    expect(none.body.entries).toHaveLength(0);

    expect((await request(app).get("/api/admin/audit-logs?kind=bogus").set(admin())).status).toBe(400);
  });

  it("describes order entries by customer and never edits the log", async () => {
    fixture = await createEcommTestFixture();
    await pool.query("UPDATE users SET name = 'Order Person' WHERE id = $1", [fixture.userId]);
    const order = await pool.query(
      "INSERT INTO orders (user_id, status, total_amount_cents) VALUES ($1, 'paid', 2500) RETURNING id", [fixture.userId]);
    const orderId = order.rows[0].id as number;
    const shipped = await request(app).patch(`/api/admin/orders/${orderId}/status`).set(admin()).send({ order_status: "shipped" });
    expect(shipped.status).toBe(200);

    const log = await request(app).get(`/api/admin/audit-logs?admin_id=${fixture.userId}&kind=status`).set(admin());
    expect(log.body.entries[0]).toMatchObject({
      action: "order.status_updated", target_label: "Order for Order Person", entity_id: orderId,
      old_value: { status: "paid" }, new_value: { status: "shipped" },
    });
    // There is no route that changes or removes entries.
    expect((await request(app).delete(`/api/admin/audit-logs/${log.body.entries[0].id}`).set(admin())).status).toBe(404);
  });

  it("adds counts, open carts and past orders to the product list", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ name: "Counted Kettle", stockQuantity: 5 });
    const cart = await pool.query("INSERT INTO carts (user_id) VALUES ($1) RETURNING id", [fixture.userId]);
    await pool.query("INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 1)", [cart.rows[0].id, productId]);
    const order = await pool.query("INSERT INTO orders (user_id, status, total_amount_cents) VALUES ($1, 'paid', 1200) RETURNING id", [fixture.userId]);
    await pool.query("INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents, product_name) VALUES ($1, $2, 1, 1200, 'Counted Kettle')", [order.rows[0].id, productId]);

    const list = await request(app).get("/api/admin/products?q=Counted%20Kettle&status=all").set(admin());
    expect(list.status).toBe(200);
    expect(list.body.products[0]).toMatchObject({ id: productId, open_carts: 1, past_orders: 1 });
    expect(list.body.counts).toEqual({ active: 1, discontinued: 0, all: 1 });

    await request(app).delete(`/api/admin/products/${productId}`).set(admin());
    const after = await request(app).get("/api/admin/products?q=Counted%20Kettle&status=active").set(admin());
    expect(after.body.products).toHaveLength(0);
    expect(after.body.counts).toEqual({ active: 0, discontinued: 1, all: 1 });
  });

  it("searches orders by number or customer, filters by date, and counts by status", async () => {
    fixture = await createEcommTestFixture();
    await pool.query("UPDATE users SET name = 'Searchable Sam' WHERE id = $1", [fixture.userId]);
    const productId = await fixture.createProduct({ name: "Order Search Item" });
    const place = async (status: string, createdAt: string) => {
      const row = await pool.query(
        `INSERT INTO orders (user_id, status, total_amount_cents, shipping_address, created_at)
         VALUES ($1, $2, 3000, '{"city":"Portland"}'::jsonb, $3) RETURNING id`, [fixture.userId, status, createdAt]);
      await pool.query(
        "INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents, product_name) VALUES ($1, $2, 2, 1500, 'Order Search Item'), ($1, $2, 1, 1500, 'Second Line')",
        [row.rows[0].id, productId]);
      return row.rows[0].id as number;
    };
    const recent = await place("paid", new Date().toISOString());
    const old = await place("shipped", "2020-01-01T00:00:00Z");

    const byName = await request(app).get("/api/admin/orders?q=searchable%20sam").set(admin());
    expect(byName.body.orders.map((o: { id: number }) => o.id).sort()).toEqual([recent, old].sort());
    expect(byName.body.orders[0]).toMatchObject({ customer_name: "Searchable Sam", item_count: 2, first_item: { name: "Order Search Item" } });
    expect(byName.body.counts).toMatchObject({ all: 2, paid: 1, shipped: 1, pending: 0 });

    const byId = await request(app).get(`/api/admin/orders?q=ORD-${recent}`).set(admin());
    expect(byId.body.orders.map((o: { id: number }) => o.id)).toContain(recent);
    expect(byId.body.orders.every((o: { id: number }) => String(o.id).startsWith(String(recent)))).toBe(true);

    const since = await request(app).get(`/api/admin/orders?q=searchable%20sam&from=2024-01-01`).set(admin());
    expect(since.body.orders.map((o: { id: number }) => o.id)).toEqual([recent]);
    expect(since.body.counts.all).toBe(1);

    const shippedOnly = await request(app).get("/api/admin/orders?q=searchable%20sam&status=shipped").set(admin());
    expect(shippedOnly.body.orders.map((o: { id: number }) => o.id)).toEqual([old]);
    // Counts ignore the status filter.
    expect(shippedOnly.body.counts.all).toBe(2);

    expect((await request(app).get("/api/admin/orders?from=not-a-date").set(admin())).status).toBe(400);

    const detail = await request(app).get(`/api/admin/orders/${recent}`).set(admin());
    expect(detail.body.order.customer_name).toBe("Searchable Sam");
    expect(detail.body.order.items.map((i: { name: string }) => i.name)).toEqual(["Order Search Item", "Second Line"]);
  });

  it("counts live and archived products per category", async () => {
    fixture = await createEcommTestFixture();
    const live = await fixture.createProduct({ name: "Cat live" });
    const archived = await fixture.createProduct({ name: "Cat archived" });
    await request(app).delete(`/api/admin/products/${archived}`).set(admin());
    const name = (await pool.query("SELECT name FROM categories WHERE id = $1", [fixture.categoryId])).rows[0].name as string;

    const list = await request(app).get(`/api/admin/categories?q=${encodeURIComponent(name)}`).set(admin());
    expect(list.body.categories[0]).toMatchObject({ id: fixture.categoryId, product_count: 1, all_product_count: 2 });
    expect(live).toBeGreaterThan(0);
  });
});
