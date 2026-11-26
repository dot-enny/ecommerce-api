import { Router } from "express";
import { cancelOrder, checkout, getOrderById } from "../controllers/order.controller";
import { requireAuth } from "../../auth/auth.middleware";

const router = Router()

router.use(requireAuth);

router.post('/checkout', checkout)
router.get('/:orderId', getOrderById)
router.post('/:orderId/cancel', cancelOrder)

export default router;