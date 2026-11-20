import { type Request, type Response } from "express"
import { addItemToCartService, checkoutService, deleteCartItemService, getCartService, updateCartItemQuantityService } from "../services/cart.service";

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

export const updateCartItemQuantity = async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const { quantity } = req.body
    const { cartItemId } = req.params;

    try {
        const cart = await updateCartItemQuantityService(userId, Number(cartItemId), quantity)
        return res.status(200).json(cart);

    } catch (error) {
        if (error instanceof Error) {
            if (error.message === "INVALID_QUANTITY") return res.status(400).json({ error: "Quantity must be a positive integer." });
            if (error.message === "INVALID_CART_ITEM_ID") {
                return res.status(400).json({
                    error: "Cart ID must be a positive integer.",
                });
            }
            if (error.message === "INSUFFICIENT_STOCK") {
                return res.status(409).json({
                    error: "Requested quantity exceeds available stock.",
                });
            }
        }

        console.error("Update cart item error:", error);
        return res.status(500).json({ error: "Internal server error." });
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
                return res.status(400).json({
                    error: "Cart item ID must be a positive integer.",
                });
            }

            if (error.message === "CART_ITEM_NOT_FOUND") {
                return res.status(404).json({
                    error: "Cart item not found.",
                });
            }
        }

        console.error("Delete cart item error:", error);
        return res.status(500).json({
            error: "Internal server error.",
        });
    }
};

export const checkout = async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const paymentMethodId = req.body.payment_method_id

    try {
        const order = await checkoutService(userId, paymentMethodId)
        return res.status(201).json(order);

    } catch (error) {

        if (!(error instanceof Error)) return res.status(500).json({ error: 'Internal server error.' });

        switch (error.message) {
            case `INSUFFICIENT_STOCK`:
                return res.status(409).json({ error: "Insufficient stock for product" });

            case "CART_EMPTY":
                return res.status(400).json({ error: "Cart empty" });

            default:
                console.error("Checkout error:", error);
                break;
        }
    }
}