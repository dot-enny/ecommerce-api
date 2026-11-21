import { checkout } from "../repositories/checkout.repository"

export const checkoutService = async (userId: number, paymentMethodId: string) => {
    if (!paymentMethodId) throw new Error("INVALID_PAYMENT_METHOD")
    const order = await checkout(userId, paymentMethodId)

    return order
}