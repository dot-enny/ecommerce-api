import { Request, Response } from 'express';
import { createCategoryService } from '../services/admin.service';

export async function createCategory(req: Request, res: Response) {
    const { category_name } = req.body;

    if (typeof category_name !== "string" ) return res.status(400).json({ error: 'category name must be a string' })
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
