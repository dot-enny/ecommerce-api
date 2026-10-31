import { pool } from "../../../db.js";

export const ensureCartForUser = async (userId: number) => {
  const result = await pool.query(
    `
      INSERT INTO carts (user_id)
      VALUES ($1)
      ON CONFLICT (user_id)
      DO UPDATE SET updated_at = carts.updated_at
      RETURNING id
    `,
    [userId]
  );

  return result.rows[0].id;
};

export const findCartItemsByUserId = async (userId: number) => {
  const result = await pool.query(
    `
      SELECT
        c.id AS cart_id,
        ci.id AS cart_item_id,
        p.id AS product_id,
        p.name,
        p.price_cents AS unit_price_cents,
        ci.quantity,
        p.price_cents * ci.quantity AS subtotal_cents
      FROM carts c
      LEFT JOIN cart_items ci ON ci.cart_id = c.id
      LEFT JOIN products p ON p.id = ci.product_id
      WHERE c.user_id = $1
      ORDER BY ci.id
    `,
    [userId]
  );

  return result.rows;
};