import { scopedKey, currentDemo } from "../../../scope.js";
import Stripe from 'stripe';
import { randomUUID } from "node:crypto";
import { stripe } from '../../../lib/stripe';
import { redis } from '../../../redis';
import { CheckoutError } from '../repositories/order.repository';
import * as ordersRepo from '../repositories/order.repository.js';
import type { ShippingAddress } from '../order.types.js';


export interface CheckoutResponse {
  orderId: number;
  clientSecret: string;
  totalAmountCents: number;
}

const LOCK_TTL_SECONDS = 30; // Short lock while checkout is actively executing
const CACHE_TTL_SECONDS = 86400; // 24-hour idempotency replay window

async function cancelOrRetrievePaymentIntent(
  paymentIntentId: string
): Promise<Stripe.PaymentIntent> {
  try {
    return await stripe.paymentIntents.cancel(paymentIntentId);
  } catch {
    try {
      return await stripe.paymentIntents.retrieve(paymentIntentId);
    } catch {
      throw new CheckoutError(
        'Unable to confirm the payment status. Please retry shortly.',
        502
      );
    }
  }
}

/**
 * Orchestrates idempotent checkout:
 * 1. Acquires atomic Redis lock (`SET NX EX`) for the client's Idempotency-Key.
 * 2. Executes Postgres ACID transaction (deducts stock, creates 'pending' order, clears cart).
 * 3. Creates Stripe PaymentIntent & binds payment_intent_id to the order.
 * 4. Caches the final response in Redis for safe retries (or compensates if Stripe fails).
 */
export async function processCheckout(
  userId: number,
  idempotencyKey: string,
  shippingAddress: ShippingAddress,
  expectedTotalCents?: number
): Promise<CheckoutResponse> {
  const redisKey = scopedKey(`idempotency:checkout:${userId}:${idempotencyKey}`);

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
          409,
          'REQUEST_IN_PROGRESS'
        );
      }

      if (existing.status === 'COMPLETED') {
        // Safe retry: return the exact payload from the original request
        return existing.data as CheckoutResponse;
      }

      if (existing.status === 'RECOVERY_REQUIRED') {
        throw new CheckoutError(
          'Checkout is being reconciled. Do not retry with a new key yet.',
          409,
          'RECOVERY_REQUIRED'
        );
      }
    }
  }

  let orderId: number | null = null;
  let paymentIntent: Stripe.PaymentIntent | null = null;
  let recoveryRequired = false;
  const stripeIdempotencyKey = randomUUID();

  try {
    // 2. Run PostgreSQL ACID transaction (locks stock, deducts qty, creates pending order)
    const pendingOrder = await ordersRepo.createPendingOrderFromCart(
      userId,
      shippingAddress,
      stripeIdempotencyKey,
      expectedTotalCents
    );
    orderId = pendingOrder.orderId;

    // 3. Create Stripe PaymentIntent (forwarding idempotency key to Stripe as well)
    paymentIntent = await stripe.paymentIntents.create(
      {
        amount: pendingOrder.totalAmountCents,
        currency: 'usd',
        metadata: {
          ...(currentDemo() ? { demo: currentDemo()! } : {}),
          orderId: String(orderId),
          userId: String(userId),
        },
        automatic_payment_methods: {
          enabled: true,
          allow_redirects: 'never',
        },
      },
      {
        idempotencyKey: stripeIdempotencyKey,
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
    // Compensate only after Stripe confirms cancellation. An unknown payment
    // outcome must keep inventory reserved until it can be reconciled.
    if (orderId !== null) {
      if (paymentIntent) {
        try {
          const currentIntent = await cancelOrRetrievePaymentIntent(paymentIntent.id);

          if (currentIntent.status === 'canceled') {
            const restored = await ordersRepo.cancelOrderAndRestoreStock(
              orderId,
              currentIntent.id
            );
            recoveryRequired = !restored;
          } else if (
            currentIntent.status === 'succeeded' &&
            currentIntent.currency === 'usd'
          ) {
            await ordersRepo.markOrderAsPaid(
              orderId,
              currentIntent.id,
              currentIntent.amount_received
            );
            recoveryRequired = true;
          } else {
            recoveryRequired = true;
          }
        } catch (recoveryError) {
          recoveryRequired = true;
          console.error(
            `[CRITICAL] Failed to reconcile order #${orderId} after checkout failure:`,
            recoveryError
          );
        }
      } else {
        recoveryRequired = true;
        console.error(
          `[CRITICAL] Stripe outcome is unknown for order #${orderId}; inventory remains reserved.`
        );
      }
    }

    if (recoveryRequired) {
      await redis.set(
        redisKey,
        JSON.stringify({ status: 'RECOVERY_REQUIRED', orderId }),
        'EX',
        CACHE_TTL_SECONDS
      ).catch((redisError) => {
        console.error('[CRITICAL] Could not store checkout recovery state:', redisError);
      });
    } else {
      await redis.del(redisKey).catch((redisError) => {
        console.error('Could not release checkout idempotency lock:', redisError);
      });
    }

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

  if (!order) throw new CheckoutError('Order not found.', 404);
  if (order.status !== 'pending') throw new CheckoutError(`Cannot cancel order in "${order.status}" status.`, 409);
  if (!order.payment_intent_id) throw new CheckoutError('Payment is not ready to cancel.', 409);

  const paymentIntent = await cancelOrRetrievePaymentIntent(order.payment_intent_id);

  if (paymentIntent.status === 'succeeded') {
    if (
      paymentIntent.currency === 'usd' &&
      paymentIntent.amount_received === order.total_amount_cents
    ) {
      await ordersRepo.markOrderAsPaid(
        orderId,
        paymentIntent.id,
        paymentIntent.amount_received
      );
    }
    throw new CheckoutError('Payment already succeeded; order was not cancelled.', 409);
  }

  if (paymentIntent.status !== 'canceled') {
    throw new CheckoutError('Payment could not be cancelled; try again.', 409);
  }

  const cancelled = await ordersRepo.cancelOrderAndRestoreStock(
    orderId,
    paymentIntent.id,
    userId,
    "customer_request"
  );
  let cancellationReason = "customer_request";

  if (!cancelled) {
    const latestOrder = await ordersRepo.findOrderByIdAndUser(orderId, userId);
    if (
      latestOrder?.status !== 'cancelled' ||
      latestOrder.payment_intent_id !== paymentIntent.id
    ) {
      throw new CheckoutError('Order state changed; refresh and try again.', 409);
    }
    cancellationReason = latestOrder.cancellation_reason ?? cancellationReason;
  }

  return {
    orderId,
    status: 'cancelled',
    cancellation_reason: cancellationReason,
  };
}

export async function getUserOrders(userId: number, page: number, limit: number) {
  const result = await ordersRepo.listOrdersByUser(userId, page, limit);
  return {
    orders: result.rows,
    pagination: {
      page,
      limit,
      total: result.total,
      total_pages: Math.ceil(result.total / limit),
    },
  };
}

export async function expirePendingOrders() {
  const candidates = await ordersRepo.findExpiredPendingOrders();
  let expiredCount = 0;

  for (const order of candidates) {
    try {
      let intent: Stripe.PaymentIntent;
      if (order.payment_intent_id) {
        intent = await cancelOrRetrievePaymentIntent(order.payment_intent_id);
      } else {
        if (!order.stripe_idempotency_key || Date.now() - new Date(order.created_at).getTime() >= 23 * 60 * 60 * 1000) {
          console.error(`[CRITICAL] Expired order #${order.id} has no recoverable Stripe idempotency key; manual reconciliation is required.`);
          await ordersRepo.markOrderNeedsReconciliation(order.id);
          continue;
        }
        intent = await stripe.paymentIntents.create(
          {
            amount: order.total_amount_cents,
            currency: "usd",
            metadata: {
              ...(currentDemo() ? { demo: currentDemo()! } : {}),
              orderId: String(order.id),
              userId: String(order.user_id),
            },
            automatic_payment_methods: {
              enabled: true,
              allow_redirects: "never",
            },
          },
          { idempotencyKey: order.stripe_idempotency_key }
        );
        await ordersRepo.attachPaymentIntent(order.id, intent.id);
        intent = await cancelOrRetrievePaymentIntent(intent.id);
      }
      if (intent.status === "canceled") {
        const cancelled = await ordersRepo.cancelOrderAndRestoreStock(
          order.id,
          intent.id,
          undefined,
          "payment_timeout"
        );
        if (cancelled) expiredCount += 1;
      } else if (intent.status === "succeeded") {
        if (intent.currency !== "usd" || intent.amount_received !== order.total_amount_cents) {
          console.error(`[CRITICAL] Payment amount mismatch while expiring order #${order.id}.`);
          continue;
        }
        await ordersRepo.markOrderAsPaid(order.id, intent.id, intent.amount_received);
      } else {
        console.warn(`[ORDER EXPIRY] PaymentIntent for order #${order.id} is still ${intent.status}; will retry.`);
      }
    } catch (error) {
      console.error(`[ORDER EXPIRY] Could not reconcile order #${order.id}; will retry.`, error);
    }
  }

  return expiredCount;
}
