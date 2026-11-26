import { Request, Response } from 'express';
import * as ordersService from '../services/order.service';
import { CheckoutError } from '../repositories/order.repository.js';

export async function checkout(req: Request, res: Response) {
  const userId = req.user!.userId;
  const idempotencyKey = req.header('Idempotency-Key')?.trim();

  if (!idempotencyKey) {
    return res.status(400).json({
      error: 'Idempotency-Key header is required for checkout.',
    });
  }

  try {
    const result = await ordersService.processCheckout(userId, idempotencyKey);
    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Unexpected checkout error:', error);
    return res.status(500).json({ error: 'Internal server error during checkout.' });
  }
}

export async function getOrderById(req: Request, res: Response) {
  const userId = req.user!.userId;
  const orderId = Number(req.params.orderId);

  if (!Number.isInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ error: 'Invalid order ID.' });
  }

  try {
    const order = await ordersService.getUserOrder(orderId, userId);
    return res.status(200).json(order);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching order:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}

export async function cancelOrder(req: Request, res: Response) {
  const userId = req.user!.userId;
  const orderId = Number(req.params.orderId);

  if (!Number.isInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ error: 'Invalid order ID.' });
  }

  try {
    const result = await ordersService.cancelPendingOrder(orderId, userId);
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error cancelling order:', error);
    return res.status(500).json({ error: 'Internal server error.' });
  }
}