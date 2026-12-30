import { sendError, sendInternalError } from "../../../lib/http-error.js";
import { Request, Response } from 'express';
import { createCategoryService, createProductService, InvalidOrderTransitionError, OrderNotFoundError, ProductNotFoundError, removeProductService, restoreProductService, updateOrderStatusService, updateProductService, updateProductStockService } from '../services/admin.service';
import { generateSlug, isHttpUrl, isNonNegativeInteger, isPositiveInteger } from '../utils';
import { isAdminOrderStatus } from '../admin.types';
import type { CreateProductInput, OrderStatus, UpdateProductInput } from '../admin.types';
import * as adminRepo from '../repositories/admin.repository.js';

const MAX_LIST_LIMIT = 50;

function getPagination(query: Request["query"]) {
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    return isPositiveInteger(page) && isPositiveInteger(limit) && limit <= MAX_LIST_LIMIT
        ? { page, limit }
        : null;
}

function isOrderStatus(value: unknown): value is OrderStatus {
    return value === "pending" || value === "paid" || value === "shipped"
        || value === "cancelled" || value === "delivered";
}

function pageResult(resource: string, rows: unknown[], total: number, page: number, limit: number, extra: Record<string, unknown> = {}) {
    return {
        [resource]: rows,
        pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
        ...extra,
    };
}

export async function listAdminProducts(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return sendError(res, 400, "VALIDATION_FAILED", "page and limit must be positive integers; limit cannot exceed 50.");
    const status = req.query.status ?? "all";
    if (status !== "active" && status !== "discontinued" && status !== "all") {
        return sendError(res, 400, "VALIDATION_FAILED", "status must be active, discontinued, or all.");
    }
    const categoryId = req.query.category_id === undefined ? undefined : Number(req.query.category_id);
    if (categoryId !== undefined && !isPositiveInteger(categoryId)) {
        return sendError(res, 400, "VALIDATION_FAILED", "category_id must be a positive integer.");
    }
    if (req.query.q !== undefined && typeof req.query.q !== "string") {
        return sendError(res, 400, "VALIDATION_FAILED", "q must be a string.");
    }
    try {
        const result = await adminRepo.listAdminProducts({
            ...pagination, status, categoryId,
            search: typeof req.query.q === "string" ? req.query.q.trim() : undefined,
        });
        return res.status(200).json(pageResult("products", result.rows, result.total, pagination.page, pagination.limit, { counts: result.counts }));
    } catch (error) {
        console.error("Error listing admin products:", error);
        return sendInternalError(res);
    }
}

export async function listAdminCategories(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return sendError(res, 400, "VALIDATION_FAILED", "page and limit must be positive integers; limit cannot exceed 50.");
    if (req.query.q !== undefined && typeof req.query.q !== "string") {
        return sendError(res, 400, "VALIDATION_FAILED", "q must be a string.");
    }
    try {
        const result = await adminRepo.listAdminCategories({
            ...pagination, search: typeof req.query.q === "string" ? req.query.q.trim() : undefined,
        });
        return res.status(200).json(pageResult("categories", result.rows, result.total, pagination.page, pagination.limit));
    } catch (error) {
        console.error("Error listing admin categories:", error);
        return sendInternalError(res);
    }
}

export async function listAdminOrders(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return sendError(res, 400, "VALIDATION_FAILED", "page and limit must be positive integers; limit cannot exceed 50.");
    const status = req.query.status;
    if (status !== undefined && !isOrderStatus(status)) {
        return sendError(res, 400, "VALIDATION_FAILED", "Invalid order status.");
    }
    if (req.query.q !== undefined && typeof req.query.q !== "string") {
        return sendError(res, 400, "VALIDATION_FAILED", "q must be a string.");
    }
    let from: Date | undefined;
    if (req.query.from !== undefined) {
        from = typeof req.query.from === "string" ? new Date(req.query.from) : undefined;
        if (!from || Number.isNaN(from.getTime())) {
            return sendError(res, 400, "VALIDATION_FAILED", "from must be an ISO date or time.");
        }
    }
    try {
        const result = await adminRepo.listAdminOrders({
            ...pagination, status: isOrderStatus(status) ? status : undefined,
            search: typeof req.query.q === "string" ? req.query.q.trim() || undefined : undefined,
            from,
        });
        return res.status(200).json(pageResult("orders", result.rows, result.total, pagination.page, pagination.limit, { counts: result.counts }));
    } catch (error) {
        console.error("Error listing admin orders:", error);
        return sendInternalError(res);
    }
}

export async function getAdminOrder(req: Request, res: Response) {
    const orderId = Number(req.params.id);
    if (!isPositiveInteger(orderId)) {
        return sendError(res, 400, "VALIDATION_FAILED", "Order ID must be a positive integer.");
    }
    try {
        const order = await adminRepo.findAdminOrderById(orderId);
        if (!order) return sendError(res, 404, "NOT_FOUND", "Order not found.");
        return res.status(200).json({ order });
    } catch (error) {
        console.error("Error fetching admin order:", error);
        return sendInternalError(res);
    }
}

export async function createCategory(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const { category_name } = req.body;

    if (typeof category_name !== "string") return sendError(res, 400, "VALIDATION_FAILED", 'category name must be a string')
    if (!(category_name?.trim())) return sendError(res, 400, "VALIDATION_FAILED", 'category name is required')

    try {
        const data = await createCategoryService(category_name, adminId)
        return res.status(201).json({ category: data });

    } catch (error) {
        if (error instanceof Error) {
            if (error.message == 'INVALID_CATEGORY_NAME') return sendError(res, 400, "VALIDATION_FAILED", 'Category name cannot produce a valid slug.');
            if (error.message == 'CATEGORY_ALREADY_EXISTS') return sendError(res, 409, "SLUG_TAKEN", error.message);
        }
        console.error('Error creating category:', error);
        return sendInternalError(res);
    }
}

export async function createProduct(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const { name, category_id, description, price_cents, stock_quantity, image_url } = req.body;

    if (typeof name !== "string") return sendError(res, 400, "VALIDATION_FAILED", 'product name must be a string')
    if (!(name?.trim())) return sendError(res, 400, "VALIDATION_FAILED", 'product name is required')

    if (!isPositiveInteger(category_id)) return sendError(res, 400, "VALIDATION_FAILED", 'category_id must be a positive integer')

    if (!isPositiveInteger(price_cents)) return sendError(res, 400, "VALIDATION_FAILED", 'price_cents must be a positive integer')

    if (!isNonNegativeInteger(stock_quantity)) return sendError(res, 400, "VALIDATION_FAILED", 'product quantity must be a non negative integer')
    if (description !== undefined && description !== null && typeof description !== "string") return sendError(res, 400, "VALIDATION_FAILED", 'product description must be a string or null')
    if (image_url !== undefined && image_url !== null && !isHttpUrl(image_url)) return sendError(res, 400, "VALIDATION_FAILED", 'image_url must be a valid HTTP or HTTPS URL, or null.')

    const product: CreateProductInput = {
        name: name.trim(),
        category_id,
        description: typeof description === 'string' ? description.trim() : null,
        price_cents,
        stock_quantity,
        image_url: image_url ?? null,
    };

    try {
        const data = await createProductService(product, adminId)
        return res.status(201).json({ product: data });

    } catch (error) {
        if (error instanceof Error) {
            if (error.message == 'INVALID_PRODUCT_CATEGORY') return sendError(res, 400, "VALIDATION_FAILED", 'invalid product category');
        }
        console.error('Error creating product:', error);
        return sendInternalError(res);
    }
}

export async function updateProductInfo(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const productIdText = req.params.id;
    const productId = Number(productIdText);
    if (!isPositiveInteger(productId)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Product ID must be a positive integer.');
    }

    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Request body must be an object.');
    }

    const { name, category_id, description, price_cents, image_url } = req.body;

    const product: UpdateProductInput = {};
    if (name !== undefined) {
        if (typeof name !== 'string' || !name.trim()) {
            return sendError(res, 400, "VALIDATION_FAILED", 'Product name must be a non-empty string.');
        }
        product.name = name.trim();
    }
    if (category_id !== undefined) {
        if (!isPositiveInteger(category_id)) {
            return sendError(res, 400, "VALIDATION_FAILED", 'category_id must be a positive integer.');
        }
        product.category_id = category_id;
    }
    if (description !== undefined) {
        if (description !== null && typeof description !== 'string') {
            return sendError(res, 400, "VALIDATION_FAILED", 'Product description must be a string or null.');
        }
        product.description = typeof description === 'string' ? description.trim() : null;
    }
    if (price_cents !== undefined) {
        if (!isPositiveInteger(price_cents)) {
            return sendError(res, 400, "VALIDATION_FAILED", 'price_cents must be a positive integer.');
        }
        product.price_cents = price_cents;
    }
    if (image_url !== undefined) {
        if (image_url !== null && !isHttpUrl(image_url)) {
            return sendError(res, 400, "VALIDATION_FAILED", 'image_url must be a valid HTTP or HTTPS URL, or null.');
        }
        product.image_url = image_url;
    }

    if (Object.keys(product).length === 0) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Provide at least one product field to update.');
    }

    try {
        const data = await updateProductService(product, productId, adminId)
        return res.status(200).json({ product: data });

    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return sendError(res, 404, "NOT_FOUND", error.message);
        }
        if (error instanceof Error) {
            if (error.message == 'INVALID_PRODUCT_CATEGORY') return sendError(res, 400, "VALIDATION_FAILED", 'invalid product category');
        }
        console.error('Error updating product:', error);
        return sendInternalError(res);
    }

}

export async function updateProductStock(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Product ID must be a positive integer.');
    }

    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Request body must be an object.');
    }

    const { stock_quantity } = req.body;
    if (!isNonNegativeInteger(stock_quantity)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'stock_quantity must be a non-negative integer.');
    }

    try {
        const product = await updateProductStockService(stock_quantity, productId, adminId);
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return sendError(res, 404, "NOT_FOUND", error.message);
        }
        console.error('Error updating product stock:', error);
        return sendInternalError(res);
    }
}

export async function updateOrderStatus(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const orderId = Number(req.params.id);

    if (!isPositiveInteger(orderId)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Order ID must be a positive integer.');
    }

    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Request body must be an object.');
    }

    const { order_status } = req.body;
    if (!isAdminOrderStatus(order_status)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'order_status must be "shipped" or "delivered".');
    }

    try {
        const order = await updateOrderStatusService(order_status, orderId, adminId);
        return res.status(200).json({ order });
    } catch (error) {
        if (error instanceof OrderNotFoundError) {
            return sendError(res, 404, "NOT_FOUND", error.message);
        }
        if (error instanceof InvalidOrderTransitionError) {
            return sendError(res, 409, "INVALID_TRANSITION", error.message);
        }
        console.error('Error updating order status:', error);
        return sendInternalError(res);
    }
}

export async function removeProduct(req: Request, res: Response) {
    const userId = req.user!.userId;
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Product ID must be a positive integer.');
    }

    try {
        const product = await removeProductService(userId, productId);
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return sendError(res, 404, "NOT_FOUND", error.message);
        }
        console.error('Error discontinuing product', error);
        return sendInternalError(res);
    }
}

export async function restoreProduct(req: Request, res: Response) {
    const userId = req.user!.userId;
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return sendError(res, 400, "VALIDATION_FAILED", 'Product ID must be a positive integer.');
    }

    try {
        const product = await restoreProductService(userId, productId);
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return sendError(res, 404, "NOT_FOUND", error.message);
        }
        console.error('Error restoring product', error);
        return sendInternalError(res);
    }
}


export const STOCK_REASONS = ["restock", "return", "damage", "shrinkage", "correction"] as const;
const MAX_STOCK_DELTA = 100_000;

export async function adjustProductStock(req: Request, res: Response) {
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return sendError(res, 400, "VALIDATION_FAILED", "Product ID must be a positive integer.");
    }
    const { delta, reason } = req.body ?? {};
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_STOCK_DELTA) {
        return sendError(res, 400, "INVALID_DELTA", `delta must be a whole number other than 0, up to ${MAX_STOCK_DELTA} either way.`);
    }
    if (typeof reason !== "string" || !(STOCK_REASONS as readonly string[]).includes(reason)) {
        return sendError(res, 400, "VALIDATION_FAILED", `reason must be one of: ${STOCK_REASONS.join(", ")}.`, { fields: { reason: "Choose a reason." } });
    }
    try {
        const product = await adminRepo.adjustProductStock(delta, reason, productId, req.user!.userId);
        if (!product) return sendError(res, 404, "NOT_FOUND", "Product not found.");
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof adminRepo.StockBelowZeroError) {
            return sendError(res, 422, "STOCK_BELOW_ZERO", `Only ${error.current} in stock. You can remove at most ${error.current}.`, { current: error.current });
        }
        console.error("Error adjusting stock:", error);
        return sendInternalError(res);
    }
}

const AUDIT_KINDS = ["price", "stock", "status", "archive", "catalogue"] as const;

export async function listAuditLogs(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return sendError(res, 400, "VALIDATION_FAILED", "page and limit must be positive integers; limit cannot exceed 50.");
    const kind = req.query.kind;
    if (kind !== undefined && !(AUDIT_KINDS as readonly unknown[]).includes(kind)) {
        return sendError(res, 400, "VALIDATION_FAILED", `kind must be one of: ${AUDIT_KINDS.join(", ")}.`);
    }
    const adminId = req.query.admin_id === undefined ? undefined : Number(req.query.admin_id);
    if (adminId !== undefined && !isPositiveInteger(adminId)) {
        return sendError(res, 400, "VALIDATION_FAILED", "admin_id must be a positive integer.");
    }
    if (req.query.q !== undefined && typeof req.query.q !== "string") {
        return sendError(res, 400, "VALIDATION_FAILED", "q must be a string.");
    }
    try {
        const result = await adminRepo.listAuditLogs({
            ...pagination, kind: kind as adminRepo.AuditKind | undefined, adminId,
            search: typeof req.query.q === "string" ? req.query.q.trim() || undefined : undefined,
        });
        return res.status(200).json(pageResult("entries", result.rows, result.total, pagination.page, pagination.limit, {
            kind_counts: result.kindCounts, admins: result.admins,
        }));
    } catch (error) {
        console.error("Error listing audit log:", error);
        return sendInternalError(res);
    }
}

export async function reviseCategory(req:Request,res:Response) {
  const id = Number(req.params.id);
  const name = typeof req.body?.category_name === "string" ? req.body.category_name.trim() : "";
  const change = req.method === "DELETE" ? null : {name,slug:generateSlug(name)};
  if (!isPositiveInteger(id) || (change && !change.slug)) return sendError(res,400,"VALIDATION_FAILED","Invalid category.");
  try {
    const category = await adminRepo.reviseCategory(id,req.user!.userId,change);
    if (!category) return sendError(res,404,"NOT_FOUND","Category not found.");
    return res.json({category});
  } catch(error) {
    const code = (error as {code?:string}).code;
    if (code === "23505") return sendError(res,409,"SLUG_TAKEN","Category already exists.");
    if (code === "23503") return sendError(res,409,"IN_USE","Move all products, including archived ones, before deleting.");
    return sendInternalError(res);
  }
}

export async function overview(_req:Request,res:Response) {
  res.json(await adminRepo.getOverview());
}
