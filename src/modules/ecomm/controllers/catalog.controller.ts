import { sendError, sendInternalError } from "../../../lib/http-error.js";
import type { Request, Response } from "express";
import * as catalogRepo from "../repositories/catalog.repository.js";
import { isPositiveInteger } from "../utils.js";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function getPagination(query: Request["query"]) {
  const page = query.page === undefined ? DEFAULT_PAGE : Number(query.page);
  const limit = query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);

  if (!isPositiveInteger(page) || !isPositiveInteger(limit) || limit > MAX_LIMIT) {
    return null;
  }
  return { page, limit };
}

export async function getCategories(_req: Request, res: Response) {
  try {
    return res.status(200).json({ categories: await catalogRepo.listCategories() });
  } catch (error) {
    console.error("Error listing categories:", error);
    return sendInternalError(res);
  }
}

export async function getProducts(req: Request, res: Response) {
  const pagination = getPagination(req.query);
  if (!pagination) {
    return sendError(res, 400, "VALIDATION_FAILED", "page and limit must be positive integers; limit cannot exceed 50.");
  }

  const categoryId = req.query.category_id === undefined ? undefined : Number(req.query.category_id);
  if (categoryId !== undefined && !isPositiveInteger(categoryId)) {
    return sendError(res, 400, "VALIDATION_FAILED", "category_id must be a positive integer.");
  }

  const search = typeof req.query.q === "string" ? req.query.q.trim() : undefined;
  if (req.query.q !== undefined && search === undefined) {
    return sendError(res, 400, "VALIDATION_FAILED", "q must be a string.");
  }

  const sort = req.query.sort ?? "newest";
  if (sort !== "newest" && sort !== "price_asc" && sort !== "price_desc") {
    return sendError(res, 400, "VALIDATION_FAILED", "sort must be newest, price_asc, or price_desc.");
  }

  try {
    const result = await catalogRepo.listProducts({
      ...pagination,
      categoryId,
      search,
      sort,
    });
    return res.status(200).json({
      products: result.products,
      pagination: {
        ...pagination,
        total: result.total,
        total_pages: Math.ceil(result.total / pagination.limit),
      },
    });
  } catch (error) {
    console.error("Error listing products:", error);
    return sendInternalError(res);
  }
}

export async function getProduct(req: Request, res: Response) {
  const productId = Number(req.params.productId);
  if (!isPositiveInteger(productId)) {
    return sendError(res, 400, "VALIDATION_FAILED", "Product ID must be a positive integer.");
  }

  try {
    const product = await catalogRepo.findProductById(productId);
    if (!product) return sendError(res, 404, "NOT_FOUND", "Product not found.");
    return res.status(200).json({ product });
  } catch (error) {
    console.error("Error fetching product:", error);
    return sendInternalError(res);
  }
}
