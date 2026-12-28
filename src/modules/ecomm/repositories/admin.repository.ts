import { pool } from "../../../db.js";
import type { CreateProductInput, UpdateProductInput } from "../admin.types.js";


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

export const updateProduct = async (product: UpdateProductInput, productId: number) => {
    const assignments: string[] = [];
    const values: (string | number | null)[] = [];

    if (product.name !== undefined) {
        values.push(product.name);
        assignments.push(`name = $${values.length}`);
    }
    if (product.category_id !== undefined) {
        values.push(product.category_id);
        assignments.push(`category_id = $${values.length}`);
    }
    if (product.description !== undefined) {
        values.push(product.description);
        assignments.push(`description = $${values.length}`);
    }
    if (product.price_cents !== undefined) {
        values.push(product.price_cents);
        assignments.push(`price_cents = $${values.length}`);
    }

    if (assignments.length === 0) {
        throw new Error("PRODUCT_UPDATE_EMPTY");
    }

    values.push(productId);
    const result = await pool.query(
        `
            UPDATE products
            SET ${assignments.join(", ")}
            WHERE id = $${values.length}
              AND deleted_at IS NULL
            RETURNING id, category_id, name, description, price_cents,
                      stock_quantity, created_at, deleted_at;
        `,
        values
    )

    return result.rows[0] ?? null
}

export const updateProductStock = async (stockQuantity: number, productId: number) => {
    const result = await pool.query(
        `
            UPDATE products
            SET stock_quantity = $1
            WHERE id = $2
              AND deleted_at IS NULL
            RETURNING id, category_id, name, description, price_cents,
                      stock_quantity, created_at, deleted_at;
        `,
        [stockQuantity, productId]
    )

    return result.rows[0] ?? null
}