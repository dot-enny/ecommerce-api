import { type Request, type Response } from "express"
import { addItemToCartService, deleteCartItemService, getCartService, updateCartItemQuantityService } from "../services/cart.service";
import { InsufficientStockError } from "../repositories/cart.repository";
import { sendError, sendInternalError } from "../../../lib/http-error.js";

function sendInsufficientStock(res: Response, error: unknown) {
    const available = error instanceof InsufficientStockError ? error.available : undefined;
    return sendError(
        res,
        409,
        "EXCEEDS_STOCK",
        "Requested quantity exceeds available stock.",
        available === undefined ? undefined : { available }
    );
}

export const getCart = async (req: Request, res: Response) => {
    // req.user is guaranteed to exist by requireAuth
    const userId = req.user!.userId;
    try {
        const cart = await getCartService(userId);
        return res.status(200).json(cart);

    } catch (error) {
        if (error instanceof Error && error.message === "CART_NOT_FOUND") {
            return sendError(res, 404, "NOT_FOUND", 'Cart not found.');
        }

        console.error("Protected route error:", error);
    }

    return sendInternalError(res);
}

export const addItemToCart = async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const { product_id: productId, quantity } = req.body ?? {}
    try {
        const cart = await addItemToCartService(userId, productId, quantity)
        return res.status(200).json(cart);

    } catch (error) {
        if (error instanceof Error) {
            if (error.message === "PRODUCT_NOT_FOUND") return sendError(res, 404, "PRODUCT_UNAVAILABLE", 'Product not found.');
            if (error.message === "INVALID_QUANTITY") return sendError(res, 400, "INVALID_QUANTITY", "Quantity must be a positive integer.");
            if (error.message === "INVALID_PRODUCT_ID") {
                return sendError(res, 400, "VALIDATION_FAILED", "Product ID must be a positive integer.");
            }
            if (error.message === "INSUFFICIENT_STOCK") return sendInsufficientStock(res, error);
        }

        console.error("Add item to cart error:", error);
        return sendInternalError(res);
    }
}

export const updateCartItemQuantity = async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const { quantity } = req.body ?? {}
    const { cartItemId } = req.params;

    try {
        const cart = await updateCartItemQuantityService(userId, Number(cartItemId), quantity)
        return res.status(200).json(cart);

    } catch (error) {
        if (error instanceof Error) {
            if (error.message === "CART_ITEM_NOT_FOUND") {
                return sendError(res, 404, "NOT_FOUND", "Cart item not found.");
            }
            if (error.message === "INVALID_QUANTITY") return sendError(res, 400, "INVALID_QUANTITY", "Quantity must be a positive integer.");
            if (error.message === "INVALID_CART_ITEM_ID") {
                return sendError(res, 400, "VALIDATION_FAILED", "Cart item ID must be a positive integer.");
            }
            if (error.message === "INSUFFICIENT_STOCK") return sendInsufficientStock(res, error);
        }

        console.error("Update cart item error:", error);
        return sendInternalError(res);
    }
}

export const deleteCartItem = async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const cartItemId = Number(req.params.cartItemId);

    try {
        const cart = await deleteCartItemService(userId, cartItemId);
        return res.status(200).json(cart);
    } catch (error) {
        if (error instanceof Error) {
            if (error.message === "INVALID_CART_ITEM_ID") {
                return sendError(res, 400, "VALIDATION_FAILED", "Cart item ID must be a positive integer.");
            }

            if (error.message === "CART_ITEM_NOT_FOUND") {
                return sendError(res, 404, "NOT_FOUND", "Cart item not found.");
            }
        }

        console.error("Delete cart item error:", error);
        return sendInternalError(res);
    }
};
