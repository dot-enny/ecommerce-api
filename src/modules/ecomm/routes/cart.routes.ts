import { Router } from "express";
import { addItemToCart, deleteCartItem, getCart, updateCartItemQuantity } from "../controllers/cart.controller";

const router = Router()

router.get('/cart', getCart)
router.post('/cart/items', addItemToCart)
router.patch('/cart/items/:cartItemId', updateCartItemQuantity)
router.delete('/cart/items/:cartItemId', deleteCartItem)

export default router;