import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pool, initDb } from "../../../db.js";
import {
  attachPaymentIntent,
  cancelOrderAndRestoreStock,
  createPendingOrderFromCart,
  markOrderAsPaid,
} from "../repositories/order.repository.js";
import { ensureCartForUser } from "../repositories/cart.repository.js";
import { createEcommTestFixture } from "./test-helpers.js";

describe("Order repository transactions", () => {
  let fixture: Awaited<ReturnType<typeof createEcommTestFixture>> | undefined;
  const shippingAddress = {
    recipient_name: "Test Buyer",
    address_line_1: "1 Test Street",
    city: "Test City",
    region: "CA",
    postal_code: "90001",
    country: "US",
  };

  beforeAll(async () => {
    await initDb();
  });

  afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("creates a pending order, snapshots prices, reserves stock, and empties the cart", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({
      name: "Order test monitor",
      priceCents: 19999,
      stockQuantity: 7,
    });
    const cartId = await ensureCartForUser(fixture.userId);
    await pool.query(
      "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, $3)",
      [cartId, productId, 2]
    );

    const order = await createPendingOrderFromCart(fixture.userId, shippingAddress, "test-stripe-key");
    const orderRows = await pool.query(
      "SELECT status, total_amount_cents, shipping_address FROM orders WHERE id = $1",
      [order.orderId]
    );
    const lineRows = await pool.query(
      "SELECT product_id, quantity, unit_price_cents, product_name FROM order_items WHERE order_id = $1",
      [order.orderId]
    );
    const productRows = await pool.query(
      "SELECT stock_quantity FROM products WHERE id = $1",
      [productId]
    );
    const cartRows = await pool.query(
      "SELECT id FROM cart_items WHERE cart_id = $1",
      [cartId]
    );

    expect(order.totalAmountCents).toBe(39998);
    expect(orderRows.rows[0]).toMatchObject({
      status: "pending",
      total_amount_cents: 39998,
      shipping_address: shippingAddress,
    });
    expect(lineRows.rows[0]).toMatchObject({
      product_id: productId,
      quantity: 2,
      unit_price_cents: 19999,
      product_name: "Order test monitor",
    });
    expect(productRows.rows[0].stock_quantity).toBe(5);
    expect(cartRows.rows).toHaveLength(0);
  });

  it("rolls back checkout when the cart is empty or stock is insufficient", async () => {
    fixture = await createEcommTestFixture();

    await expect(createPendingOrderFromCart(fixture.userId, shippingAddress, "test-stripe-key")).rejects.toThrow(
      "Your cart is empty."
    );

    const productId = await fixture.createProduct({ stockQuantity: 1 });
    const cartId = await ensureCartForUser(fixture.userId);
    await pool.query(
      "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, $3)",
      [cartId, productId, 2]
    );

    await expect(createPendingOrderFromCart(fixture.userId, shippingAddress, "test-stripe-key")).rejects.toThrow(
      "Insufficient stock"
    );

    const productRows = await pool.query(
      "SELECT stock_quantity FROM products WHERE id = $1",
      [productId]
    );
    const orders = await pool.query(
      "SELECT id FROM orders WHERE user_id = $1",
      [fixture.userId]
    );
    const cartItems = await pool.query(
      "SELECT id FROM cart_items WHERE cart_id = $1",
      [cartId]
    );

    expect(productRows.rows[0].stock_quantity).toBe(1);
    expect(orders.rows).toHaveLength(0);
    expect(cartItems.rows).toHaveLength(1);
  });

  it("marks an order paid only once for the matching intent and amount", async () => {
    fixture = await createEcommTestFixture();
    const productId = await fixture.createProduct({ priceCents: 2500, stockQuantity: 2 });
    const cartId = await ensureCartForUser(fixture.userId);
    await pool.query(
      "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 1)",
      [cartId, productId]
    );
    const order = await createPendingOrderFromCart(fixture.userId, shippingAddress, "test-stripe-key");
    await attachPaymentIntent(order.orderId, "pi_expected");

    expect(await markOrderAsPaid(order.orderId, "pi_other", 2500)).toBe(false);
    expect(await markOrderAsPaid(order.orderId, "pi_expected", 2501)).toBe(false);
    expect(await markOrderAsPaid(order.orderId, "pi_expected", 2500)).toBe(true);
    expect(await markOrderAsPaid(order.orderId, "pi_expected", 2500)).toBe(false);

    const result = await pool.query("SELECT status FROM orders WHERE id = $1", [order.orderId]);
    expect(result.rows[0].status).toBe("paid");
  });

  it("restores stock once and only for the matching order owner and PaymentIntent", async () => {
    fixture = await createEcommTestFixture();
    const otherUser = await createEcommTestFixture();
    const productId = await fixture.createProduct({ stockQuantity: 5 });

    try {
      const cartId = await ensureCartForUser(fixture.userId);
      await pool.query(
        "INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, 2)",
        [cartId, productId]
      );
      const order = await createPendingOrderFromCart(fixture.userId, shippingAddress, "test-stripe-key");
      await attachPaymentIntent(order.orderId, "pi_cancel_expected");

      expect(await cancelOrderAndRestoreStock(order.orderId, "pi_wrong")).toBe(false);
      expect(await cancelOrderAndRestoreStock(order.orderId, "pi_cancel_expected", otherUser.userId)).toBe(false);

      let productRows = await pool.query(
        "SELECT stock_quantity FROM products WHERE id = $1",
        [productId]
      );
      expect(productRows.rows[0].stock_quantity).toBe(3);

      expect(await cancelOrderAndRestoreStock(order.orderId, "pi_cancel_expected", fixture.userId)).toBe(true);
      expect(await cancelOrderAndRestoreStock(order.orderId, "pi_cancel_expected", fixture.userId)).toBe(false);

      productRows = await pool.query(
        "SELECT stock_quantity FROM products WHERE id = $1",
        [productId]
      );
      expect(productRows.rows[0].stock_quantity).toBe(5);
      const cancelledOrder = await pool.query(
        "SELECT cancellation_reason FROM orders WHERE id = $1",
        [order.orderId]
      );
      expect(cancelledOrder.rows[0].cancellation_reason).toBe("stripe_cancelled");
    } finally {
      await otherUser.cleanup();
    }
  });
});