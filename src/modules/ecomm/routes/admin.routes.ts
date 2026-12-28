import { Router } from "express";
import { requireAdmin, requireAuth } from "../../auth/auth.middleware";
import { createCategory, createProduct, removeProduct, restoreProduct, updateOrderStatus, updateProductInfo, updateProductStock } from "../controllers/admin.controller";

const router = Router()

router.use(requireAuth, requireAdmin);

router.post('/categories', createCategory)
router.post('/products', createProduct)
router.patch('/products/:id', updateProductInfo)
router.post('/products/:id/stock', updateProductStock)
router.patch('/orders/:id/status', updateOrderStatus)
router.delete('/products/:id', removeProduct)
router.delete('/products/:id/restore', restoreProduct)

export default router;