import { pool } from "../../../db.js";
import type { PoolClient } from "pg";
import type { AdminOrderStatus, CreateProductInput, OrderStatus, UpdateProductInput } from "../admin.types.js";

async function insertAdminAuditLog(
    client: PoolClient,
    adminId: number,
    action: string,
    entityType: string,
    entityId: number,
    oldValue: unknown,
    newValue: unknown
) {
    await client.query(
        `
            INSERT INTO admin_audit_logs
                (admin_id, action, entity_type, entity_id, old_value, new_value)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
        `,
        [
            adminId,
            action,
            entityType,
            entityId,
            JSON.stringify(oldValue),
            JSON.stringify(newValue),
        ]
    );
}

export const createCategory = async (categoryName: string, categorySlug: string, adminId: number) => {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const { rows: [category] } = await client.query(
            `
                INSERT INTO categories (name, slug)
                VALUES ($1, $2)
                RETURNING id, name, slug;
            `,
            [categoryName, categorySlug]
        );

        await insertAdminAuditLog(
            client,
            adminId,
            'category.created',
            'category',
            category.id,
            null,
            category
        );

        await client.query('COMMIT');
        return category;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export const createProduct = async (product: CreateProductInput, adminId: number) => {
    const { name, category_id, description, price_cents, stock_quantity } = product;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const { rows: [createdProduct] } = await client.query(
            `
                INSERT INTO products (category_id, name, description, price_cents, stock_quantity)
                VALUES ($1, $2, $3, $4, $5)
                RETURNING id, category_id, name, description, price_cents,
                          stock_quantity, created_at;
            `,
            [category_id, name, description, price_cents, stock_quantity]
        );

        await insertAdminAuditLog(
            client,
            adminId,
            'product.created',
            'product',
            createdProduct.id,
            null,
            createdProduct
        );

        await client.query('COMMIT');
        return createdProduct;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export const updateProduct = async (product: UpdateProductInput, productId: number, adminId: number) => {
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

    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const { rows: [existingProduct] } = await client.query(
            `
                SELECT id, category_id, name, description, price_cents,
                       stock_quantity, created_at, deleted_at
                FROM products
                WHERE id = $1 AND deleted_at IS NULL
                FOR UPDATE;
            `,
            [productId]
        );

        if (!existingProduct) {
            await client.query('ROLLBACK');
            return null;
        }

        values.push(productId);
        const { rows: [updatedProduct] } = await client.query(
            `
                UPDATE products
                SET ${assignments.join(", ")}
                WHERE id = $${values.length}
                  AND deleted_at IS NULL
                RETURNING id, category_id, name, description, price_cents,
                          stock_quantity, created_at, deleted_at;
            `,
            values
        );

        await insertAdminAuditLog(
            client,
            adminId,
            'product.updated',
            'product',
            productId,
            existingProduct,
            updatedProduct
        );

        await client.query('COMMIT');
        return updatedProduct ?? null;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

}

export const updateProductStock = async (stockQuantity: number, productId: number, adminId: number) => {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const { rows: [existingProduct] } = await client.query(
            `
                SELECT id, category_id, name, description, price_cents,
                       stock_quantity, created_at, deleted_at
                FROM products
                WHERE id = $1 AND deleted_at IS NULL
                FOR UPDATE;
            `,
            [productId]
        );

        if (!existingProduct) {
            await client.query('ROLLBACK');
            return null;
        }

        const { rows: [updatedProduct] } = await client.query(
            `
                UPDATE products
                SET stock_quantity = $1
                WHERE id = $2
                  AND deleted_at IS NULL
                RETURNING id, category_id, name, description, price_cents,
                          stock_quantity, created_at, deleted_at;
            `,
            [stockQuantity, productId]
        );

        await insertAdminAuditLog(
            client,
            adminId,
            'product.stock_updated',
            'product',
            productId,
            { stock_quantity: existingProduct.stock_quantity },
            { stock_quantity: updatedProduct.stock_quantity }
        );

        await client.query('COMMIT');
        return updatedProduct ?? null;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export const updateOrderStatus = async (
    orderStatus: AdminOrderStatus,
    orderId: number,
    allowedPreviousStatuses: readonly OrderStatus[],
    adminId: number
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

        await insertAdminAuditLog(
            client,
            adminId,
            'order.status_updated',
            'order',
            orderId,
            { status: currentOrder.status },
            { status: updatedOrder.status }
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

    await insertAdminAuditLog(
      client,
      adminId,
      'product.discontinued',
      'product',
      product.id,
      { name: product.name, deleted_at: null },
      { name: product.name, deleted_at: product.deleted_at }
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

    await insertAdminAuditLog(
      client,
      adminId,
      'product.restored',
      'product',
      restored.id,
      { name: existing.name, deleted_at: existing.deleted_at },
      { name: restored.name, deleted_at: null }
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