import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { requireAuth } from "./modules/auth/auth.middleware";
import authRoutes from "./modules/auth/routes/auth.routes";
import protectedRoutes from "./modules/auth/routes/protected.routes";
import cartRoutes from "./modules/ecomm/routes/cart.routes";
import orderRoutes from "./modules/ecomm/routes/order.routes";
import adminRoutes from "./modules/ecomm/routes/admin.routes";
import { handleStripeWebhook } from "./modules/ecomm/controllers/webhook.controller";

const app = express();

app.post(
  '/api/webhooks/stripe',
  express.raw({ type: 'application/json' }),
  handleStripeWebhook
);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api', requireAuth, protectedRoutes);
app.use('/api', requireAuth, cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/admin', adminRoutes);

export default app;

