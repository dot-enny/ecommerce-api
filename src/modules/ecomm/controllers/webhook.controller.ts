import { withDemo } from "../../../scope.js";
import { isActiveDemo } from "../../../demo.js";
import { Request, Response } from 'express';
import Stripe from 'stripe';
import { stripe } from '../../../lib/stripe.js';
import * as ordersRepo from '../repositories/order.repository.js';

export async function handleStripeWebhook(req: Request, res: Response) {
  const signature = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!signature || typeof signature !== 'string' || !webhookSecret) {
    return res.status(400).json({ error: 'Missing Stripe webhook signature or secret.' });
  }

  let event: Stripe.Event;

  // 1. Verify cryptographic signature using the raw unparsed Buffer body
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown signature error';
    console.error(`Webhook signature verification failed: ${message}`);
    return res.status(400).send(`Webhook Error: ${message}`);
  }

  // 2. Process payment lifecycle events
  try {
    const demo = (event.data.object as Stripe.PaymentIntent).metadata?.demo;
    if (demo) {
      if (process.env.DEMO_MODE !== "true" || !await isActiveDemo(demo)) return res.json({received:true});
      return await withDemo(demo, () => applyEvent(event, res));
    }
    return await applyEvent(event, res);
  } catch (error) {
    console.error("Webhook processing failed", error);
    return res.sendStatus(500);
  }
}

async function applyEvent(event: Stripe.Event, res: Response) {
  try {
    switch (event.type) {
      case 'payment_intent.succeeded': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        const orderId = Number(paymentIntent.metadata.orderId);

        if (Number.isInteger(orderId) && orderId > 0 && paymentIntent.currency === 'usd') {
          const updated = await ordersRepo.markOrderAsPaid(
            orderId,
            paymentIntent.id,
            paymentIntent.amount_received
          );
          if (updated) {
            console.log(`[WEBHOOK] Order #${orderId} confirmed as PAID.`);
          } else {
            console.log(`[WEBHOOK] Order #${orderId} already processed (idempotent skip).`);
          }
        }
        break;
      }

      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;

        console.warn(
          `Payment attempt failed for order ${paymentIntent.metadata.orderId}.`
        );
        break;
      }

      case 'payment_intent.canceled': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        const orderId = Number(paymentIntent.metadata.orderId);

        if (Number.isInteger(orderId) && orderId > 0) {
          const cancelled = await ordersRepo.cancelOrderAndRestoreStock(
            orderId,
            paymentIntent.id
          );
          if (cancelled) {
            console.log(`[WEBHOOK] Order #${orderId} cancelled & stock restored.`);
          }
        }
        break;
      }

      default:
        // Acknowledge other Stripe events cleanly so Stripe doesn't retry them
        break;
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    // Returning 500 tells Stripe to retry delivery with exponential backoff
    console.error(`[WEBHOOK] Error processing event ${event.id}:`, error);
    return res.status(500).json({ error: 'Webhook handler failed.' });
  }
}
