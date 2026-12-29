import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { requireAuth } from "./modules/auth/auth.middleware";
import authRoutes from "./modules/auth/routes/auth.routes";
import protectedRoutes from "./modules/auth/routes/protected.routes";
import cartRoutes from "./modules/ecomm/routes/cart.routes";
import orderRoutes from "./modules/ecomm/routes/order.routes";
import adminRoutes from "./modules/ecomm/routes/admin.routes";
import catalogRoutes from "./modules/ecomm/routes/catalog.routes.js";
import { handleStripeWebhook } from "./modules/ecomm/controllers/webhook.controller";

const app = express();

app.post(
  '/api/webhooks/stripe',
  express.raw({ type: 'application/json' }),
  handleStripeWebhook
);

app.use(cors({
  origin(origin, callback) {
    if (!origin || frontendOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
}));
app.use(express.json());
app.use(cookieParser());

const frontendOrigins = (process.env.FRONTEND_ORIGINS ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (process.env.NODE_ENV === "production" && frontendOrigins.length === 0) {
  throw new Error("FRONTEND_ORIGINS must be configured in production.");
}

app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api', catalogRoutes);
app.use('/api', requireAuth, protectedRoutes);
app.use('/api', requireAuth, cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/admin', adminRoutes);

export default app;

