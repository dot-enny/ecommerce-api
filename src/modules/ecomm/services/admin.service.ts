
import { ADMIN_ORDER_TRANSITIONS, type AdminOrderStatus, type CreateProductInput, type OrderStatus, type UpdateProductInput } from '../admin.types.js';
import * as adminRepo from '../repositories/admin.repository.js'
import { generateSlug } from '../utils.js'

function isSlugConflict(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === '23505'
    && 'constraint' in error
    && error.constraint === 'categories_slug_key';
}

function hasNoCategory(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === '23503'
    && 'constraint' in error
    && error.constraint === 'products_category_id_fkey';
}

export const createCategoryService = async (categoryName: string) => {
  const categorySlug = generateSlug(categoryName);
  if (!categorySlug) throw new Error('INVALID_CATEGORY_NAME');

  try {
    return await adminRepo.createCategory(categoryName, categorySlug)
  } catch (error) {
    if (isSlugConflict(error)) {
      throw new Error('CATEGORY_ALREADY_EXISTS');
    }
    throw error;
  }
}

export const createProductService = async (product: CreateProductInput) => {
  try {
    return await adminRepo.createProduct(product)
  } catch (error) {
    if (hasNoCategory(error)) {
      throw new Error('INVALID_PRODUCT_CATEGORY');
    }
    throw error;
  }
}

export class ProductNotFoundError extends Error {
  constructor() {
    super('Active product not found.');
    this.name = 'ProductNotFoundError';
  }
}

export class OrderNotFoundError extends Error {
  constructor() {
    super('Order not found.');
    this.name = 'OrderNotFoundError';
  }
}

export class InvalidOrderTransitionError extends Error {
  constructor(currentStatus: OrderStatus, requestedStatus: AdminOrderStatus) {
    super(`Cannot transition order from "${currentStatus}" to "${requestedStatus}".`);
    this.name = 'InvalidOrderTransitionError';
  }
}

export const updateProductService = async (product: UpdateProductInput, productId: number) => {
  let updatedProduct;
  try {
    updatedProduct = await adminRepo.updateProduct(product, productId)
  } catch (error) {
    if (hasNoCategory(error)) {
      throw new Error('INVALID_PRODUCT_CATEGORY');
    }
    throw error;
  }

  if (!updatedProduct) {
    throw new ProductNotFoundError();
  }

  return updatedProduct;
}

export const updateProductStockService = async (stockQuantity: number, productId: number) => {
  const updatedProduct = await adminRepo.updateProductStock(stockQuantity, productId);

  if (!updatedProduct) {
    throw new ProductNotFoundError();
  }

  return updatedProduct;
}

export const updateOrderStatusService = async (orderStatus: AdminOrderStatus, orderId: number) => {
  const result = await adminRepo.updateOrderStatus(
    orderStatus,
    orderId,
    ADMIN_ORDER_TRANSITIONS[orderStatus]
  );

  if (result.kind === 'not_found') {
    throw new OrderNotFoundError();
  }
  if (result.kind === 'invalid_transition') {
    throw new InvalidOrderTransitionError(result.currentStatus, orderStatus);
  }

  return result.order;
}

export const removeProductService = async (adminId: number, productId: number) => {
  const record = await adminRepo.removeProduct(adminId, productId);

  if (!record) {
    throw new ProductNotFoundError();
  }

  return record;
}
export const restoreProductService = async (adminId: number, productId: number) => {
  const record = await adminRepo.restoreProduct(adminId, productId);

  if (!record) {
    throw new ProductNotFoundError();
  }

  return record;
}
