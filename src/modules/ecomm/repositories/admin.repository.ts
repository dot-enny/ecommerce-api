import { pool } from "../../../db.js";
import type { AdminOrderStatus, CreateProductInput, OrderStatus, UpdateProductInput } from "../admin.types.js";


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

export const updateOrderStatus = async (
    orderStatus: AdminOrderStatus,
    orderId: number,
    allowedPreviousStatuses: readonly OrderStatus[]
) => {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const { rows: [currentOrder] } = await client.query(
            'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
            [orderId]
        );

        if (!currentOrder) {
            await client.query('ROLLBACK');
            return { kind: 'not_found' as const };
        }

        if (!allowedPreviousStatuses.includes(currentOrder.status)) {
            await client.query('ROLLBACK');
            return { kind: 'invalid_transition' as const, currentStatus: currentOrder.status as OrderStatus };
        }

        const { rows: [updatedOrder] } = await client.query(
            `
                UPDATE orders
                SET status = $1
                WHERE id = $2
                RETURNING id, status, total_amount_cents, created_at;
            `,
            [orderStatus, orderId]
        );

        await client.query('COMMIT');
        return { kind: 'updated' as const, order: updatedOrder };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function removeProduct(adminId: number, productId: number) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const { rows: [product] } = await client.query(
      `UPDATE products
       SET deleted_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, name, deleted_at`,
      [productId]
    );

    if (!product) {
      await client.query('ROLLBACK');
      return null;
    }

    await client.query(
      `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, old_value, new_value)
       VALUES ($1, 'product.discontinued', 'product', $2, '{"deleted_at": null}'::jsonb, jsonb_build_object('deleted_at', $3::timestamptz))`,
      [adminId, product.id, product.deleted_at]
    );

    await client.query('COMMIT');
    return product;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function restoreProduct(adminId: number, productId: number) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Grab and lock the existing discontinued row so we can log the real old_value
    const { rows: [existing] } = await client.query(
      `SELECT id, name, deleted_at
       FROM products
       WHERE id = $1 AND deleted_at IS NOT NULL
       FOR UPDATE`,
      [productId]
    );

    if (!existing) {
      await client.query('ROLLBACK');
      return null;
    }

    const { rows: [restored] } = await client.query(
      `UPDATE products
       SET deleted_at = NULL
       WHERE id = $1
       RETURNING id, name, deleted_at`,
      [productId]
    );

    await client.query(
      `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, old_value, new_value)
       VALUES ($1, 'product.restored', 'product', $2, jsonb_build_object('deleted_at', $3::timestamptz), '{"deleted_at": null}'::jsonb)`,
      [adminId, restored.id, existing.deleted_at]
    );

    await client.query('COMMIT');
    return restored;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}