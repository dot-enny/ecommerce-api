import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../app.js";
import { pool, initDb } from "../../../db.js";
import { signAccessToken } from "../../auth/auth.utils.js";
import { createEcommTestFixture } from "./test-helpers.js";

describe("Cart endpoints", () => {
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

  it("adds, sets, retrieves, and removes an item for the authenticated user", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({
      name: "Cart test keyboard",
      priceCents: 12000,
      stockQuantity: 8,
    });
    const auth = { Authorization: `Bearer ${fixture.token}` };

    const added = await request(app)
      .post("/api/cart/items")
      .set(auth)
      .send({ product_id: productId, quantity: 2 });

    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({
      items: [
        {
          product_id: productId,
          name: "Cart test keyboard",
          unit_price_cents: 12000,
          quantity: 2,
          subtotal_cents: 24000,
        },
      ],
      total_cents: 24000,
    });

    const cartItemId = added.body.items[0].cart_item_id;
    const updated = await request(app)
      .patch(`/api/cart/items/${cartItemId}`)
      .set(auth)
      .send({ quantity: 3 });

    expect(updated.status).toBe(200);
    expect(updated.body.items[0].quantity).toBe(3);
    expect(updated.body.total_cents).toBe(36000);

    const retrieved = await request(app).get("/api/cart").set(auth);
    expect(retrieved.status).toBe(200);
    expect(retrieved.body.cart_id).toBe(added.body.cart_id);
    expect(retrieved.body.items).toHaveLength(1);

    const removed = await request(app)
      .delete(`/api/cart/items/${cartItemId}`)
      .set(auth);

    expect(removed.status).toBe(200);
    expect(removed.body.items).toEqual([]);
    expect(removed.body.total_cents).toBe(0);
  });

  it("does not allow a different user to change another user's cart item", async () => {
    fixture = await createEcommTestFixture();
    const otherUser = await createEcommTestFixture();
    const productId = await fixture.createProduct();
    const firstAuth = { Authorization: `Bearer ${fixture.token}` };
    const otherAuth = { Authorization: `Bearer ${otherUser.token}` };

    try {
      const added = await request(app)
        .post("/api/cart/items")
        .set(firstAuth)
        .send({ product_id: productId, quantity: 1 });
      const cartItemId = added.body.items[0].cart_item_id;

      const response = await request(app)
        .patch(`/api/cart/items/${cartItemId}`)
        .set(otherAuth)
        .send({ quantity: 2 });

      expect(response.status).toBe(404);
      const stored = await pool.query(
        "SELECT quantity FROM cart_items WHERE id = $1",
        [cartItemId]
      );
      expect(stored.rows[0].quantity).toBe(1);
    } finally {
      await otherUser.cleanup();
    }
  });

  it("does not allow discontinued products to be added to a cart", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct();
    const adminToken = signAccessToken({
      userId: fixture.userId,
      role: "admin",
    });

    const discontinued = await request(app)
      .delete(`/api/admin/products/${productId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(discontinued.status).toBe(200);

    const response = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${fixture.token}`)
      .send({ product_id: productId, quantity: 1 });

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("Product not found.");
  });

  it("returns live stock and image per line and reports available stock on EXCEEDS_STOCK", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({
      name: "Cart stock lamp",
      stockQuantity: 3,
      imageUrl: "https://images.example.test/lamp.webp",
    });
    const auth = { Authorization: `Bearer ${fixture.token}` };

    const added = await request(app)
      .post("/api/cart/items")
      .set(auth)
      .send({ product_id: productId, quantity: 2 });
    expect(added.body.items[0]).toMatchObject({
      stock_quantity: 3,
      image_url: "https://images.example.test/lamp.webp",
    });

    const tooMany = await request(app)
      .patch(`/api/cart/items/${added.body.items[0].cart_item_id}`)
      .set(auth)
      .send({ quantity: 5 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ code: "EXCEEDS_STOCK", details: { available: 3 } });
  });
});
