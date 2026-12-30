import { demoRoutes, selectStore } from "./demo.js";
import { currentDemo } from "./scope.js";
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
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control","private, no-store");
  next();
});
app.use(cookieParser(process.env.ACCESS_TOKEN_SECRET));
if (process.env.DEMO_MODE === "true") {
  if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) throw new Error("Demo mode requires Stripe test credentials.");
  app.use("/api", selectStore);
  app.use("/api/demo", demoRoutes);
  app.use("/api/auth", (req, res, next) => {
    if (currentDemo() && ["/register","/login","/password"].includes(req.path)) {
      return res.status(403).json({ code:"DEMO_ONLY", error:"Exit the demo before using a personal account." });
    }
    next();
  });
}

const frontendOrigins = (process.env.FRONTEND_ORIGINS ?? "http://localhost:3001")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (process.env.NODE_ENV === "production" && (!process.env.FRONTEND_ORIGINS || !frontendOrigins.length)) {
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

const handleError: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === "entity.too.large") return res.status(413).json({error:"This file or request is too large."});
  if (error.type === "entity.parse.failed") return res.status(400).json({error:"Invalid request."});
  console.error("Request failed",error.message);
  res.status(500).json({error:"We could not complete this request. Please try again."});
};
app.use(handleError);

export default app;

