import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../app.js";
import { initDb, pool } from "../../../db.js";
import { createEcommTestFixture } from "./test-helpers.js";

describe("Public catalog endpoints", () => {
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

  it("lists active products with pagination and category filtering", async () => {
    fixture = await createEcommTestFixture();
    const first = await fixture.createProduct({
      name: "Catalog keyboard",
      imageUrl: "https://cdn.example.test/keyboard.jpg",
    });
    await fixture.createProduct({ name: "Catalog monitor" });

    const response = await request(app)
      .get(`/api/products?category_id=${fixture.categoryId}&q=keyboard&page=1&limit=1`);

    expect(response.status).toBe(200);
    expect(response.body.products).toHaveLength(1);
    expect(response.body.products[0]).toMatchObject({
      id: first,
      name: "Catalog keyboard",
      image_url: "https://cdn.example.test/keyboard.jpg",
    });
    expect(response.body.pagination).toMatchObject({
      page: 1,
      limit: 1,
      total: 1,
      total_pages: 1,
    });
  });

  it("returns categories and hides discontinued products from product details", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct();
    const categories = await request(app).get("/api/categories");
    expect(categories.status).toBe(200);
    expect(categories.body.categories.some((category: { id: number }) => category.id === fixture!.categoryId)).toBe(true);

    await pool.query("UPDATE products SET deleted_at = NOW() WHERE id = $1", [productId]);
    const detail = await request(app).get(`/api/products/${productId}`);
    expect(detail.status).toBe(404);
  });

  it("rejects oversized page limits", async () => {
    const response = await request(app).get("/api/products?limit=51");
    expect(response.status).toBe(400);
  });

  it("allows only configured browser origins for credentialed CORS", async () => {
    const allowed = await request(app)
      .get("/api/categories")
      .set("Origin", "http://localhost:3001");
    const rejected = await request(app)
      .get("/api/categories")
      .set("Origin", "https://not-the-frontend.example");

    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3001");
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");
    expect(rejected.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
