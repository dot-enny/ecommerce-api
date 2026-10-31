import { Router } from "express";
import { getCart } from "../controllers/cart.controller";

const router = Router()

router.get('/cart', getCart)

export default router;