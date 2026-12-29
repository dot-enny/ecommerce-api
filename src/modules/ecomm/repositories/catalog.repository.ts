import { pool } from "../../../db.js";

export interface ProductListFilters {
  page: number;
  limit: number;
  categoryId?: number;
  search?: string;
  sort: "newest" | "price_asc" | "price_desc";
}

export async function listCategories() {
  const result = await pool.query(
    `SELECT c.id, c.name, c.slug,
            COUNT(p.id)::int AS product_count
     FROM categories c
     LEFT JOIN products p ON p.category_id = c.id AND p.deleted_at IS NULL
     GROUP BY c.id
     ORDER BY c.name, c.id`
  );
  return result.rows;
}

export async function listProducts(filters: ProductListFilters) {
  const conditions: string[] = ["p.deleted_at IS NULL"];
  const values: (number | string)[] = [];

  if (filters.categoryId !== undefined) {
    values.push(filters.categoryId);
    conditions.push(`p.category_id = $${values.length}`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    conditions.push(`(p.name ILIKE $${values.length} OR p.description ILIKE $${values.length})`);
  }

  const whereClause = conditions.join(" AND ");
  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM products p WHERE ${whereClause}`,
    values
  );

  const sortClause = {
    newest: "p.created_at DESC, p.id DESC",
    price_asc: "p.price_cents ASC, p.id ASC",
    price_desc: "p.price_cents DESC, p.id DESC",
  }[filters.sort];
  const offset = (filters.page - 1) * filters.limit;
  const productValues = [...values, filters.limit, offset];
  const result = await pool.query(
    `SELECT p.id, p.category_id, c.name AS category_name, c.slug AS category_slug,
            p.name, p.description, p.price_cents, p.stock_quantity,
            p.image_url, p.created_at
     FROM products p
     JOIN categories c ON c.id = p.category_id
     WHERE ${whereClause}
     ORDER BY ${sortClause}
     LIMIT $${productValues.length - 1} OFFSET $${productValues.length}`,
    productValues
  );

  return { products: result.rows, total: countResult.rows[0].total as number };
}

export async function findProductById(productId: number) {
  const result = await pool.query(
    `SELECT p.id, p.category_id, c.name AS category_name, c.slug AS category_slug,
            p.name, p.description, p.price_cents, p.stock_quantity,
            p.image_url, p.created_at
     FROM products p
     JOIN categories c ON c.id = p.category_id
     WHERE p.id = $1 AND p.deleted_at IS NULL`,
    [productId]
  );
  return result.rows[0] ?? null;
}
