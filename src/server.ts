import 'dotenv/config';
import app from "./app.js";
import { initDb } from './db.js';
import { redis } from './redis.js';
import { startTokenCleanupScheduler } from './modules/auth/cleanup.js';
import { startOrderExpiryScheduler } from './modules/ecomm/order-expiry.js';

const PORT = Number(process.env.PORT ?? 3000);

async function startServer() {
  try {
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