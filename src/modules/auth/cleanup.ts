import { pool } from '../../db.js';

export async function purgeExpiredTokens(): Promise<number> {
  // Delete tokens where expiration date has passed
  const query = `
    DELETE FROM refresh_tokens
    WHERE expires_at < CURRENT_TIMESTAMP;
  `;
  await pool.query("DELETE FROM password_resets WHERE expires_at < CURRENT_TIMESTAMP");
  const result = await pool.query(query);
  return result.rowCount ?? 0;
}

export function startTokenCleanupScheduler(intervalMs = 60 * 60 * 1000) {
  // Run every hour (defaults to 3,600,000 ms)
  setInterval(async () => {
    try {
      const deletedCount = await purgeExpiredTokens();
      if (deletedCount > 0) {
        console.log(`[CLEANUP] Purged ${deletedCount} expired refresh token(s).`);
      }
    } catch (err) {
      console.error('[CLEANUP] Failed to purge expired tokens:', err);
    }
  }, intervalMs);
}
