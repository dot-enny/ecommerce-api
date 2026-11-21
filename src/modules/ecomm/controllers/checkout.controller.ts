import { type Request, type Response } from "express"
import { checkoutService } from "../services/checkout.service";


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