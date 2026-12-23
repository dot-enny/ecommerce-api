export type CreateProductInput = {
  name: string;
  category_id: number;
  description: string | null;
  price_cents: number;
  stock_quantity: number;
};