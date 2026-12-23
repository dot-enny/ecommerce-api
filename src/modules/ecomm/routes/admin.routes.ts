import { Router } from "express";
import { requireAdmin, requireAuth } from "../../auth/auth.middleware";
import { createCategory, createProduct } from "../controllers/admin.controller";

const router = Router()

router.use(requireAuth, requireAdmin);

router.post('/categories', createCategory)
router.post('/products', createProduct)

export default router;