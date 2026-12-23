
import { CreateProductInput } from '../admin.types.js';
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