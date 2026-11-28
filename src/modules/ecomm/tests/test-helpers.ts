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
  const productIds: number[] = [];

  return {
    userId,
    token,
    async createProduct({
      name = "Test product",
      priceCents = 1200,
      stockQuantity = 10,
    }: {
      name?: string;
      priceCents?: number;
      stockQuantity?: number;
    } = {}) {
      const result = await pool.query(
        `
          INSERT INTO products (name, price_cents, stock_quantity)
          VALUES ($1, $2, $3)
          RETURNING id
        `,
        [name, priceCents, stockQuantity]
      );
      const productId: number = result.rows[0].id;
      productIds.push(productId);
      return productId;
    },
    async cleanup() {
      await pool.query("DELETE FROM orders WHERE user_id = $1", [userId]);
      await pool.query("DELETE FROM users WHERE id = $1", [userId]);
      if (productIds.length > 0) {
        await pool.query("DELETE FROM products WHERE id = ANY($1::int[])", [productIds]);
      }
    },
  };
}