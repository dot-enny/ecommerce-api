import { stripe } from "../../../lib/stripe.js";
import { Request, Response } from 'express';
import * as ordersService from '../services/order.service';
import { CheckoutError } from '../repositories/order.repository.js';
import type { ShippingAddress } from '../order.types.js';
import { isPositiveInteger } from '../utils.js';
import { sendError, sendInternalError } from '../../../lib/http-error.js';

function parseShippingAddress(value: unknown): ShippingAddress | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const address = value as Record<string, unknown>;
  const required = ["recipient_name", "address_line_1", "city", "region", "postal_code"];
  if (required.some((key) => typeof address[key] !== "string" || !address[key].trim())) return null;
  if (typeof address.country !== "string" || !/^[A-Za-z]{2}$/.test(address.country)) return null;
  if (address.address_line_2 !== undefined && address.address_line_2 !== null && typeof address.address_line_2 !== "string") return null;
  if (address.phone !== undefined && address.phone !== null && typeof address.phone !== "string") return null;

  const normalized: ShippingAddress = {
    recipient_name: (address.recipient_name as string).trim(),
    address_line_1: (address.address_line_1 as string).trim(),
    city: (address.city as string).trim(),
    region: (address.region as string).trim(),
    postal_code: (address.postal_code as string).trim(),
    country: address.country.toUpperCase(),
  };
  if (typeof address.address_line_2 === "string") normalized.address_line_2 = address.address_line_2.trim() || null;
  if (typeof address.phone === "string") normalized.phone = address.phone.trim() || null;
  if (Object.values(normalized).some((entry) => typeof entry === "string" && entry.length > 200)) return null;
  return normalized;
}

function parsePagination(req: Request) {
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  return isPositiveInteger(page) && isPositiveInteger(limit) && limit <= 50 ? { page, limit } : null;
}

export async function checkout(req: Request, res: Response) {
  const userId = req.user!.userId;
  const idempotencyKey = req.header('Idempotency-Key')?.trim();
  const shippingAddress = parseShippingAddress(req.body?.shipping_address);

  if (!idempotencyKey) {
    return sendError(res, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required for checkout.');
  }
  if (!shippingAddress) {
    return sendError(res, 400, 'VALIDATION_FAILED', 'shipping_address must include recipient_name, address_line_1, city, region, postal_code, and a two-letter country code.');
  }

  const expected = req.body?.expected_total_cents;
  if (expected !== undefined && (!Number.isInteger(expected) || expected < 0)) {
    return sendError(res, 400, 'VALIDATION_FAILED', 'expected_total_cents must be a non-negative integer.');
  }
  if (req.user!.role === 'admin') {
    return sendError(res, 403, 'FORBIDDEN', 'Staff accounts cannot place orders.');
  }

  try {
    const result = await ordersService.processCheckout(userId, idempotencyKey, shippingAddress, expected);
    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return sendError(res, error.statusCode, error.code, error.message, error.details);
    }
    console.error('Unexpected checkout error:', error);
    return sendInternalError(res, 'Internal server error during checkout.');
  }
}

export async function getOrderHistory(req: Request, res: Response) {
  const pagination = parsePagination(req);
  if (!pagination) {
    return sendError(res, 400, "VALIDATION_FAILED", "page and limit must be positive integers; limit cannot exceed 50.");
  }
  try {
    const result = await ordersService.getUserOrders(req.user!.userId, pagination.page, pagination.limit);
    return res.status(200).json(result);
  } catch (error) {
    console.error("Error fetching order history:", error);
    return sendInternalError(res);
  }
}

export async function getOrderById(req: Request, res: Response) {
  const userId = req.user!.userId;
  const orderId = Number(req.params.orderId);

  if (!Number.isInteger(orderId) || orderId <= 0) {
    return sendError(res, 400, 'VALIDATION_FAILED', 'Invalid order ID.');
  }

  try {
    const order = await ordersService.getUserOrder(orderId, userId);
    return res.status(200).json(order);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return sendError(res, error.statusCode, error.code, error.message, error.details);
    }
    console.error('Error fetching order:', error);
    return sendInternalError(res);
  }
}

export async function cancelOrder(req: Request, res: Response) {
  const userId = req.user!.userId;
  const orderId = Number(req.params.orderId);

  if (!Number.isInteger(orderId) || orderId <= 0) {
    return sendError(res, 400, 'VALIDATION_FAILED', 'Invalid order ID.');
  }

  try {
    const result = await ordersService.cancelPendingOrder(orderId, userId);
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return sendError(res, error.statusCode, error.code, error.message, error.details);
    }
    console.error('Error cancelling order:', error);
    return sendInternalError(res);
  }
}

export async function resumePayment(req: Request, res: Response) {
  const id = Number(req.params.orderId);
  if (!isPositiveInteger(id)) return sendError(res,400,"VALIDATION_FAILED","Invalid order ID.");
  try {
    const order = await ordersService.getUserOrder(id,req.user!.userId);
    if (order.status !== "pending" || !order.payment_intent_id) {
      return sendError(res,409,"PAYMENT_UNAVAILABLE","This order is not awaiting payment.");
    }
    const intent = await stripe.paymentIntents.retrieve(order.payment_intent_id);
    if (!intent.client_secret || intent.amount !== order.total_amount_cents || intent.currency !== "usd" ||
      !["requires_payment_method","requires_confirmation","requires_action"].includes(intent.status)) {
      return sendError(res,409,"PAYMENT_UNAVAILABLE","Check the latest payment status before trying again.");
    }
    res.set("Cache-Control","private, no-store");
    return res.json({ clientSecret:intent.client_secret });
  } catch(error) {
    if (error instanceof CheckoutError) return sendError(res,error.statusCode,error.code,error.message);
    return sendError(res,502,"PAYMENT_UNAVAILABLE","Payment is temporarily unavailable.");
  }
}
