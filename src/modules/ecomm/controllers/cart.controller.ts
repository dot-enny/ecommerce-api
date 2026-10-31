import { type Request, type Response } from "express"
import { getCartService } from "../services/cart.service";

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