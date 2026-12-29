import { Router } from "express";
import { getCategories, getProduct, getProducts } from "../controllers/catalog.controller.js";

const router = Router();

router.get("/categories", getCategories);
router.get("/products", getProducts);
router.get("/products/:productId", getProduct);

export default router;
