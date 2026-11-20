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

export const addItemToCart = async (
  userId: number,
  productId: number,
  quantity: number
) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const cartResult = await client.query(
      `
        INSERT INTO carts (user_id)
        VALUES ($1)
        ON CONFLICT (user_id)
        DO UPDATE SET updated_at = NOW()
        RETURNING id
      `,
      [userId]
    );

    const cartId = cartResult.rows[0].id;

    const productResult = await client.query(
      `
        SELECT id, stock_quantity
        FROM products
        WHERE id = $1
        FOR UPDATE
      `,
      [productId]
    );

    if (productResult.rowCount !== 1) {
      throw new Error("PRODUCT_NOT_FOUND");
    }

    const product = productResult.rows[0];

    const itemResult = await client.query(
      `
        SELECT quantity
        FROM cart_items
        WHERE cart_id = $1 AND product_id = $2
      `,
      [cartId, productId]
    );

    const currentQuantity = itemResult.rows[0]?.quantity ?? 0;
    const nextQuantity = currentQuantity + quantity;

    if (nextQuantity > product.stock_quantity) {
      throw new Error("INSUFFICIENT_STOCK");
    }

    await client.query(
      `
        INSERT INTO cart_items (cart_id, product_id, quantity)
        VALUES ($1, $2, $3)
        ON CONFLICT (cart_id, product_id)
        DO UPDATE SET quantity = EXCLUDED.quantity
      `,
      [cartId, productId, nextQuantity]
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const updateCartItemQuantity = async (
  userId: number,
  cartItemId: number,
  quantity: number
) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const itemResult = await client.query(
      `
        SELECT ci.id, p.stock_quantity
        FROM cart_items ci
        JOIN carts c ON c.id = ci.cart_id
        JOIN products p ON p.id = ci.product_id
        WHERE ci.id = $1
          AND c.user_id = $2
        FOR UPDATE OF ci, p
      `,
      [cartItemId, userId]
    );

    if (itemResult.rowCount !== 1) {
      throw new Error("CART_ITEM_NOT_FOUND");
    }

    const item = itemResult.rows[0];

    if (quantity > item.stock_quantity) {
      throw new Error("INSUFFICIENT_STOCK");
    }

    await client.query(
      `
        UPDATE cart_items
        SET quantity = $1
        WHERE id = $2
      `,
      [quantity, cartItemId]
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const deleteCartItem = async (
  userId: number,
  cartItemId: number
) => {
  const result = await pool.query(
    `
      DELETE FROM cart_items AS ci
      USING carts AS c
      WHERE ci.id = $1
        AND ci.cart_id = c.id
        AND c.user_id = $2
      RETURNING ci.id
    `,
    [cartItemId, userId]
  );

  if (result.rowCount !== 1) {
    throw new Error("CART_ITEM_NOT_FOUND");
  }
};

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