import Stripe from 'stripe';
import { stripe } from '../../../lib/stripe';
import { redis } from '../../../redis';
import { CheckoutError } from '../repositories/order.repository';
import * as ordersRepo from '../repositories/order.repository.js';


export interface CheckoutResponse {
  orderId: number;
  clientSecret: string;
  totalAmountCents: number;
}

const LOCK_TTL_SECONDS = 30; // Short lock while checkout is actively executing
const CACHE_TTL_SECONDS = 86400; // 24-hour idempotency replay window

/**
 * Orchestrates idempotent checkout:
 * 1. Acquires atomic Redis lock (`SET NX EX`) for the client's Idempotency-Key.
 * 2. Executes Postgres ACID transaction (deducts stock, creates 'pending' order, clears cart).
 * 3. Creates Stripe PaymentIntent & binds payment_intent_id to the order.
 * 4. Caches the final response in Redis for safe retries (or compensates if Stripe fails).
 */
export async function processCheckout(
  userId: number,
  idempotencyKey: string
): Promise<CheckoutResponse> {
  const redisKey = `idempotency:checkout:${userId}:${idempotencyKey}`;

  // 1. Atomic check-and-set: only succeeds if the key does NOT already exist
  const acquired = await redis.set(
    redisKey,
    JSON.stringify({ status: 'IN_PROGRESS' }),
    'EX',
    LOCK_TTL_SECONDS,
    'NX'
  );

  if (!acquired) {
    const existingRaw = await redis.get(redisKey);

    if (existingRaw) {
      const existing = JSON.parse(existingRaw);

      if (existing.status === 'IN_PROGRESS') {
        throw new CheckoutError(
          'A checkout request with this Idempotency-Key is currently processing.',
          409
        );
      }

      if (existing.status === 'COMPLETED') {
        // Safe retry: return the exact payload from the original request
        return existing.data as CheckoutResponse;
      }
    }
  }

  let orderId: number | null = null;

  try {
    // 2. Run PostgreSQL ACID transaction (locks stock, deducts qty, creates pending order)
    const pendingOrder = await ordersRepo.createPendingOrderFromCart(userId);
    orderId = pendingOrder.orderId;

    // 3. Create Stripe PaymentIntent (forwarding idempotency key to Stripe as well)
    const paymentIntent = await stripe.paymentIntents.create(
      {
        amount: pendingOrder.totalAmountCents,
        currency: 'usd',
        metadata: {
          orderId: String(orderId),
          userId: String(userId),
        },
        automatic_payment_methods: { 
            enabled: true,
            allow_redirects: 'never',
        },
      },
      {
        idempotencyKey: `checkout_${userId}_${idempotencyKey}`,
      }
    );

    if (!paymentIntent.client_secret) {
      throw new CheckoutError('Stripe failed to return a client secret.', 502);
    }

    // 4. Bind the Stripe PaymentIntent ID to the order record
    await ordersRepo.attachPaymentIntent(orderId, paymentIntent.id);

    const responsePayload: CheckoutResponse = {
      orderId,
      clientSecret: paymentIntent.client_secret,
      totalAmountCents: pendingOrder.totalAmountCents,
    };

    // 5. Overwrite the 30s lock with the completed response for 24 hours
    await redis.set(
      redisKey,
      JSON.stringify({ status: 'COMPLETED', data: responsePayload }),
      'EX',
      CACHE_TTL_SECONDS
    );

    return responsePayload;
  } catch (error) {
    // Compensation step: if the DB order was created, but Stripe failed afterward,
    // immediately cancel the pending order and restore reserved stock.
    if (orderId !== null) {
      await ordersRepo.cancelOrderAndRestoreStock(orderId).catch((rollbackErr) => {
        console.error(
          `[CRITICAL] Failed to compensate order #${orderId} after Stripe failure:`,
          rollbackErr
        );
      });
    }

    // Release the Redis lock so the client can fix the issue or retry cleanly
    await redis.del(redisKey);

    throw error;
  }
}

/**
 * Fetches a single order belonging to the authenticated user.
 */
export async function getUserOrder(orderId: number, userId: number) {
  const order = await ordersRepo.findOrderByIdAndUser(orderId, userId);

  if (!order) {
    throw new CheckoutError('Order not found.', 404);
  }

  return order;
}

/**
 * Cancels a 'pending' order on user request, restores inventory in Postgres,
 * and voids the open PaymentIntent in Stripe so the user cannot still pay for it.
 */
export async function cancelPendingOrder(orderId: number, userId: number) {
  const order = await ordersRepo.findOrderByIdAndUser(orderId, userId);

  if (!order) {
    throw new CheckoutError('Order not found.', 404);
  }

  if (order.status !== 'pending') {
    throw new CheckoutError(
      `Cannot cancel order in "${order.status}" status.`,
      409
    );
  }

  // 1. Cancel in Postgres and restore stock first (atomic row lock prevents race with webhook)
  const cancelled = await ordersRepo.cancelOrderAndRestoreStock(orderId, userId);

  if (!cancelled) {
    throw new CheckoutError('Order could not be cancelled.', 409);
  }

  // 2. Cancel the PaymentIntent in Stripe so late payment attempts are blocked
  if (order.payment_intent_id) {
    try {
      await stripe.paymentIntents.cancel(order.payment_intent_id);
    } catch (err) {
      // If Stripe already cancelled or succeeded right at the boundary, log for reconciliation
      if (err instanceof Stripe.errors.StripeError) {
        console.warn(
          `Stripe PaymentIntent ${order.payment_intent_id} cancel warning:`,
          err.message
        );
      }
    }
  }

  return { orderId, status: 'cancelled' };
}