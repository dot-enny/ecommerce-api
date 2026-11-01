import { Router } from "express";
import { addItemToCart, getCart } from "../controllers/cart.controller";

const router = Router()

router.get('/cart', getCart)
router.post('/cart/items', addItemToCart)

export default router;