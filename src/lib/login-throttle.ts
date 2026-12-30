import { scopedKey } from "../scope.js";
import { redis } from "../redis.js";

/**
 * Sign-in throttle: after MAX_FAILURES wrong passwords for one email from one
 * address, sign-in is paused for LOCK_SECONDS. Counters live in Redis and
 * expire by themselves. Redis being unavailable must never block a sign-in, so
 * every call fails open.
 */
export const MAX_FAILURES = 5;
export const LOCK_SECONDS = 15 * 60;

export const throttleKey = (email: string, ip: string | undefined) =>
  scopedKey(`login-fail:${email.trim().toLowerCase()}:${ip ?? "unknown"}`);

/** Seconds left on a lock, or 0 when sign-in is allowed. */
export async function lockedForSeconds(key: string): Promise<number> {
  try {
    const count = Number(await redis.get(key));
    if (count < MAX_FAILURES) return 0;
    const ttl = await redis.ttl(key);
    return ttl > 0 ? ttl : 0;
  } catch (error) {
    console.error("Login throttle unavailable:", error);
    return 0;
  }
}

/** Records a failed attempt and returns how many have now happened. */
export async function recordFailure(key: string): Promise<number> {
  try {
    const count = await redis.incr(key);
    // The window starts at the first failure; reaching the limit restarts it as a full lock.
    if (count === 1 || count >= MAX_FAILURES) await redis.expire(key, LOCK_SECONDS);
    return count;
  } catch (error) {
    console.error("Login throttle unavailable:", error);
    return 0;
  }
}

export async function clearFailures(key: string): Promise<void> {
  try {
    await redis.del(key);
  } catch (error) {
    console.error("Login throttle unavailable:", error);
  }
}
