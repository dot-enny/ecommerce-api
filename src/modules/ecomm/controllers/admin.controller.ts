import { Request, Response } from 'express';
import { createCategoryService, createProductService, InvalidOrderTransitionError, OrderNotFoundError, ProductNotFoundError, removeProductService, restoreProductService, updateOrderStatusService, updateProductService, updateProductStockService } from '../services/admin.service';
import { isHttpUrl, isNonNegativeInteger, isPositiveInteger } from '../utils';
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

function pageResult(resource: string, rows: unknown[], total: number, page: number, limit: number) {
    return {
        [resource]: rows,
        pagination: { page, limit, total, total_pages: Math.ceil(total / limit) },
    };
}

export async function listAdminProducts(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return res.status(400).json({ error: "page and limit must be positive integers; limit cannot exceed 50." });
    const status = req.query.status ?? "all";
    if (status !== "active" && status !== "discontinued" && status !== "all") {
        return res.status(400).json({ error: "status must be active, discontinued, or all." });
    }
    const categoryId = req.query.category_id === undefined ? undefined : Number(req.query.category_id);
    if (categoryId !== undefined && !isPositiveInteger(categoryId)) {
        return res.status(400).json({ error: "category_id must be a positive integer." });
    }
    if (req.query.q !== undefined && typeof req.query.q !== "string") {
        return res.status(400).json({ error: "q must be a string." });
    }
    try {
        const result = await adminRepo.listAdminProducts({
            ...pagination, status, categoryId,
            search: typeof req.query.q === "string" ? req.query.q.trim() : undefined,
        });
        return res.status(200).json(pageResult("products", result.rows, result.total, pagination.page, pagination.limit));
    } catch (error) {
        console.error("Error listing admin products:", error);
        return res.status(500).json({ error: "Internal server error." });
    }
}

export async function listAdminCategories(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return res.status(400).json({ error: "page and limit must be positive integers; limit cannot exceed 50." });
    if (req.query.q !== undefined && typeof req.query.q !== "string") {
        return res.status(400).json({ error: "q must be a string." });
    }
    try {
        const result = await adminRepo.listAdminCategories({
            ...pagination, search: typeof req.query.q === "string" ? req.query.q.trim() : undefined,
        });
        return res.status(200).json(pageResult("categories", result.rows, result.total, pagination.page, pagination.limit));
    } catch (error) {
        console.error("Error listing admin categories:", error);
        return res.status(500).json({ error: "Internal server error." });
    }
}

export async function listAdminOrders(req: Request, res: Response) {
    const pagination = getPagination(req.query);
    if (!pagination) return res.status(400).json({ error: "page and limit must be positive integers; limit cannot exceed 50." });
    const status = req.query.status;
    if (status !== undefined && !isOrderStatus(status)) {
        return res.status(400).json({ error: "Invalid order status." });
    }
    try {
        const result = await adminRepo.listAdminOrders({
            ...pagination, status: isOrderStatus(status) ? status : undefined,
        });
        return res.status(200).json(pageResult("orders", result.rows, result.total, pagination.page, pagination.limit));
    } catch (error) {
        console.error("Error listing admin orders:", error);
        return res.status(500).json({ error: "Internal server error." });
    }
}

export async function getAdminOrder(req: Request, res: Response) {
    const orderId = Number(req.params.id);
    if (!isPositiveInteger(orderId)) {
        return res.status(400).json({ error: "Order ID must be a positive integer." });
    }
    try {
        const order = await adminRepo.findAdminOrderById(orderId);
        if (!order) return res.status(404).json({ error: "Order not found." });
        return res.status(200).json({ order });
    } catch (error) {
        console.error("Error fetching admin order:", error);
        return res.status(500).json({ error: "Internal server error." });
    }
}

export async function createCategory(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const { category_name } = req.body;

    if (typeof category_name !== "string") return res.status(400).json({ error: 'category name must be a string' })
    if (!(category_name?.trim())) return res.status(400).json({ error: 'category name is required' })

    try {
        const data = await createCategoryService(category_name, adminId)
        return res.status(201).json({ category: data });

    } catch (error) {
        if (error instanceof Error) {
            if (error.message == 'INVALID_CATEGORY_NAME') return res.status(400).json({ error: 'Category name cannot produce a valid slug.' });
            if (error.message == 'CATEGORY_ALREADY_EXISTS') return res.status(409).json({ error: error.message });
        }
        console.error('Error creating category:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

export async function createProduct(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const { name, category_id, description, price_cents, stock_quantity, image_url } = req.body;

    if (typeof name !== "string") return res.status(400).json({ error: 'product name must be a string' })
    if (!(name?.trim())) return res.status(400).json({ error: 'product name is required' })

    if (!isPositiveInteger(category_id)) return res.status(400).json({ error: 'category_id must be a positive integer' })

    if (!isPositiveInteger(price_cents)) return res.status(400).json({ error: 'price_cents must be a positive integer' })

    if (!isNonNegativeInteger(stock_quantity)) return res.status(400).json({ error: 'product quantity must be a non negative integer' })
    if (description !== undefined && description !== null && typeof description !== "string") return res.status(400).json({ error: 'product description must be a string or null' })
    if (image_url !== undefined && image_url !== null && !isHttpUrl(image_url)) return res.status(400).json({ error: 'image_url must be a valid HTTP or HTTPS URL, or null.' })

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
            if (error.message == 'INVALID_PRODUCT_CATEGORY') return res.status(400).json({ error: 'invalid product category' });
        }
        console.error('Error creating product:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

export async function updateProductInfo(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const productIdText = req.params.id;
    const productId = Number(productIdText);
    if (!isPositiveInteger(productId)) {
        return res.status(400).json({ error: 'Product ID must be a positive integer.' });
    }

    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Request body must be an object.' });
    }

    const { name, category_id, description, price_cents, image_url } = req.body;

    const product: UpdateProductInput = {};
    if (name !== undefined) {
        if (typeof name !== 'string' || !name.trim()) {
            return res.status(400).json({ error: 'Product name must be a non-empty string.' });
        }
        product.name = name.trim();
    }
    if (category_id !== undefined) {
        if (!isPositiveInteger(category_id)) {
            return res.status(400).json({ error: 'category_id must be a positive integer.' });
        }
        product.category_id = category_id;
    }
    if (description !== undefined) {
        if (description !== null && typeof description !== 'string') {
            return res.status(400).json({ error: 'Product description must be a string or null.' });
        }
        product.description = typeof description === 'string' ? description.trim() : null;
    }
    if (price_cents !== undefined) {
        if (!isPositiveInteger(price_cents)) {
            return res.status(400).json({ error: 'price_cents must be a positive integer.' });
        }
        product.price_cents = price_cents;
    }
    if (image_url !== undefined) {
        if (image_url !== null && !isHttpUrl(image_url)) {
            return res.status(400).json({ error: 'image_url must be a valid HTTP or HTTPS URL, or null.' });
        }
        product.image_url = image_url;
    }

    if (Object.keys(product).length === 0) {
        return res.status(400).json({ error: 'Provide at least one product field to update.' });
    }

    try {
        const data = await updateProductService(product, productId, adminId)
        return res.status(200).json({ product: data });

    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return res.status(404).json({ error: error.message });
        }
        if (error instanceof Error) {
            if (error.message == 'INVALID_PRODUCT_CATEGORY') return res.status(400).json({ error: 'invalid product category' });
        }
        console.error('Error updating product:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }

}

export async function updateProductStock(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return res.status(400).json({ error: 'Product ID must be a positive integer.' });
    }

    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Request body must be an object.' });
    }

    const { stock_quantity } = req.body;
    if (!isNonNegativeInteger(stock_quantity)) {
        return res.status(400).json({ error: 'stock_quantity must be a non-negative integer.' });
    }

    try {
        const product = await updateProductStockService(stock_quantity, productId, adminId);
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return res.status(404).json({ error: error.message });
        }
        console.error('Error updating product stock:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

export async function updateOrderStatus(req: Request, res: Response) {
    const adminId = req.user!.userId;
    const orderId = Number(req.params.id);

    if (!isPositiveInteger(orderId)) {
        return res.status(400).json({ error: 'Order ID must be a positive integer.' });
    }

    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Request body must be an object.' });
    }

    const { order_status } = req.body;
    if (!isAdminOrderStatus(order_status)) {
        return res.status(400).json({ error: 'order_status must be "shipped" or "delivered".' });
    }

    try {
        const order = await updateOrderStatusService(order_status, orderId, adminId);
        return res.status(200).json({ order });
    } catch (error) {
        if (error instanceof OrderNotFoundError) {
            return res.status(404).json({ error: error.message });
        }
        if (error instanceof InvalidOrderTransitionError) {
            return res.status(409).json({ error: error.message });
        }
        console.error('Error updating order status:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

export async function removeProduct(req: Request, res: Response) {
    const userId = req.user!.userId;
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return res.status(400).json({ error: 'Product ID must be a positive integer.' });
    }

    try {
        const product = await removeProductService(userId, productId);
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return res.status(404).json({ error: error.message });
        }
        console.error('Error discontinuing product', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}

export async function restoreProduct(req: Request, res: Response) {
    const userId = req.user!.userId;
    const productId = Number(req.params.id);
    if (!isPositiveInteger(productId)) {
        return res.status(400).json({ error: 'Product ID must be a positive integer.' });
    }

    try {
        const product = await restoreProductService(userId, productId);
        return res.status(200).json({ product });
    } catch (error) {
        if (error instanceof ProductNotFoundError) {
            return res.status(404).json({ error: error.message });
        }
        console.error('Error restoring product', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}
