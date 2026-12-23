import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../../app.js";
import { initDb, pool } from "../../../../db.js";
import { signAccessToken } from "../../../auth/auth.utils.js";
import { createEcommTestFixture } from "../test-helpers.js";
import { generateSlug } from "../../utils.js";

describe("Admin category endpoint", () => {
  let fixture: Awaited<ReturnType<typeof createEcommTestFixture>> | undefined;
  let categorySlug: string | undefined;

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    if (categorySlug) {
      await pool.query("DELETE FROM categories WHERE slug = $1", [categorySlug]);
      categorySlug = undefined;
    }

    await fixture?.cleanup();
    fixture = undefined;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("returns 409 when the category slug already exists", async () => {
    fixture = await createEcommTestFixture();

    const categoryName = `Conflict test ${randomUUID()}`;
    categorySlug = generateSlug(categoryName);

    const adminToken = signAccessToken({
      userId: fixture.userId,
      role: "admin",
    });

    const first = await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ category_name: categoryName });

    expect(first.status).toBe(201);
    expect(first.body.category.slug).toBe(categorySlug);

    // Different casing, same generated slug.
    const duplicate = await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ category_name: categoryName.toLowerCase() });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe("CATEGORY_ALREADY_EXISTS");

    const stored = await pool.query(
      "SELECT COUNT(*)::int AS count FROM categories WHERE slug = $1",
      [categorySlug]
    );
    expect(stored.rows[0].count).toBe(1);
  });
});