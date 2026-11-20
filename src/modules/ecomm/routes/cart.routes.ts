import { Router } from "express";
import { addItemToCart, checkout, deleteCartItem, getCart, updateCartItemQuantity } from "../controllers/cart.controller";

const router = Router()

router.get('/cart', getCart)
router.post('/cart/items', addItemToCart)
router.patch('/cart/items/:cartItemId', updateCartItemQuantity)
router.delete('/cart/items/:cartItemId', deleteCartItem)
router.post('/checkout', checkout)

export default router;