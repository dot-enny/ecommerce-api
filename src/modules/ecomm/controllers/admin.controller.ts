import { Request, Response } from 'express';
import { createCategoryService, createProductService, InvalidOrderTransitionError, OrderNotFoundError, ProductNotFoundError, removeProductService, restoreProductService, updateOrderStatusService, updateProductService, updateProductStockService } from '../services/admin.service';
import { isNonNegativeInteger, isPositiveInteger } from '../utils';
import { isAdminOrderStatus } from '../admin.types';
import type { CreateProductInput, UpdateProductInput } from '../admin.types';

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
    const { name, category_id, description, price_cents, stock_quantity } = req.body;

    if (typeof name !== "string") return res.status(400).json({ error: 'product name must be a string' })
    if (!(name?.trim())) return res.status(400).json({ error: 'product name is required' })

    if (!isPositiveInteger(category_id)) return res.status(400).json({ error: 'category_id must be a positive integer' })

    if (!isPositiveInteger(price_cents)) return res.status(400).json({ error: 'price_cents must be a positive integer' })

    if (!isNonNegativeInteger(stock_quantity)) return res.status(400).json({ error: 'product quantity must be a non negative integer' })
    if (description !== undefined && description !== null && typeof description !== "string") return res.status(400).json({ error: 'product description must be a string or null' })

    const product: CreateProductInput = {
        name: name.trim(),
        category_id,
        description: typeof description === 'string' ? description.trim() : null,
        price_cents,
        stock_quantity,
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

    const { name, category_id, description, price_cents } = req.body;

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
