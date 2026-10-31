import { ensureCartForUser, findCartItemsByUserId } from "../repositories/cart.repository";

export const getCartService = async (userId: number) => {
    await ensureCartForUser(userId);
    
    const rows = await findCartItemsByUserId(userId);

    if (rows.length === 0) throw new Error("CART_NOT_FOUND");

    const items = rows
        .filter((row) => row.cart_item_id !== null)
        .map((row) => ({
            cart_item_id: row.cart_item_id,
            product_id: row.product_id,
            name: row.name,
            unit_price_cents: row.unit_price_cents,
            quantity: row.quantity,
            subtotal_cents: row.subtotal_cents,
    }));

    return {
        cart_id: rows[0].cart_id,
        items,
        total_cents: items.reduce(
            (total, item) => total + item.subtotal_cents,
            0
        ),
    };
};