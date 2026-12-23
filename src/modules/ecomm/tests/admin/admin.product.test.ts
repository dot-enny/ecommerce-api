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
      });

    expect(response.status).toBe(201);
    expect(response.body.product).toMatchObject({
      name: "Test keyboard",
      category_id: categoryId,
      description: "A test product",
      price_cents: 2599,
      stock_quantity: 5,
    });

    productIds.push(response.body.product.id);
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
});