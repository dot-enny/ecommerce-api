import { Request, Response } from 'express';
import { createCategoryService, createProductService } from '../services/admin.service';
import { isNonNegativeInteger, isPositiveInteger } from '../utils';
import { CreateProductInput } from '../admin.types';

export async function createCategory(req: Request, res: Response) {
    const { category_name } = req.body;

    if (typeof category_name !== "string") return res.status(400).json({ error: 'category name must be a string' })
    if (!(category_name?.trim())) return res.status(400).json({ error: 'category name is required' })

    try {
        const data = await createCategoryService(category_name)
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
        const data = await createProductService(product)
        return res.status(201).json({ product: data });

    } catch (error) {
        if (error instanceof Error) {
            if (error.message == 'INVALID_PRODUCT_CATEGORY') return res.status(400).json({ error: 'invalid product category' });
        }
        console.error('Error creating product:', error);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}
