import { Router } from "express";
import { testProtected, updateProfile } from "../controllers/auth.controller.js";

const router = Router()

router.get('/profile', testProtected)
router.patch('/me', updateProfile)

export default router;