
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