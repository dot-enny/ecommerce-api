import { pool } from "../../../db.js";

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