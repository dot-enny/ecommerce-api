import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const mocks = vi.hoisted(() => ({
  stripe: {
    paymentIntents: {
      create: vi.fn(),
      cancel: vi.fn(),
      retrieve: vi.fn(),
    },
    webhooks: {
      constructEvent: vi.fn(),
    },
  },
  redis: {
    set: vi.fn(),
    get: vi.fn(),
    del: vi.fn(),
  },
  orders: {
    createPendingOrderFromCart: vi.fn(),
    attachPaymentIntent: vi.fn(),
    markOrderAsPaid: vi.fn(),
    cancelOrderAndRestoreStock: vi.fn(),
    findOrderByIdAndUser: vi.fn(),
    findExpiredPendingOrders: vi.fn(),
    markOrderNeedsReconciliation: vi.fn(),
  },
}));

vi.mock("../../../lib/stripe", () => ({ stripe: mocks.stripe }));
vi.mock("../../../redis", () => ({ redis: mocks.redis }));
vi.mock("../repositories/order.repository.js", () => ({
  CheckoutError: class CheckoutError extends Error {
    constructor(message: string, public statusCode = 400) {
      super(message);
      this.name = "CheckoutError";
    }
  },
  ...mocks.orders,
}));

import { processCheckout, cancelPendingOrder } from "../services/order.service.js";
import { handleStripeWebhook } from "../controllers/webhook.controller.js";

describe("order payment lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_unit_test_secret";
    mocks.redis.set.mockResolvedValue("OK");
    mocks.redis.del.mockResolvedValue(1);
    mocks.orders.createPendingOrderFromCart.mockResolvedValue({
      orderId: 41,
      totalAmountCents: 2500,
    });
    mocks.orders.attachPaymentIntent.mockResolvedValue(undefined);
    mocks.orders.cancelOrderAndRestoreStock.mockResolvedValue(true);
    mocks.orders.markOrderAsPaid.mockResolvedValue(true);
    mocks.orders.findExpiredPendingOrders.mockResolvedValue([]);
  });

  it("matches the storefront's card-only Stripe Payment Element", async () => {
    mocks.stripe.paymentIntents.create.mockResolvedValue({
      id: "pi_card",
      client_secret: "secret_card",
      status: "requires_payment_method",
    });
    await processCheckout(7, "card-only", testShippingAddress);
    const [params] = mocks.stripe.paymentIntents.create.mock.calls[0];
    expect(params.allowed_payment_method_types).toEqual(["card"]);
    expect(params).not.toHaveProperty("automatic_payment_methods");
  });

  it("cancels the Stripe intent before releasing reserved stock on checkout compensation", async () => {
    mocks.stripe.paymentIntents.create.mockResolvedValue({
      id: "pi_checkout",
      client_secret: "secret_checkout",
      status: "requires_payment_method",
    });
    mocks.orders.attachPaymentIntent.mockRejectedValue(new Error("database write failed"));
    mocks.stripe.paymentIntents.cancel.mockResolvedValue({
      id: "pi_checkout",
      status: "canceled",
    });

    await expect(processCheckout(7, "attempt-1", testShippingAddress)).rejects.toThrow("database write failed");

    expect(mocks.stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_checkout");
    expect(mocks.orders.cancelOrderAndRestoreStock).toHaveBeenCalledWith(41, "pi_checkout");
    expect(
      mocks.stripe.paymentIntents.cancel.mock.invocationCallOrder[0]
    ).toBeLessThan(
      mocks.orders.cancelOrderAndRestoreStock.mock.invocationCallOrder[0]
    );
  });

  it("keeps stock reserved and blocks retries when Stripe creation has an unknown outcome", async () => {
    mocks.stripe.paymentIntents.create.mockRejectedValue(new Error("network timeout"));

    await expect(processCheckout(7, "attempt-2", testShippingAddress)).rejects.toThrow("network timeout");

    expect(mocks.orders.cancelOrderAndRestoreStock).not.toHaveBeenCalled();
    expect(mocks.redis.del).not.toHaveBeenCalled();
    expect(mocks.redis.set).toHaveBeenLastCalledWith(
      "idempotency:checkout:7:attempt-2",
      JSON.stringify({ status: "RECOVERY_REQUIRED", orderId: 41 }),
      "EX",
      86400
    );
  });

  it("does not restore stock when cancellation discovers the payment already succeeded", async () => {
    mocks.orders.findOrderByIdAndUser.mockResolvedValue({
      id: 41,
      status: "pending",
      total_amount_cents: 2500,
      payment_intent_id: "pi_paid",
    });
    mocks.stripe.paymentIntents.cancel.mockRejectedValue(new Error("already succeeded"));
    mocks.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_paid",
      status: "succeeded",
      currency: "usd",
      amount_received: 2500,
    });

    await expect(cancelPendingOrder(41, 7)).rejects.toThrow("Payment already succeeded");

    expect(mocks.orders.markOrderAsPaid).toHaveBeenCalledWith(41, "pi_paid", 2500);
    expect(mocks.orders.cancelOrderAndRestoreStock).not.toHaveBeenCalled();
  });

  it("leaves the order pending after an individual payment attempt fails", async () => {
    mocks.stripe.webhooks.constructEvent.mockReturnValue({
      id: "evt_failed",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_retryable",
          metadata: { orderId: "41" },
        },
      },
    });

    const response = createWebhookResponse();
    await handleStripeWebhook(createWebhookRequest(), response as unknown as Response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(mocks.orders.cancelOrderAndRestoreStock).not.toHaveBeenCalled();
  });

  it("only marks the order paid using the matching intent and received amount", async () => {
    mocks.stripe.webhooks.constructEvent.mockReturnValue({
      id: "evt_succeeded",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_paid",
          metadata: { orderId: "41" },
          currency: "usd",
          amount_received: 2500,
        },
      },
    });

    const response = createWebhookResponse();
    await handleStripeWebhook(createWebhookRequest(), response as unknown as Response);

    expect(mocks.orders.markOrderAsPaid).toHaveBeenCalledWith(41, "pi_paid", 2500);
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it("restores stock from a cancellation event only for its PaymentIntent", async () => {
    mocks.stripe.webhooks.constructEvent.mockReturnValue({
      id: "evt_canceled",
      type: "payment_intent.canceled",
      data: {
        object: {
          id: "pi_canceled",
          metadata: { orderId: "41" },
        },
      },
    });

    const response = createWebhookResponse();
    await handleStripeWebhook(createWebhookRequest(), response as unknown as Response);

    expect(mocks.orders.cancelOrderAndRestoreStock).toHaveBeenCalledWith(41, "pi_canceled");
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it("expires old pending orders only after Stripe confirms cancellation", async () => {
    mocks.orders.findExpiredPendingOrders.mockResolvedValue([
      { id: 41, payment_intent_id: "pi_expired", total_amount_cents: 2500 },
    ]);
    mocks.stripe.paymentIntents.cancel.mockResolvedValue({
      id: "pi_expired",
      status: "canceled",
    });

    const { expirePendingOrders } = await import("../services/order.service.js");
    await expect(expirePendingOrders()).resolves.toBe(1);
    expect(mocks.orders.cancelOrderAndRestoreStock).toHaveBeenCalledWith(
      41,
      "pi_expired",
      undefined,
      "payment_timeout"
    );
  });

  it("recovers an unknown Stripe create outcome with the persisted idempotency key before cancelling", async () => {
    mocks.orders.findExpiredPendingOrders.mockResolvedValue([
      {
        id: 41,
        user_id: 7,
        payment_intent_id: null,
        total_amount_cents: 2500,
        stripe_idempotency_key: "persisted-stripe-key",
        created_at: new Date(Date.now() - 31 * 60 * 1000),
      },
    ]);
    mocks.stripe.paymentIntents.create.mockResolvedValue({
      id: "pi_recovered",
      status: "requires_payment_method",
    });
    mocks.stripe.paymentIntents.cancel.mockResolvedValue({
      id: "pi_recovered",
      status: "canceled",
    });

    const { expirePendingOrders } = await import("../services/order.service.js");
    await expect(expirePendingOrders()).resolves.toBe(1);
    expect(mocks.stripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 2500,
        currency: "usd",
        metadata: { orderId: "41", userId: "7" },
        allowed_payment_method_types: ["card"],
      }),
      { idempotencyKey: "persisted-stripe-key" }
    );
    expect(mocks.orders.attachPaymentIntent).toHaveBeenCalledWith(41, "pi_recovered");
    expect(mocks.orders.cancelOrderAndRestoreStock).toHaveBeenCalledWith(
      41,
      "pi_recovered",
      undefined,
      "payment_timeout"
    );
  });

  it("marks a timed-out order paid instead of restoring stock when Stripe already succeeded", async () => {
    mocks.orders.findExpiredPendingOrders.mockResolvedValue([
      { id: 41, payment_intent_id: "pi_paid", total_amount_cents: 2500 },
    ]);
    mocks.stripe.paymentIntents.cancel.mockRejectedValue(new Error("already succeeded"));
    mocks.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_paid",
      status: "succeeded",
      currency: "usd",
      amount_received: 2500,
    });

    const { expirePendingOrders } = await import("../services/order.service.js");
    await expect(expirePendingOrders()).resolves.toBe(0);
    expect(mocks.orders.markOrderAsPaid).toHaveBeenCalledWith(41, "pi_paid", 2500);
    expect(mocks.orders.cancelOrderAndRestoreStock).not.toHaveBeenCalled();
  });

  it("leaves stock reserved while an expired order's Stripe state is unresolved", async () => {
    mocks.orders.findExpiredPendingOrders.mockResolvedValue([
      { id: 41, payment_intent_id: "pi_unknown", total_amount_cents: 2500 },
    ]);
    mocks.stripe.paymentIntents.cancel.mockRejectedValue(new Error("temporary Stripe error"));
    mocks.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_unknown",
      status: "requires_payment_method",
    });

    const { expirePendingOrders } = await import("../services/order.service.js");
    await expect(expirePendingOrders()).resolves.toBe(0);
    expect(mocks.orders.cancelOrderAndRestoreStock).not.toHaveBeenCalled();
    expect(mocks.orders.markOrderAsPaid).not.toHaveBeenCalled();
  });
});

const testShippingAddress = {
  recipient_name: "Test Buyer",
  address_line_1: "1 Test Street",
  city: "Test City",
  region: "CA",
  postal_code: "90001",
  country: "US",
};

function createWebhookRequest(): Request {
  return {
    headers: { "stripe-signature": "test_signature" },
    body: Buffer.from("{}"),
  } as Request;
}

function createWebhookResponse() {
  const response = {
    status: vi.fn(),
    json: vi.fn(),
    send: vi.fn(),
  };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  response.send.mockReturnValue(response);
  return response;
}
