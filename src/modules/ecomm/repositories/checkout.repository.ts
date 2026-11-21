import { pool } from "../../../db";

export const checkout = async (userId: number, paymentMethodId: string) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const { rows: items } = await client.query(LOCK_CART_PRODUCTS_SQL, [userId]);

    if (items.length === 0) throw new Error('CART_EMPTY');

    for (const item of items) {
      if (item.stock_quantity < item.requested_qty) {
        throw new Error(`INSUFFICIENT_STOCK`);
      }
    }

    const totalCents = items.reduce((sum, item) => sum + item.price_cents * item.requested_qty, 0);

    const { rows: [order] } = await client.query(
      `
        INSERT INTO orders (user_id, status, total_amount_cents)
        VALUES ($1, 'pending', $2)
        RETURNING id, status, total_amount_cents, created_at;
      `,
      [userId, totalCents]
    );

    const productIds = items.map((i) => i.product_id);
    const quantities = items.map((i) => i.requested_qty);
    const unitPrices = items.map((i) => i.price_cents);

    await client.query(INSERT_ORDER_ITEMS_SQL, [order.id, productIds, quantities, unitPrices]);
    await client.query(DEDUCT_STOCK_SQL, [productIds, quantities]);
    await client.query(CLEAR_CART_SQL, [items[0].cart_id]);

    await client.query("COMMIT");

    return order

  } catch (error) {
    await client.query("ROLLBACK");
    throw error
  } finally {
    client.release()
  }
}



const LOCK_CART_PRODUCTS_SQL = `
  SELECT  
    c.id AS cart_id,
    ci.product_id,
    ci.quantity AS requested_qty,
    p.name,
    p.price_cents,
    p.stock_quantity
  FROM carts c
  JOIN cart_items ci ON ci.cart_id = c.id
  JOIN products p ON p.id = ci.product_id
  WHERE c.user_id = $1
  ORDER BY p.id ASC
  FOR UPDATE OF p;
`

const INSERT_ORDER_ITEMS_SQL = `
  INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
  SELECT 
    $1,
    item.product_id,
    item.quantity,
    item.unit_price_cents
  FROM unnest($2::int[], $3::int[], $4::int[]) AS item(product_id, quantity, unit_price_cents);
`

const DEDUCT_STOCK_SQL = `
  UPDATE products AS p
  SET stock_quantity = p.stock_quantity - item.quantity
  FROM unnest($1::int[], $2::int[]) AS item(product_id, quantity)
  WHERE p.id = item.product_id
`

const CLEAR_CART_SQL = `
  DELETE FROM cart_items
  WHERE cart_id = $1
`