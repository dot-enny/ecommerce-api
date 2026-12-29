import { pool } from "../../../db"; 
import type { OrderCancellationReason, ShippingAddress } from "../order.types.js";
import type { ErrorCode } from "../../../lib/http-error.js";

const DEFAULT_CODES: Record<number, ErrorCode> = {
  400: "VALIDATION_FAILED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "INVALID_TRANSITION",
  502: "PAYMENT_UNAVAILABLE",
};

export class CheckoutError extends Error {
  public readonly code: ErrorCode;

  constructor(
    public message: string,
    public statusCode: number = 400,
    code?: ErrorCode,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CheckoutError';
    this.code = code ?? DEFAULT_CODES[statusCode] ?? "INTERNAL";
  }
}

export interface StockConflict {
  product_id: number;
  name: string;
  requested: number;
  available: number;
  reason: 'archived' | 'sold_out' | 'insufficient';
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
  userId: number,
  shippingAddress: ShippingAddress,
  stripeIdempotencyKey: string,
  expectedTotalCents?: number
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
      throw new CheckoutError('Your cart is empty.', 400, 'CART_EMPTY');
    }

    // Validate stock and product availability before mutating anything. Every
    // failing line is reported at once so the client can fix them in one go.
    let totalAmountCents = 0;
    const conflicts: (StockConflict & { message: string })[] = [];

    for (const item of items) {
      if (!item.is_active) {
        conflicts.push({
          product_id: item.product_id,
          name: item.product_name,
          requested: item.quantity,
          available: 0,
          reason: 'archived',
          message: `Product "${item.product_name}" is no longer available.`,
        });
      } else if (item.stock_quantity < item.quantity) {
        conflicts.push({
          product_id: item.product_id,
          name: item.product_name,
          requested: item.quantity,
          available: item.stock_quantity,
          reason: item.stock_quantity === 0 ? 'sold_out' : 'insufficient',
          message: `Insufficient stock for "${item.product_name}". Requested: ${item.quantity}, Available: ${item.stock_quantity}.`,
        });
      }

      totalAmountCents += item.price_cents * item.quantity;
    }

    if (conflicts.length > 0) {
      throw new CheckoutError(
        conflicts[0].message,
        409,
        'STOCK_CONFLICT',
        { conflicts: conflicts.map(({ message: _message, ...conflict }) => conflict) }
      );
    }

    // The shopper confirms the total they were shown. Prices are read under the
    // row locks above, so this comparison cannot race with a price change.
    if (expectedTotalCents !== undefined && expectedTotalCents !== totalAmountCents) {
      throw new CheckoutError(
        'The total changed since you last saw it.',
        409,
        'TOTAL_CHANGED',
        { was: expectedTotalCents, now: totalAmountCents }
      );
    }

    // Create the pending order record
    const orderResult = await client.query(
      `
        INSERT INTO orders
          (user_id, status, total_amount_cents, shipping_address, stripe_idempotency_key)
        VALUES ($1, 'pending', $2, $3::jsonb, $4)
        RETURNING id
      `,
      [userId, totalAmountCents, JSON.stringify(shippingAddress), stripeIdempotencyKey]
    );
    const orderId: number = orderResult.rows[0].id;

    // Prepare arrays for bulk operations via unnest()
    const productIds = items.map((i) => i.product_id);
    const quantities = items.map((i) => i.quantity);
    const unitPrices = items.map((i) => i.price_cents);
    const productNames = items.map((i) => i.product_name);

    // Bulk insert immutable order_items price snapshots
    await client.query(
      `
        INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents, product_name)
        SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[], $5::text[])
      `,
      [orderId, productIds, quantities, unitPrices, productNames]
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
        AND (payment_intent_id IS NULL OR payment_intent_id = $1)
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
      SET status = 'paid', reconciliation_required = FALSE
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
  userId?: number,
  reason: OrderCancellationReason = "stripe_cancelled"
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
        SET status = 'cancelled', cancellation_reason = $3,
            reconciliation_required = FALSE
        WHERE id = $1
          AND payment_intent_id IS NOT DISTINCT FROM $2
          AND status = 'pending'
        RETURNING id
      `,
      [orderId, paymentIntentId, reason]
    );

    if (updateResult.rowCount !== 1) {
      await client.query('ROLLBACK');
      return false;
    }

    await client.query(
      `SELECT p.id
       FROM products p
       JOIN order_items oi ON oi.product_id = p.id
       WHERE oi.order_id = $1
       ORDER BY p.id
       FOR UPDATE OF p`,
      [orderId]
    );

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
        o.shipping_address,
        o.cancellation_reason,
        o.created_at,
        COALESCE(
          json_agg(
            json_build_object(
              'productId', oi.product_id,
              'name', COALESCE(oi.product_name, p.name),
              'quantity', oi.quantity,
              'unitPriceCents', oi.unit_price_cents
            )
            ORDER BY oi.id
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

export async function listOrdersByUser(userId: number, page: number, limit: number) {
  const count = await pool.query(
    "SELECT COUNT(*)::int AS total FROM orders WHERE user_id = $1",
    [userId]
  );
  const result = await pool.query(
    `SELECT o.id, o.status, o.total_amount_cents, o.cancellation_reason,
            o.created_at, COUNT(oi.id)::int AS item_count,
            COALESCE(
              json_agg(
                json_build_object(
                  'productId', oi.product_id,
                  'name', COALESCE(oi.product_name, p.name),
                  'quantity', oi.quantity,
                  'unitPriceCents', oi.unit_price_cents
                )
                ORDER BY oi.id
              ) FILTER (WHERE oi.id IS NOT NULL),
              '[]'
            ) AS items
     FROM orders o
     LEFT JOIN order_items oi ON oi.order_id = o.id
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE o.user_id = $1
     GROUP BY o.id
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT $2 OFFSET $3`,
    [userId, limit, (page - 1) * limit]
  );
  return { rows: result.rows, total: count.rows[0].total as number };
}

export async function findExpiredPendingOrders(limit = 50) {
  const result = await pool.query(
    `SELECT id, user_id, payment_intent_id, total_amount_cents,
            stripe_idempotency_key, created_at
     FROM orders
     WHERE status = 'pending'
       AND created_at <= NOW() - INTERVAL '30 minutes'
       AND reconciliation_required = FALSE
     ORDER BY created_at, id
     LIMIT $1`,
    [limit]
  );
  return result.rows as {
    id: number;
    user_id: number;
    payment_intent_id: string | null;
    total_amount_cents: number;
    stripe_idempotency_key: string | null;
    created_at: Date;
  }[];
}

export async function markOrderNeedsReconciliation(orderId: number) {
  await pool.query(
    `UPDATE orders
     SET reconciliation_required = TRUE
     WHERE id = $1 AND status = 'pending'`,
    [orderId]
  );
}