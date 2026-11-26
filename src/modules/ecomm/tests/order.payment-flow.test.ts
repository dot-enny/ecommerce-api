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

    await expect(processCheckout(7, "attempt-1")).rejects.toThrow("database write failed");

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

    await expect(processCheckout(7, "attempt-2")).rejects.toThrow("network timeout");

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
});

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