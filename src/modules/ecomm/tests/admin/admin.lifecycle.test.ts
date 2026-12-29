import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../../app.js";
import { initDb, pool } from "../../../../db.js";
import { signAccessToken } from "../../../auth/auth.utils.js";
import { createEcommTestFixture } from "../test-helpers.js";

describe("Admin lifecycle endpoints", () => {
  let fixture: Awaited<ReturnType<typeof createEcommTestFixture>> | undefined;

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  afterAll(async () => {
    await pool.end();
  });

  function adminAuthHeader() {
    const token = signAccessToken({
      userId: fixture!.userId,
      role: "admin",
    });
    return { Authorization: `Bearer ${token}` };
  }

  async function createOrder(status: "pending" | "paid") {
    const result = await pool.query(
      `INSERT INTO orders (user_id, status, total_amount_cents)
       VALUES ($1, $2, 2500)
       RETURNING id`,
      [fixture!.userId, status]
    );
    return result.rows[0].id as number;
  }

  it("discontinues and restores a product while recording both actions", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct();

    const discontinued = await request(app)
      .delete(`/api/admin/products/${productId}`)
      .set(adminAuthHeader());

    expect(discontinued.status).toBe(200);
    expect(discontinued.body.product.deleted_at).toBeTruthy();

    const restored = await request(app)
      .patch(`/api/admin/products/${productId}/restore`)
      .set(adminAuthHeader());

    expect(restored.status).toBe(200);
    expect(restored.body.product.deleted_at).toBeNull();

    const auditRows = await pool.query(
      `SELECT action FROM admin_audit_logs
       WHERE admin_id = $1 AND entity_id = $2
       ORDER BY id`,
      [fixture.userId, productId]
    );
    expect(auditRows.rows.map((row) => row.action)).toEqual([
      "product.discontinued",
      "product.restored",
    ]);
  });

  it("returns 404 when discontinuing or restoring a product in the wrong state", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct();

    const alreadyActive = await request(app)
      .patch(`/api/admin/products/${productId}/restore`)
      .set(adminAuthHeader());
    expect(alreadyActive.status).toBe(404);

    const discontinued = await request(app)
      .delete(`/api/admin/products/${productId}`)
      .set(adminAuthHeader());
    expect(discontinued.status).toBe(200);

    const alreadyDiscontinued = await request(app)
      .delete(`/api/admin/products/${productId}`)
      .set(adminAuthHeader());
    expect(alreadyDiscontinued.status).toBe(404);
  });

  it("allows paid orders to ship and shipped orders to be delivered", async () => {
    fixture = await createEcommTestFixture();
    const orderId = await createOrder("paid");

    const shipped = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set(adminAuthHeader())
      .send({ order_status: "shipped" });

    expect(shipped.status).toBe(200);
    expect(shipped.body.order.status).toBe("shipped");

    const delivered = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set(adminAuthHeader())
      .send({ order_status: "delivered" });

    expect(delivered.status).toBe(200);
    expect(delivered.body.order.status).toBe("delivered");

    const statusAudit = await pool.query(
      `SELECT old_value, new_value
       FROM admin_audit_logs
       WHERE admin_id = $1 AND entity_type = 'order' AND entity_id = $2
       ORDER BY id`,
      [fixture.userId, orderId]
    );
    expect(statusAudit.rows).toEqual([
      { old_value: { status: "paid" }, new_value: { status: "shipped" } },
      { old_value: { status: "shipped" }, new_value: { status: "delivered" } },
    ]);
  });

  it("rejects invalid order statuses and disallowed transitions", async () => {
    fixture = await createEcommTestFixture();
    const orderId = await createOrder("pending");

    const invalidStatus = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set(adminAuthHeader())
      .send({ order_status: "cancelled" });
    expect(invalidStatus.status).toBe(400);

    const invalidTransition = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set(adminAuthHeader())
      .send({ order_status: "delivered" });
    expect(invalidTransition.status).toBe(409);

    const currentOrder = await pool.query(
      "SELECT status FROM orders WHERE id = $1",
      [orderId]
    );
    expect(currentOrder.rows[0].status).toBe("pending");
  });

  it("rejects malformed product and order IDs", async () => {
    fixture = await createEcommTestFixture();

    const removeResponse = await request(app)
      .delete("/api/admin/products/not-a-number")
      .set(adminAuthHeader());
    const restoreResponse = await request(app)
      .patch("/api/admin/products/not-a-number/restore")
      .set(adminAuthHeader());
    const orderResponse = await request(app)
      .patch("/api/admin/orders/not-a-number/status")
      .set(adminAuthHeader())
      .send({ order_status: "shipped" });

    expect(removeResponse.status).toBe(400);
    expect(restoreResponse.status).toBe(400);
    expect(orderResponse.status).toBe(400);
  });

  it("provides paginated admin product, category, and order lists", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ name: "Admin list product" });
    const orderId = await createOrder("paid");
    const auth = adminAuthHeader();

    const products = await request(app)
      .get("/api/admin/products?status=active&q=Admin%20list%20product")
      .set(auth);
    expect(products.status).toBe(200);
    expect(products.body.products.some((product: { id: number }) => product.id === productId)).toBe(true);

    const categories = await request(app).get("/api/admin/categories").set(auth);
    expect(categories.status).toBe(200);
    expect(categories.body.categories.some((category: { id: number }) => category.id === fixture!.categoryId)).toBe(true);

    const orders = await request(app).get("/api/admin/orders?status=paid").set(auth);
    expect(orders.status).toBe(200);
    expect(orders.body.orders.some((order: { id: number }) => order.id === orderId)).toBe(true);
    expect(orders.body.pagination.limit).toBe(20);

    const detail = await request(app).get(`/api/admin/orders/${orderId}`).set(auth);
    expect(detail.status).toBe(200);
    expect(detail.body.order).toMatchObject({
      id: orderId,
      customer_email: expect.stringContaining("@example.test"),
    });
  });

  it("keeps admin lists inaccessible to customers and unauthenticated callers", async () => {
    fixture = await createEcommTestFixture();
    const customerResponse = await request(app).get("/api/admin/products")
      .set("Authorization", `Bearer ${fixture.token}`);
    const anonymousResponse = await request(app).get("/api/admin/products");

    expect(customerResponse.status).toBe(403);
    expect(anonymousResponse.status).toBe(401);
  });
});
