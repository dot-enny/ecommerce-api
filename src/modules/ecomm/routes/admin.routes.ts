import { raw } from "express";
import { uploadProduct } from "../../../lib/media.js";
import { Router } from "express";
import { requireAdmin, requireAuth } from "../../auth/auth.middleware";
import { overview, reviseCategory, adjustProductStock, createCategory, createProduct, getAdminOrder, listAdminCategories, listAuditLogs, listAdminOrders, listAdminProducts, removeProduct, restoreProduct, updateOrderStatus, updateProductInfo, updateProductStock } from "../controllers/admin.controller";

const router = Router()

router.use(requireAuth, requireAdmin);
router.post("/images", raw({type:["image/jpeg","image/png","image/webp"],limit:"2mb"}), uploadProduct);

router.get('/overview', overview)
router.patch('/categories/:id', reviseCategory)
router.delete('/categories/:id', reviseCategory)
router.get('/categories', listAdminCategories)
router.post('/categories', createCategory)
router.get('/products', listAdminProducts)
router.post('/products', createProduct)
router.patch('/products/:id', updateProductInfo)
router.post('/products/:id/stock', updateProductStock)
router.post('/products/:id/stock-adjustments', adjustProductStock)
router.get('/audit-logs', listAuditLogs)
router.patch('/orders/:id/status', updateOrderStatus)
router.get('/orders', listAdminOrders)
router.get('/orders/:id', getAdminOrder)
router.delete('/products/:id', removeProduct)
router.patch('/products/:id/restore', restoreProduct)

export default router;
