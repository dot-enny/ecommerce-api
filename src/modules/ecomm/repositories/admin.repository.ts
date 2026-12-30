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
    const { name, category_id, description, price_cents, stock_quantity, image_url } = product;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const { rows: [createdProduct] } = await client.query(
            `
                INSERT INTO products (category_id, name, description, price_cents, stock_quantity, image_url)
                VALUES ($1, $2, $3, $4, $5, $6)
                RETURNING id, category_id, name, description, price_cents,
                          stock_quantity, image_url, created_at;
            `,
            [category_id, name, description, price_cents, stock_quantity, image_url ?? null]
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
    if (product.image_url !== undefined) {
        values.push(product.image_url);
        assignments.push(`image_url = $${values.length}`);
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
                       stock_quantity, image_url, created_at, deleted_at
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
                          stock_quantity, image_url, created_at, deleted_at;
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

export async function listAdminProducts(filters: {
        page: number; limit: number; search?: string; categoryId?: number; status: "active" | "discontinued" | "all";
    }) {
        const base: string[] = [];
        const values: (string | number)[] = [];
        if (filters.categoryId !== undefined) {
            values.push(filters.categoryId);
            base.push(`p.category_id = $${values.length}`);
        }
        if (filters.search) {
            values.push(`%${filters.search}%`);
            base.push(`(p.name ILIKE $${values.length} OR p.description ILIKE $${values.length})`);
        }
        const conditions = [...base];
        if (filters.status === "active") conditions.push("p.deleted_at IS NULL");
        if (filters.status === "discontinued") conditions.push("p.deleted_at IS NOT NULL");
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        const baseWhere = base.length ? `WHERE ${base.join(" AND ")}` : "";

        const count = await pool.query(`SELECT COUNT(*)::int AS total FROM products p ${where}`, values);
        // Chip counts ignore the status filter so each chip shows what it would list.
        const counts = await pool.query(
            `SELECT COUNT(*) FILTER (WHERE p.deleted_at IS NULL)::int AS active,
                    COUNT(*) FILTER (WHERE p.deleted_at IS NOT NULL)::int AS discontinued,
                    COUNT(*)::int AS all
             FROM products p ${baseWhere}`,
            values
        );
        const queryValues = [...values, filters.limit, (filters.page - 1) * filters.limit];
        const result = await pool.query(
            `SELECT p.id, p.category_id, c.name AS category_name, p.name, p.description,
                    p.price_cents, p.stock_quantity, p.image_url, p.deleted_at, p.created_at,
                    (SELECT COUNT(DISTINCT ci.cart_id) FROM cart_items ci WHERE ci.product_id = p.id)::int AS open_carts,
                    (SELECT COUNT(DISTINCT oi.order_id) FROM order_items oi WHERE oi.product_id = p.id)::int AS past_orders
             FROM products p JOIN categories c ON c.id = p.category_id
             ${where}
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
            queryValues
        );
        return { rows: result.rows, total: count.rows[0].total as number, counts: counts.rows[0] as { active: number; discontinued: number; all: number } };
}

export async function listAdminCategories(filters: { page: number; limit: number; search?: string }) {
        const values: string[] = [];
        const where = filters.search
            ? (values.push(`%${filters.search}%`), `WHERE c.name ILIKE $1`)
            : "";
        const count = await pool.query(`SELECT COUNT(*)::int AS total FROM categories c ${where}`, values);
        const queryValues = [...values, filters.limit, (filters.page - 1) * filters.limit];
        const result = await pool.query(
            `SELECT c.id, c.name, c.slug,
                    COUNT(p.id) FILTER (WHERE p.deleted_at IS NULL)::int AS product_count,
                    COUNT(p.id)::int AS all_product_count
             FROM categories c
             LEFT JOIN products p ON p.category_id = c.id
             ${where}
             GROUP BY c.id
             ORDER BY c.name, c.id
             LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
            queryValues
        );
        return { rows: result.rows, total: count.rows[0].total as number };
}

export async function listAdminOrders(filters: { page: number; limit: number; status?: OrderStatus; search?: string; from?: Date }) {
        const base: string[] = [];
        const values: (string | Date)[] = [];
        if (filters.from) {
            values.push(filters.from);
            base.push(`o.created_at >= $${values.length}`);
        }
        if (filters.search) {
            // "ORD-10420", "10420" or part of a customer's name or email.
            const digits = filters.search.replace(/^ord-?/i, "").match(/^\d+$/)?.[0];
            values.push(`%${filters.search}%`);
            const text = `(u.email ILIKE $${values.length} OR u.name ILIKE $${values.length})`;
            if (digits) {
                values.push(`${digits}%`);
                base.push(`(o.id::text LIKE $${values.length} OR ${text})`);
            } else {
                base.push(text);
            }
        }
        const baseWhere = base.length ? `WHERE ${base.join(" AND ")}` : "";
        const conditions = [...base];
        const listValues = [...values];
        if (filters.status) {
            listValues.push(filters.status);
            conditions.push(`o.status = $${listValues.length}`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        const from = "FROM orders o JOIN users u ON u.id = o.user_id";

        const count = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${where}`, listValues);
        // Chip counts ignore the status filter so each chip shows what it would list.
        const grouped = await pool.query(`SELECT o.status, COUNT(*)::int AS n ${from} ${baseWhere} GROUP BY o.status`, values);
        const counts: Record<string, number> = { all: 0, pending: 0, paid: 0, shipped: 0, delivered: 0, cancelled: 0 };
        for (const row of grouped.rows) {
            counts[row.status] = row.n;
            counts.all += row.n;
        }
        const queryValues = [...listValues, filters.limit, (filters.page - 1) * filters.limit];
        const result = await pool.query(
            `SELECT o.id, o.user_id, u.email AS customer_email, u.name AS customer_name, o.status,
                    o.total_amount_cents, o.shipping_address, o.cancellation_reason,
                    o.reconciliation_required, o.created_at,
                    (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id)::int AS item_count,
                    (SELECT json_build_object('productId', oi.product_id, 'name', COALESCE(oi.product_name, p.name))
                       FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id
                      WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_item
             ${from}
             ${where}
             ORDER BY o.created_at DESC, o.id DESC
             LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
            queryValues
        );
        return { rows: result.rows, total: count.rows[0].total as number, counts };
}

export async function findAdminOrderById(orderId: number) {
    const result = await pool.query(
        `SELECT o.id, o.user_id, u.email AS customer_email, u.name AS customer_name, o.status,
                o.total_amount_cents, o.shipping_address, o.cancellation_reason,
                o.reconciliation_required, o.created_at,
                COALESCE(
                    json_agg(json_build_object(
                        'productId', oi.product_id,
                        'name', COALESCE(oi.product_name, p.name),
                        'quantity', oi.quantity,
                        'unitPriceCents', oi.unit_price_cents
                    ) ORDER BY oi.id) FILTER (WHERE oi.id IS NOT NULL),
                    '[]'
                ) AS items
         FROM orders o
         JOIN users u ON u.id = o.user_id
         LEFT JOIN order_items oi ON oi.order_id = o.id
         LEFT JOIN products p ON p.id = oi.product_id
         WHERE o.id = $1
         GROUP BY o.id, u.email, u.name`,
        [orderId]
    );
    return result.rows[0] ?? null;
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

export class StockBelowZeroError extends Error {
    constructor(public readonly current: number) {
        super("STOCK_BELOW_ZERO");
    }
}

/**
 * Adds a signed amount to the current stock under a row lock, and writes the
 * audit entry (with the reason) in the same transaction. Two people adjusting
 * at once both apply: neither overwrites the other, and stock never goes
 * below zero. Returns null when the product is missing or archived.
 */
export const adjustProductStock = async (delta: number, reason: string, productId: number, adminId: number) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [existing] } = await client.query(
            `SELECT id, stock_quantity FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
            [productId]
        );
        if (!existing) {
            await client.query('ROLLBACK');
            return null;
        }
        if (existing.stock_quantity + delta < 0) {
            await client.query('ROLLBACK');
            throw new StockBelowZeroError(existing.stock_quantity);
        }
        const { rows: [updated] } = await client.query(
            `UPDATE products SET stock_quantity = stock_quantity + $1 WHERE id = $2
             RETURNING id, category_id, name, description, price_cents, stock_quantity, image_url, created_at, deleted_at`,
            [delta, productId]
        );
        await insertAdminAuditLog(
            client, adminId, 'product.stock_adjusted', 'product', productId,
            { stock_quantity: existing.stock_quantity },
            { stock_quantity: updated.stock_quantity, delta, reason }
        );
        await client.query('COMMIT');
        return updated;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

export type AuditKind = 'price' | 'stock' | 'status' | 'archive' | 'catalogue';

const AUDIT_KIND_SQL = `
    CASE
        WHEN a.action IN ('product.stock_updated', 'product.stock_adjusted') THEN 'stock'
        WHEN a.action = 'product.updated'
             AND (a.old_value->>'price_cents') IS DISTINCT FROM (a.new_value->>'price_cents') THEN 'price'
        WHEN a.action = 'order.status_updated' THEN 'status'
        WHEN a.action IN ('product.discontinued', 'product.restored') THEN 'archive'
        ELSE 'catalogue'
    END`;

/** Read-only view of the append-only audit log, newest first, with who and what each entry was about. */
export async function listAuditLogs(filters: { page: number; limit: number; kind?: AuditKind; adminId?: number; search?: string }) {
    const base: string[] = [];
    const values: (string | number)[] = [];
    if (filters.adminId !== undefined) {
        values.push(filters.adminId);
        base.push(`a.admin_id = $${values.length}`);
    }
    if (filters.search) {
        values.push(`%${filters.search}%`);
        const text = `$${values.length}`;
        const digits = filters.search.match(/(\d+)$/)?.[1];
        let idMatch = "";
        if (digits) {
            values.push(Number(digits));
            idMatch = ` OR a.entity_id = $${values.length}`;
        }
        base.push(`(${LABEL_SQL} ILIKE ${text}${idMatch})`);
    }
    const baseWhere = base.length ? `WHERE ${base.join(" AND ")}` : "";
    const listValues = [...values];
    const conditions = [...base];
    if (filters.kind) {
        listValues.push(filters.kind);
        conditions.push(`(${AUDIT_KIND_SQL}) = $${listValues.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const from = `
        FROM admin_audit_logs a
        LEFT JOIN users adm ON adm.id = a.admin_id
        LEFT JOIN products p ON a.entity_type = 'product' AND p.id = a.entity_id
        LEFT JOIN categories c ON a.entity_type = 'category' AND c.id = a.entity_id
        LEFT JOIN orders o ON a.entity_type = 'order' AND o.id = a.entity_id
        LEFT JOIN users ou ON ou.id = o.user_id`;

    const count = await pool.query(`SELECT COUNT(*)::int AS total ${from} ${where}`, listValues);
    const kinds = await pool.query(`SELECT (${AUDIT_KIND_SQL}) AS kind, COUNT(*)::int AS n ${from} ${baseWhere} GROUP BY 1`, values);
    const kindCounts: Record<string, number> = { all: 0, price: 0, stock: 0, status: 0, archive: 0, catalogue: 0 };
    for (const row of kinds.rows) {
        kindCounts[row.kind] = row.n;
        kindCounts.all += row.n;
    }
    const admins = await pool.query(
        `SELECT DISTINCT adm.id, COALESCE(NULLIF(adm.name, ''), adm.email) AS name
         FROM admin_audit_logs a JOIN users adm ON adm.id = a.admin_id ORDER BY name`
    );
    const queryValues = [...listValues, filters.limit, (filters.page - 1) * filters.limit];
    const result = await pool.query(
        `SELECT a.id, a.created_at, a.action, (${AUDIT_KIND_SQL}) AS kind,
                a.admin_id, COALESCE(NULLIF(adm.name, ''), adm.email) AS admin_name,
                a.entity_type, a.entity_id, ${LABEL_SQL} AS target_label,
                a.old_value, a.new_value
         ${from}
         ${where}
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
        queryValues
    );
    return { rows: result.rows, total: count.rows[0].total as number, kindCounts, admins: admins.rows };
}

// What an entry was about, in words: the product or category name, or "Order for <customer>".
const LABEL_SQL = `COALESCE(
        p.name, c.name,
        CASE WHEN a.entity_type = 'order' THEN 'Order for ' || COALESCE(NULLIF(ou.name, ''), ou.email) END,
        a.old_value->>'name', a.new_value->>'name', a.entity_type || ' ' || a.entity_id
    )`;

export async function reviseCategory(id:number,adminId:number,change:{name:string;slug:string}|null) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await client.query("SELECT * FROM categories WHERE id=$1 FOR UPDATE",[id]);
    if (!before.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    const result = change
      ? await client.query("UPDATE categories SET name=$2,slug=$3 WHERE id=$1 RETURNING *",[id,change.name,change.slug])
      : await client.query("DELETE FROM categories WHERE id=$1 RETURNING *",[id]);
    await insertAdminAuditLog(client,adminId,change ? "category.renamed":"category.deleted","category",id,before.rows[0],change);
    await client.query("COMMIT");
    return result.rows[0];
  } catch(e) {
    await client.query("ROLLBACK");
    throw e;
  } finally { client.release(); }
}

export async function getOverview() {
  const result = await pool.query(`SELECT
    COUNT(*) FILTER (WHERE status='paid')::int AS ready,
    COUNT(*) FILTER (WHERE status='shipped')::int AS shipped,
    COUNT(*) FILTER (WHERE status='delivered')::int AS delivered,
    COALESCE(SUM(total_amount_cents) FILTER (WHERE status IN ('paid','shipped','delivered')),0)::float8 AS sales,
    (SELECT count(*)::int FROM products WHERE deleted_at IS NULL AND stock_quantity <= 5) AS low
    FROM orders`);
  return result.rows[0];
}
