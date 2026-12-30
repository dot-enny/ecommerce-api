import type { Response } from "express";

/**
 * Machine-readable error codes. Clients branch on `code`; `error` stays a
 * human-readable message for backward compatibility with existing callers.
 */
export type ErrorCode =
  | "VALIDATION_FAILED"
  | "INVALID_CREDENTIALS"
  | "EMAIL_TAKEN"
  | "NOT_STAFF"
  | "TOO_MANY_ATTEMPTS"
  | "AUTH_REQUIRED"
  | "SESSION_EXPIRED"
  | "SESSION_COMPROMISED"
  | "CURRENT_PASSWORD_INCORRECT"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "PRODUCT_UNAVAILABLE"
  | "EXCEEDS_STOCK"
  | "INVALID_QUANTITY"
  | "CART_EMPTY"
  | "STOCK_CONFLICT"
  | "TOTAL_CHANGED"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "REQUEST_IN_PROGRESS"
  | "RECOVERY_REQUIRED"
  | "PAYMENT_UNAVAILABLE"
  | "INVALID_TRANSITION"
  | "IN_USE"
  | "SLUG_TAKEN"
  | "INVALID_DELTA"
  | "STOCK_BELOW_ZERO"
  | "INTERNAL";

export function sendError(
  res: Response,
  status: number,
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>
) {
  return res.status(status).json(details ? { error: message, code, details } : { error: message, code });
}

export function sendInternalError(res: Response, message = "Internal server error.") {
  return sendError(res, 500, "INTERNAL", message);
}
