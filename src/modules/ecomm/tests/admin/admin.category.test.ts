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

    const creationAudit = await pool.query(
      `SELECT action, old_value, new_value
       FROM admin_audit_logs
       WHERE admin_id = $1 AND entity_type = 'category' AND entity_id = $2`,
      [fixture.userId, first.body.category.id]
    );
    expect(creationAudit.rows).toHaveLength(1);
    expect(creationAudit.rows[0]).toMatchObject({
      action: "category.created",
      old_value: null,
      new_value: {
        id: first.body.category.id,
        name: categoryName,
        slug: categorySlug,
      },
    });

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
    const categoryPath = "/api/admin/categories/" + first.body.category.id;
    const headers = {Authorization:"Bearer "+adminToken};
    const renamed = await request(app).patch(categoryPath).set(headers).send({category_name:categoryName+" revised"});
    expect(renamed.status).toBe(200);
    expect(renamed.body.category.slug).toBe(categorySlug+"-revised");
    expect((await request(app).delete(categoryPath).set(headers)).status).toBe(200);
    await fixture.createProduct();
    expect((await request(app).delete("/api/admin/categories/"+fixture.categoryId).set(headers)).status).toBe(409);
    const overview = await request(app).get("/api/admin/overview").set(headers);
    expect(overview.body).toMatchObject({sales:expect.any(Number),low:expect.any(Number)});
  });
});
