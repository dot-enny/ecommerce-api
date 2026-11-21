import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { requireAuth } from "./modules/auth/auth.middleware";
import authRoutes from "./modules/auth/routes/auth.routes";
import protectedRoutes from "./modules/auth/routes/protected.routes";
import cartRoutes from "./modules/ecomm/routes/cart.routes";
import checkoutRoutes from "./modules/ecomm/routes/checkout.routes";

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api', requireAuth, protectedRoutes);
app.use('/api', requireAuth, cartRoutes);
app.use('/api', requireAuth, checkoutRoutes);

export default app;

