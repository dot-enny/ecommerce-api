export type CreateProductInput = {
  name: string;
  category_id: number;
  description: string | null;
  price_cents: number;
  stock_quantity: number;
  image_url?: string | null;
};

export type UpdateProductInput = {
  name?: string;
  category_id?: number;
  description?: string | null;
  price_cents?: number;
  image_url?: string | null;
};

export type OrderStatus = 'pending' | 'paid' | 'shipped' | 'cancelled' | 'delivered';
export type AdminOrderStatus = 'shipped' | 'delivered';

export const ADMIN_ORDER_TRANSITIONS: Record<AdminOrderStatus, readonly OrderStatus[]> = {
  shipped: ['paid'],
  delivered: ['shipped'],
};

export function isAdminOrderStatus(value: unknown): value is AdminOrderStatus {
  return value === 'shipped' || value === 'delivered';
}