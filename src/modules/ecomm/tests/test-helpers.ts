import { randomUUID } from "node:crypto";
import { signAccessToken } from "../../auth/auth.utils.js";
import { pool } from "../../../db.js";

export async function createEcommTestFixture() {
  const email = `ecomm-${randomUUID()}@example.test`;
  const userResult = await pool.query(
    `
      INSERT INTO users (email, password_hash)
      VALUES ($1, 'test-only-hash')
      RETURNING id
    `,
    [email]
  );
  const userId: number = userResult.rows[0].id;
  const token = signAccessToken({ userId, role: "user" });
  const categorySuffix = randomUUID();
  const categoryResult = await pool.query(
    `
      INSERT INTO categories (name, slug)
      VALUES ($1, $2)
      RETURNING id
    `,
    [`E-commerce test category ${categorySuffix}`, `ecomm-test-${categorySuffix}`]
  );
  const categoryId: number = categoryResult.rows[0].id;
  const productIds: number[] = [];

  return {
    userId,
    token,
    categoryId,
    async createProduct({
      name = "Test product",
      priceCents = 1200,
      stockQuantity = 10,
      imageUrl = null,
    }: {
      name?: string;
      priceCents?: number;
      stockQuantity?: number;
      imageUrl?: string | null;
    } = {}) {
      const result = await pool.query(
        `
          INSERT INTO products (category_id, name, price_cents, stock_quantity, image_url)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING id
        `,
        [categoryId, name, priceCents, stockQuantity, imageUrl]
      );
      const productId: number = result.rows[0].id;
      productIds.push(productId);
      return productId;
    },
    async cleanup() {
      await pool.query("DELETE FROM orders WHERE user_id = $1", [userId]);
      await pool.query("DELETE FROM admin_audit_logs WHERE admin_id = $1", [userId]);
      await pool.query("DELETE FROM users WHERE id = $1", [userId]);
      if (productIds.length > 0) {
        await pool.query("DELETE FROM products WHERE id = ANY($1::int[])", [productIds]);
      }
      await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
    },
  };
}