import { type Request, type Response } from "express"
import { addItemToCartService, getCartService } from "../services/cart.service";

export const getCart = async (req: Request, res: Response) => {
    // req.user is guaranteed to exist by requireAuth
    const userId = req.user!.userId;
    try {
        const cart = await getCartService(userId);
        return res.status(200).json(cart);

    } catch (error) {
        if (error instanceof Error && error.message === "CART_NOT_FOUND") {
            return res.status(404).json({ error: 'Cart not found.' });
        }

        console.error("Protected route error:", error);
    }

    return res.status(500).json({ error: 'Internal server error.' });
}

export const addItemToCart = async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const { product_id: productId, quantity } = req.body
    try {
        const cart = await addItemToCartService(userId, productId, quantity)
        return res.status(200).json(cart);

    } catch (error) {
        if (error instanceof Error) {
            if (error.message === "PRODUCT_NOT_FOUND") return res.status(404).json({ error: 'Product not found.' });
            if (error.message === "INVALID_QUANTITY") return res.status(400).json({ error: "Quantity must be a positive integer." });
            if (error.message === "INVALID_PRODUCT_ID") {
                return res.status(400).json({
                    error: "Product ID must be a positive integer.",
                });
            }
            if (error.message === "INSUFFICIENT_STOCK") {
                return res.status(409).json({
                    error: "Requested quantity exceeds available stock.",
                });
            }
        }

        console.error("Add item to cart error:", error);
        return res.status(500).json({ error: "Internal server error." });
    }
}