import 'dotenv/config';
import app from "./app.js";
import { initDb } from './db.js';
import { redis } from './redis.js';
import { startTokenCleanupScheduler } from './modules/auth/cleanup.js';
import { startOrderExpiryScheduler } from './modules/ecomm/order-expiry.js';

const PORT = Number(process.env.PORT ?? 3000);

async function startServer() {
  try {
    if (process.env.NODE_ENV === "production") {
      for (const key of ["DATABASE_URL","REDIS_URL","STRIPE_WEBHOOK_SECRET","ACCESS_TOKEN_SECRET"]) {
        if (!process.env[key] || process.env[key]?.includes("replace_")) throw new Error("Missing " + key);
      }
      if (process.env.DEMO_MODE === "true" && process.env.DATABASE_URL?.includes("-pooler.")) {
        throw new Error("Use Neon's direct (unpooled) connection for demo isolation.");
      }
      if (process.env.ACCESS_TOKEN_SECRET!.length < 32) throw new Error("Set a strong ACCESS_TOKEN_SECRET");
    }
    await initDb();
    const pong = await redis.ping();
    console.log(`Redis ping response: ${pong}`);

    // Start hourly background purge job
    startTokenCleanupScheduler();
    startOrderExpiryScheduler();

    app.listen(PORT, () => {
      console.log(`Auth server running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Failed to initialize server:', error);
    process.exit(1);
  }
}

startServer();
