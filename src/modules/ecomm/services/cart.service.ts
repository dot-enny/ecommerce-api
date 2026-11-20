import { addItemToCart, checkout, deleteCartItem, ensureCartForUser, findCartItemsByUserId, updateCartItemQuantity } from "../repositories/cart.repository";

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

export const addItemToCartService = async (userId: number, productId: number, quantity: number) => {
    if (!Number.isInteger(productId) || productId <= 0) throw new Error("INVALID_PRODUCT_ID");
    if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("INVALID_QUANTITY");

    await addItemToCart(userId, productId, quantity)

    return getCartService(userId)
}

export const updateCartItemQuantityService = async (userId: number, cartItemId: number, quantity: number) => {
    if (!Number.isInteger(cartItemId) || cartItemId <= 0) throw new Error("INVALID_CART_ITEM_ID");
    if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("INVALID_QUANTITY");

    await updateCartItemQuantity(userId, cartItemId, quantity);

    return getCartService(userId);
}

export const deleteCartItemService = async (
  userId: number,
  cartItemId: number
) => {
  if (!Number.isInteger(cartItemId) || cartItemId <= 0) {
    throw new Error("INVALID_CART_ITEM_ID");
  }

  await deleteCartItem(userId, cartItemId);

  return getCartService(userId);
};

export const checkoutService = async (userId: number, paymentMethodId: string) => {
    if (!paymentMethodId) throw new Error("INVALID_PAYMENT_METHOD")
    const order = await checkout(userId, paymentMethodId)

    return order
}