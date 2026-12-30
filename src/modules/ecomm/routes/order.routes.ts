import { Router } from "express";
import { resumePayment, cancelOrder, checkout, getOrderById, getOrderHistory } from "../controllers/order.controller";
import { requireAuth } from "../../auth/auth.middleware";

const router = Router()

router.use(requireAuth);

router.post('/checkout', checkout)
router.get('/', getOrderHistory)
router.get('/:orderId', getOrderById)
router.post('/:orderId/payment', resumePayment)
router.post('/:orderId/cancel', cancelOrder)

export default router;
