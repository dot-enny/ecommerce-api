export type CreateProductInput = {
  name: string;
  category_id: number;
  description: string | null;
  price_cents: number;
  stock_quantity: number;
};

export type UpdateProductInput = {
  name?: string;
  category_id?: number;
  description?: string | null;
  price_cents?: number;
};

type OrderStatus = 'pending' | 'paid' | 'shipped' | 'cancelled' | 'delivered'

const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};