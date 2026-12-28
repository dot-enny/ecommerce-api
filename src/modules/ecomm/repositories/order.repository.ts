import { pool } from "../../../db"; 

export class CheckoutError extends Error {
  constructor(
    public message: string,
    public statusCode: number = 400
  ) {
    super(message);
    this.name = 'CheckoutError';
  }
}

export interface PendingOrderResult {
  orderId: number;
  totalAmountCents: number;
}

/**
 * 1. Atomic Checkout Transaction:
 * Locks product inventory in deterministic order, verifies stock, deducts quantities,
 * snapshots unit prices into order_items, creates a 'pending' order, and clears the cart.
 */
export async function createPendingOrderFromCart(
  userId: number
): Promise<PendingOrderResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock product rows in ascending ID order to prevent deadlocks when two users
    // buy overlapping items in different orders simultaneously.
    const cartQuery = `
      SELECT 
        c.id AS cart_id,
        ci.product_id,
        ci.quantity,
        p.name AS product_name,
        p.price_cents,
        p.stock_quantity,
        p.deleted_at IS NULL AS is_active
      FROM carts c
      JOIN cart_items ci ON ci.cart_id = c.id
      JOIN products p ON p.id = ci.product_id
      WHERE c.user_id = $1
      ORDER BY p.id ASC
      FOR UPDATE OF p
    `;

    const { rows: items } = await client.query(cartQuery, [userId]);

    if (items.length === 0) {
      throw new CheckoutError('Your cart is empty.', 400);
    }

    // Validate stock and product availability before mutating anything
    let totalAmountCents = 0;

    for (const item of items) {
      if (!item.is_active) {
        throw new CheckoutError(
          `Product "${item.product_name}" is no longer available.`,
          409
        );
      }

      if (item.stock_quantity < item.quantity) {
        throw new CheckoutError(
          `Insufficient stock for "${item.product_name}". Requested: ${item.quantity}, Available: ${item.stock_quantity}.`,
          409
        );
      }

      totalAmountCents += item.price_cents * item.quantity;
    }

    // Create the pending order record
    const orderResult = await client.query(
      `
        INSERT INTO orders (user_id, status, total_amount_cents)
        VALUES ($1, 'pending', $2)
        RETURNING id
      `,
      [userId, totalAmountCents]
    );
    const orderId: number = orderResult.rows[0].id;

    // Prepare arrays for bulk operations via unnest()
    const productIds = items.map((i) => i.product_id);
    const quantities = items.map((i) => i.quantity);
    const unitPrices = items.map((i) => i.price_cents);

    // Bulk insert immutable order_items price snapshots
    await client.query(
      `
        INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
        SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[])
      `,
      [orderId, productIds, quantities, unitPrices]
    );

    // Bulk deduct stock quantities
    await client.query(
      `
        UPDATE products AS p
        SET stock_quantity = p.stock_quantity - data.qty
        FROM unnest($1::int[], $2::int[]) AS data(prod_id, qty)
        WHERE p.id = data.prod_id
      `,
      [productIds, quantities]
    );

    // Clear the user's cart
    const cartId = items[0].cart_id;
    await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);

    await client.query('COMMIT');

    return { orderId, totalAmountCents };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 2. Attach Stripe PaymentIntent ID after Stripe API call succeeds
 */
export async function attachPaymentIntent(
  orderId: number,
  paymentIntentId: string
): Promise<void> {
  await pool.query(
    `
      UPDATE orders
      SET payment_intent_id = $1
      WHERE id = $2
    `,
    [paymentIntentId, orderId]
  );
}

/**
 * 3. Idempotent Fulfillment (Called by Stripe Webhook on payment_intent.succeeded):
 * Guarded by `AND status = 'pending'` so duplicate webhook deliveries are safe no-ops.
 */
export async function markOrderAsPaid(
  orderId: number,
  paymentIntentId: string,
  amountReceivedCents: number
): Promise<boolean> {
  const result = await pool.query(
    `
      UPDATE orders
      SET status = 'paid'
      WHERE id = $1
        AND payment_intent_id = $2
        AND total_amount_cents = $3
        AND status = 'pending'
      RETURNING id
    `,
    [orderId, paymentIntentId, amountReceivedCents]
  );

  return (result.rowCount ?? 0) > 0;
}

/**
 * 4. Atomic Order Cancellation & Stock Restoration:
 * Used after Stripe confirms cancellation or when compensating an order created
 * before a PaymentIntent was attached.
 * Locks the order row first so concurrent retries cannot double-restore inventory.
 */
export async function cancelOrderAndRestoreStock(
  orderId: number,
  paymentIntentId: string | null,
  userId?: number
): Promise<boolean> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock order row; optionally scope to userId when called from user route
    const selectQuery = userId !== undefined
      ? 'SELECT status FROM orders WHERE id = $1 AND user_id = $2 AND payment_intent_id = $3 FOR UPDATE'
      : 'SELECT status FROM orders WHERE id = $1 AND payment_intent_id IS NOT DISTINCT FROM $2 FOR UPDATE';
    const params = userId !== undefined
      ? [orderId, userId, paymentIntentId]
      : [orderId, paymentIntentId];

    const orderRes = await client.query(selectQuery, params);

    if (orderRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return false;
    }

    // Only 'pending' orders can be cancelled and restocked
    if (orderRes.rows[0].status !== 'pending') {
      await client.query('ROLLBACK');
      return false;
    }

    // Transition order to cancelled
    const updateResult = await client.query(
      `
        UPDATE orders
        SET status = 'cancelled'
        WHERE id = $1
          AND payment_intent_id IS NOT DISTINCT FROM $2
          AND status = 'pending'
        RETURNING id
      `,
      [orderId, paymentIntentId]
    );

    if (updateResult.rowCount !== 1) {
      await client.query('ROLLBACK');
      return false;
    }

    // Restore stock quantities atomically in deterministic product order
    await client.query(
      `
        UPDATE products AS p
        SET stock_quantity = p.stock_quantity + oi.quantity
        FROM order_items oi
        WHERE oi.order_id = $1 AND p.id = oi.product_id
      `,
      [orderId]
    );

    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 5. Fetch single order with nested line items for a specific user
 */
export async function findOrderByIdAndUser(orderId: number, userId: number) {
  const result = await pool.query(
    `
      SELECT 
        o.id,
        o.status,
        o.total_amount_cents,
        o.payment_intent_id,
        o.created_at,
        COALESCE(
          json_agg(
            json_build_object(
              'productId', oi.product_id,
              'name', p.name,
              'quantity', oi.quantity,
              'unitPriceCents', oi.unit_price_cents
            )
          ) FILTER (WHERE oi.id IS NOT NULL),
          '[]'
        ) AS items
      FROM orders o
      LEFT JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN products p ON p.id = oi.product_id
      WHERE o.id = $1 AND o.user_id = $2
      GROUP BY o.id
    `,
    [orderId, userId]
  );

  return result.rows[0] || null;
}