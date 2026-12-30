import { recovery } from "../recovery.js";
import { Router } from "express";
import { requireAuth } from "../auth.middleware.js";
import { changePassword, login, logout, refresh, register } from "../controllers/auth.controller.js";

const router = Router()
router.use(recovery)

router.post('/register', register)
router.post('/login', login)
router.post('/refresh', refresh)
router.post('/logout', logout)
// Lives under /api/auth because the refresh cookie is only sent to this path: the server must
// know which session is making the change so it can keep that one and end the others.
router.put('/password', requireAuth, changePassword)

export default router;
