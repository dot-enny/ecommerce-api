export interface ShippingAddress {
  recipient_name: string;
  address_line_1: string;
  address_line_2?: string | null;
  city: string;
  region: string;
  postal_code: string;
  country: string;
  phone?: string | null;
}

export type OrderCancellationReason =
  | "customer_request"
  | "payment_timeout"
  | "stripe_cancelled";
