import { pool } from "../../../db.js";
import { CreateProductInput } from "../admin.types.js";


export const createCategory = async (categoryName: string, categorySlug: string) => {
    const result = await pool.query(
        `
            INSERT INTO categories (name, slug)
            VALUES ($1, $2)
            RETURNING id, name, slug;
        `,
        [categoryName, categorySlug]
    )

    return result.rows[0]
}

export const createProduct = async (product: CreateProductInput) => {
    const { name, category_id, description, price_cents, stock_quantity } = product;

    const result = await pool.query(
        `
            INSERT INTO products (category_id, name, description, price_cents, stock_quantity)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id, category_id, name, description, price_cents, stock_quantity, created_at;
        `,
        [category_id, name, description, price_cents, stock_quantity]
    )

    return result.rows[0]
}