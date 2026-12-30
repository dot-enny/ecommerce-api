import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";

const mocks = vi.hoisted(() => {
  const redisValues = new Map<string, string>();
  let paymentIntentSequence = 0;

  return {
    redisValues,
    stripe: {
      paymentIntents: {
        create: vi.fn(async () => {
          paymentIntentSequence += 1;
          return {
            id: `pi_test_${paymentIntentSequence}`,
            client_secret: `pi_test_${paymentIntentSequence}_secret`,
          };
        }),
        cancel: vi.fn(),
        retrieve: vi.fn(),
      },
    },
    redis: {
      set: vi.fn(async (key: string, value: string, ...args: string[]) => {
        if (args.includes("NX") && redisValues.has(key)) {
          return null;
        }

        redisValues.set(key, value);
        return "OK";
      }),
      get: vi.fn(async (key: string) => redisValues.get(key) ?? null),
      del: vi.fn(async (key: string) => Number(redisValues.delete(key))),
    },
  };
});

vi.mock("../../../lib/stripe", () => ({ stripe: mocks.stripe }));
vi.mock("../../../redis", () => ({ redis: mocks.redis }));

import app from "../../../app.js";
import { pool, initDb } from "../../../db.js";
import { signAccessToken } from "../../auth/auth.utils.js";
import { createEcommTestFixture } from "./test-helpers.js";

describe("Checkout concurrency and idempotency", () => {
  const fixtures: Awaited<ReturnType<typeof createEcommTestFixture>>[] = [];
  const shippingAddress = {
    recipient_name: "Test Buyer",
    address_line_1: "1 Test Street",
    city: "Test City",
    region: "CA",
    postal_code: "90001",
    country: "US",
  };

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    for (const fixture of fixtures.splice(0).reverse()) {
      await fixture.cleanup();
    }
    mocks.redisValues.clear();
    mocks.stripe.paymentIntents.create.mockClear();
  });

  afterAll(async () => {
    await pool.end();
  });

  it("does not oversell when ten users checkout the last three units concurrently", async () => {
    const productOwner = await createEcommTestFixture();
    fixtures.push(productOwner);
    const productId = await productOwner.createProduct({
      name: "Limited stock keyboard",
      priceCents: 15000,
      stockQuantity: 3,
    });

    const buyers = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const buyer = await createEcommTestFixture();
        fixtures.push(buyer);
        return buyer;
      })
    );

    await Promise.all(
      buyers.map(async (buyer) => {
        const cartResult = await pool.query(
          "INSERT INTO carts (user_id) VALUES ($1) RETURNING id",
          [buyer.userId]
        );
        await pool.query(
          "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 1)",
          [cartResult.rows[0].id, productId]
        );
      })
    );

    const responses = await Promise.all(
      buyers.map((buyer) =>
        request(app)
          .post("/api/orders/checkout")
          .set("Authorization", `Bearer ${buyer.token}`)
          .set("Idempotency-Key", randomUUID())
          .send({ shipping_address: shippingAddress })
      )
    );

    expect(responses.filter((response) => response.status === 201)).toHaveLength(3);
    expect(responses.filter((response) => response.status === 409)).toHaveLength(7);

    const productResult = await pool.query(
      "SELECT stock_quantity FROM products WHERE id = $1",
      [productId]
    );
    expect(productResult.rows[0].stock_quantity).toBe(0);

    const buyerIds = buyers.map((buyer) => buyer.userId);
    const orderResult = await pool.query(
      "SELECT id FROM orders WHERE user_id = ANY($1::int[])",
      [buyerIds]
    );
    expect(orderResult.rows).toHaveLength(3);
  });

  it("replays the same order for the same idempotency key without deducting stock twice", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const productId = await fixture.createProduct({
      name: "Idempotency test keyboard",
      priceCents: 15000,
      stockQuantity: 3,
    });

    const cartResult = await pool.query(
      "INSERT INTO carts (user_id) VALUES ($1) RETURNING id",
      [fixture.userId]
    );
    await pool.query(
      "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 2)",
      [cartResult.rows[0].id, productId]
    );

    const idempotencyKey = randomUUID();
    const sendCheckout = () =>
      request(app)
        .post("/api/orders/checkout")
        .set("Authorization", `Bearer ${fixture.token}`)
        .set("Idempotency-Key", idempotencyKey)
        .send({ shipping_address: shippingAddress });

    const first = await sendCheckout();
    const replay = await sendCheckout();

    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
    expect(mocks.stripe.paymentIntents.create).toHaveBeenCalledTimes(1);

    const productResult = await pool.query(
      "SELECT stock_quantity FROM products WHERE id = $1",
      [productId]
    );
    expect(productResult.rows[0].stock_quantity).toBe(1);

    const ordersResult = await pool.query(
      "SELECT id FROM orders WHERE user_id = $1",
      [fixture.userId]
    );
    expect(ordersResult.rows).toHaveLength(1);
    const path = "/api/orders/"+first.body.orderId;
    mocks.stripe.paymentIntents.retrieve.mockResolvedValue({
      amount:30000,currency:"usd",client_secret:"resume_secret",status:"requires_payment_method"
    });
    const other = await createEcommTestFixture();
    fixtures.push(other);
    expect((await request(app).post(path+"/payment").set("Authorization","Bearer "+other.token)).status).toBe(404);
    const resume = await request(app).post(path+"/payment").set("Authorization","Bearer "+fixture.token);
    expect(resume.body).toEqual({clientSecret:"resume_secret"});
    const intent = mocks.stripe.paymentIntents.retrieve.mock.calls[0][0];
    mocks.stripe.paymentIntents.cancel.mockResolvedValue({id:intent,status:"canceled"});
    const cancelled = await request(app).post(path+"/cancel").set("Authorization","Bearer "+fixture.token);
    expect(cancelled.status).toBe(200);
    expect((await request(app).post(path+"/payment").set("Authorization","Bearer "+fixture.token)).status).toBe(409);
    expect((await pool.query("SELECT stock_quantity FROM products WHERE id=$1",[productId])).rows[0].stock_quantity).toBe(3);
  });

  it("exposes order history and keeps purchased names and shipping details as snapshots", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const productId = await fixture.createProduct({
      name: "Original order item name",
      priceCents: 3200,
      stockQuantity: 2,
    });
    const cartResult = await pool.query(
      "INSERT INTO carts (user_id) VALUES ($1) RETURNING id",
      [fixture.userId]
    );
    await pool.query(
      "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 1)",
      [cartResult.rows[0].id, productId]
    );

    const checkout = await request(app)
      .post("/api/orders/checkout")
      .set("Authorization", `Bearer ${fixture.token}`)
      .set("Idempotency-Key", randomUUID())
      .send({ shipping_address: shippingAddress });
    expect(checkout.status).toBe(201);

    await pool.query("UPDATE products SET name = 'Current catalog name' WHERE id = $1", [productId]);
    const detail = await request(app)
      .get(`/api/orders/${checkout.body.orderId}`)
      .set("Authorization", `Bearer ${fixture.token}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      shipping_address: shippingAddress,
      items: [{ name: "Original order item name", unitPriceCents: 3200 }],
    });

    const history = await request(app)
      .get("/api/orders")
      .set("Authorization", `Bearer ${fixture.token}`);
    expect(history.status).toBe(200);
    expect(history.body.orders).toHaveLength(1);
    expect(history.body.orders[0].id).toBe(checkout.body.orderId);
    // The list carries each order's lines as sold, so a page needs no follow-up requests.
    expect(history.body.orders[0].item_count).toBe(1);
    expect(history.body.orders[0].items).toEqual([
      { productId, name: "Original order item name", quantity: 1, unitPriceCents: 3200 },
    ]);
  });

  it("rejects checkout when a cart contains a discontinued product", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const productId = await fixture.createProduct({
      name: "Discontinued checkout product",
      priceCents: 1500,
      stockQuantity: 4,
    });
    const cartResult = await pool.query(
      "INSERT INTO carts (user_id) VALUES ($1) RETURNING id",
      [fixture.userId]
    );
    await pool.query(
      "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 1)",
      [cartResult.rows[0].id, productId]
    );

    const adminToken = signAccessToken({
      userId: fixture.userId,
      role: "admin",
    });
    const discontinued = await request(app)
      .delete(`/api/admin/products/${productId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(discontinued.status).toBe(200);

    const checkout = await request(app)
      .post("/api/orders/checkout")
      .set("Authorization", `Bearer ${fixture.token}`)
      .set("Idempotency-Key", randomUUID())
      .send({ shipping_address: shippingAddress });

    expect(checkout.status).toBe(409);
    expect(checkout.body.error).toContain("no longer available");
    expect(mocks.stripe.paymentIntents.create).not.toHaveBeenCalled();

    const cartItem = await pool.query(
      "SELECT id FROM cart_items WHERE cart_id = $1 AND product_id = $2",
      [cartResult.rows[0].id, productId]
    );
    expect(cartItem.rows).toHaveLength(1);
  });

  async function cartWith(fixture: Awaited<ReturnType<typeof createEcommTestFixture>>, lines: { productId: number; quantity: number }[]) {
    const cart = await pool.query("INSERT INTO carts (user_id) VALUES ($1) RETURNING id", [fixture.userId]);
    for (const line of lines) {
      await pool.query("INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, $3)", [
        cart.rows[0].id,
        line.productId,
        line.quantity,
      ]);
    }
  }

  const place = (token: string, body: Record<string, unknown>) =>
    request(app)
      .post("/api/orders/checkout")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", randomUUID())
      .send({ shipping_address: shippingAddress, ...body });

  it("reports every failing line at once as STOCK_CONFLICT and changes nothing", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const short = await fixture.createProduct({ name: "Conflict short", priceCents: 1000, stockQuantity: 1 });
    const gone = await fixture.createProduct({ name: "Conflict gone", priceCents: 1000, stockQuantity: 0 });
    const fine = await fixture.createProduct({ name: "Conflict fine", priceCents: 1000, stockQuantity: 5 });
    await cartWith(fixture, [
      { productId: short, quantity: 2 },
      { productId: gone, quantity: 1 },
      { productId: fine, quantity: 1 },
    ]);

    const response = await place(fixture.token, {});

    expect(response.status).toBe(409);
    expect(response.body.code).toBe("STOCK_CONFLICT");
    expect(response.body.details.conflicts).toEqual([
      { product_id: short, name: "Conflict short", requested: 2, available: 1, reason: "insufficient" },
      { product_id: gone, name: "Conflict gone", requested: 1, available: 0, reason: "sold_out" },
    ]);
    const stock = await pool.query("SELECT stock_quantity FROM products WHERE id = $1", [fine]);
    expect(stock.rows[0].stock_quantity).toBe(5);
    expect(mocks.stripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("rejects a checkout whose expected total no longer matches, and accepts a matching one", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const productId = await fixture.createProduct({ name: "Repriced", priceCents: 1000, stockQuantity: 5 });
    await cartWith(fixture, [{ productId, quantity: 2 }]);
    await pool.query("UPDATE products SET price_cents = 1100 WHERE id = $1", [productId]);

    const stale = await place(fixture.token, { expected_total_cents: 2000 });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: "TOTAL_CHANGED", details: { was: 2000, now: 2200 } });
    expect(mocks.stripe.paymentIntents.create).not.toHaveBeenCalled();
    const untouched = await pool.query("SELECT stock_quantity FROM products WHERE id = $1", [productId]);
    expect(untouched.rows[0].stock_quantity).toBe(5);

    const current = await place(fixture.token, { expected_total_cents: 2200 });
    expect(current.status).toBe(201);
    expect(current.body.totalAmountCents).toBe(2200);

    const invalid = await place(fixture.token, { expected_total_cents: "22.00" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("VALIDATION_FAILED");
  });

  it("does not let a staff account place an order", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const productId = await fixture.createProduct({ stockQuantity: 3 });
    await cartWith(fixture, [{ productId, quantity: 1 }]);
    const staffToken = signAccessToken({ userId: fixture.userId, role: "admin" });

    const response = await place(staffToken, {});

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
    const stock = await pool.query("SELECT stock_quantity FROM products WHERE id = $1", [productId]);
    expect(stock.rows[0].stock_quantity).toBe(3);
  });

  it("requires a valid shipping address before reserving inventory or contacting Stripe", async () => {
    const fixture = await createEcommTestFixture();
    fixtures.push(fixture);
    const response = await request(app)
      .post("/api/orders/checkout")
      .set("Authorization", `Bearer ${fixture.token}`)
      .set("Idempotency-Key", randomUUID())
      .send({ shipping_address: { country: "USA" } });

    expect(response.status).toBe(400);
    expect(mocks.stripe.paymentIntents.create).not.toHaveBeenCalled();
    const orders = await pool.query("SELECT id FROM orders WHERE user_id = $1", [fixture.userId]);
    expect(orders.rows).toHaveLength(0);
  });
});
