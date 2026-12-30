import { sweepStores } from "../../demo.js";
import { expirePendingOrders } from "./services/order.service.js";

export function startOrderExpiryScheduler(intervalMs = 60_000) {
  let running = false;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      const count = await expirePendingOrders();
      if (process.env.DEMO_MODE === "true") await sweepStores(expirePendingOrders);
      if (count > 0) console.log(`[ORDER EXPIRY] Cancelled ${count} expired pending order(s).`);
    } catch (error) {
      console.error("[ORDER EXPIRY] Sweep failed; it will retry.", error);
    } finally {
      running = false;
    }
  };

  void run();
  return setInterval(run, intervalMs);
}
