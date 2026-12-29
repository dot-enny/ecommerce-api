import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../../app.js";
import { initDb, pool } from "../../../../db.js";
import { signAccessToken } from "../../../auth/auth.utils.js";
import { createEcommTestFixture } from "../test-helpers.js";

describe("Admin product endpoint", () => {
  let fixture: Awaited<ReturnType<typeof createEcommTestFixture>> | undefined;
  let categoryId: number | undefined;
  const productIds: number[] = [];

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    if (productIds.length > 0) {
      await pool.query("DELETE FROM products WHERE id = ANY($1::int[])", [productIds]);
      productIds.length = 0;
    }

    if (categoryId !== undefined) {
      await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
      categoryId = undefined;
    }

    await fixture?.cleanup();
    fixture = undefined;
  });

  afterAll(async () => {
    await pool.end();
  });

  async function createCategoryForTest() {
    const suffix = randomUUID();
    const result = await pool.query(
      `INSERT INTO categories (name, slug)
       VALUES ($1, $2)
       RETURNING id`,
      [`Test category ${suffix}`, `test-category-${suffix}`]
    );
    categoryId = result.rows[0].id as number;
    return categoryId;
  }

  async function createProductForTest(categoryId: number) {
    const result = await pool.query(
      `INSERT INTO products (category_id, name, description, price_cents, stock_quantity)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [categoryId, "Product to update", "Original description", 2500, 3]
    );
    const productId = result.rows[0].id as number;
    productIds.push(productId);
    return productId;
  }

  function adminAuthHeader() {
    const token = signAccessToken({
      userId: fixture!.userId,
      role: "admin",
    });
    return { Authorization: `Bearer ${token}` };
  }

  it("creates a product in an existing category", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();

    const response = await request(app)
      .post("/api/admin/products")
      .set(adminAuthHeader())
      .send({
        name: "Test keyboard",
        category_id: categoryId,
        description: "A test product",
        price_cents: 2599,
        stock_quantity: 5,
        image_url: "https://cdn.example.test/keyboard.jpg",
      });

    expect(response.status).toBe(201);
    expect(response.body.product).toMatchObject({
      name: "Test keyboard",
      category_id: categoryId,
      description: "A test product",
      price_cents: 2599,
      stock_quantity: 5,
      image_url: "https://cdn.example.test/keyboard.jpg",
    });

    productIds.push(response.body.product.id);

    const creationAudit = await pool.query(
      `SELECT action, old_value, new_value
       FROM admin_audit_logs
       WHERE admin_id = $1 AND entity_type = 'product' AND entity_id = $2`,
      [fixture.userId, response.body.product.id]
    );
    expect(creationAudit.rows).toHaveLength(1);
    expect(creationAudit.rows[0]).toMatchObject({
      action: "product.created",
      old_value: null,
      new_value: {
        name: "Test keyboard",
        category_id: categoryId,
        price_cents: 2599,
        stock_quantity: 5,
      },
    });
  });

  it("rejects a category that no longer exists", async () => {
    fixture = await createEcommTestFixture();
    const missingCategoryId = await createCategoryForTest();

    await pool.query("DELETE FROM categories WHERE id = $1", [missingCategoryId]);
    categoryId = undefined;

    const response = await request(app)
      .post("/api/admin/products")
      .set(adminAuthHeader())
      .send({
        name: "Product with missing category",
        category_id: missingCategoryId,
        description: null,
        price_cents: 1000,
        stock_quantity: 1,
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid product category");
  });

  it("rejects non-HTTP product image URLs", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const response = await request(app)
      .post("/api/admin/products")
      .set(adminAuthHeader())
      .send({
        name: "Invalid image product",
        category_id: categoryId,
        price_cents: 1500,
        stock_quantity: 1,
        image_url: "javascript:alert(1)",
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("image_url");
  });

  it("updates only supplied fields and preserves the rest", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const productId = await createProductForTest(categoryId);

    const response = await request(app)
      .patch(`/api/admin/products/${productId}`)
      .set(adminAuthHeader())
      .send({ name: "Renamed product", image_url: "https://cdn.example.test/renamed.jpg" });

    expect(response.status).toBe(200);
    expect(response.body.product).toMatchObject({
      id: productId,
      category_id: categoryId,
      name: "Renamed product",
      description: "Original description",
      price_cents: 2500,
      stock_quantity: 3,
      image_url: "https://cdn.example.test/renamed.jpg",
    });

    const updateAudit = await pool.query(
      `SELECT old_value, new_value
       FROM admin_audit_logs
       WHERE admin_id = $1 AND entity_id = $2 AND action = 'product.updated'`,
      [fixture.userId, productId]
    );
    expect(updateAudit.rows).toHaveLength(1);
    expect(updateAudit.rows[0].old_value.name).toBe("Product to update");
    expect(updateAudit.rows[0].new_value.name).toBe("Renamed product");
  });

  it("clears the description when explicitly set to null", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const productId = await createProductForTest(categoryId);

    const response = await request(app)
      .patch(`/api/admin/products/${productId}`)
      .set(adminAuthHeader())
      .send({ description: null });

    expect(response.status).toBe(200);
    expect(response.body.product).toMatchObject({
      id: productId,
      name: "Product to update",
      description: null,
      price_cents: 2500,
      stock_quantity: 3,
    });
  });

  it("returns 404 when the product is soft-deleted", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const productId = await createProductForTest(categoryId);
    await pool.query("UPDATE products SET deleted_at = NOW() WHERE id = $1", [productId]);

    const response = await request(app)
      .patch(`/api/admin/products/${productId}`)
      .set(adminAuthHeader())
      .send({ name: "Renamed product" });

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("Active product not found.");
  });

  it("rejects an empty patch body", async () => {
    fixture = await createEcommTestFixture();

    const response = await request(app)
      .patch("/api/admin/products/1")
      .set(adminAuthHeader())
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Provide at least one product field to update.");
  });

  it("updates stock to the requested non-negative quantity", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const productId = await createProductForTest(categoryId);

    const response = await request(app)
      .post(`/api/admin/products/${productId}/stock`)
      .set(adminAuthHeader())
      .send({ stock_quantity: 0 });

    expect(response.status).toBe(200);
    expect(response.body.product).toMatchObject({
      id: productId,
      stock_quantity: 0,
    });

    const stockAudit = await pool.query(
      `SELECT old_value, new_value
       FROM admin_audit_logs
       WHERE admin_id = $1 AND entity_id = $2 AND action = 'product.stock_updated'`,
      [fixture.userId, productId]
    );
    expect(stockAudit.rows).toHaveLength(1);
    expect(stockAudit.rows[0]).toMatchObject({
      old_value: { stock_quantity: 3 },
      new_value: { stock_quantity: 0 },
    });
  });

  it("rejects a negative stock quantity", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const productId = await createProductForTest(categoryId);

    const response = await request(app)
      .post(`/api/admin/products/${productId}/stock`)
      .set(adminAuthHeader())
      .send({ stock_quantity: -1 });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("stock_quantity must be a non-negative integer.");
  });

  it("returns 404 when updating stock for a soft-deleted product", async () => {
    fixture = await createEcommTestFixture();
    const categoryId = await createCategoryForTest();
    const productId = await createProductForTest(categoryId);
    await pool.query("UPDATE products SET deleted_at = NOW() WHERE id = $1", [productId]);

    const response = await request(app)
      .post(`/api/admin/products/${productId}/stock`)
      .set(adminAuthHeader())
      .send({ stock_quantity: 7 });

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("Active product not found.");
  });
});