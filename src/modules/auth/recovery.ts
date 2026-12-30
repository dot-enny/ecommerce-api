import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import { pool } from "../../db.js";
import { redis } from "../../redis.js";
import { hashPassword } from "./auth.utils.js";
import { passwordProblem } from "./password-policy.js";
import { currentDemo } from "../../scope.js";

export const recovery = Router();
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const unavailable = "The reset link has expired or has already been used.";

async function deliver(email: string, origin: string) {
  if (!(await redis.set("reset-limit:" + digest(email), "1", "EX", 120, "NX"))) return;
  const token = randomBytes(32).toString("hex");
  const result = await pool.query(
    `INSERT INTO password_resets (user_id,token_hash,expires_at)
    SELECT id,$2,now()+interval '15 minutes' FROM users WHERE email=$1 AND role='customer'
    ON CONFLICT (user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at`,
    [email, digest(token)],
  );
  if (!result.rowCount) return;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.RESET_FROM,
      to: [email],
      subject: "Reset your Plinth password",
      text: `Set a new password within 15 minutes at ${origin}/recover#${token}\n\nIf you did not request this link, ignore this message.`,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Delivery failed");
}

recovery.post("/forgot-password", (req, res) => {
  const origin = process.env.FRONTEND_ORIGINS?.split(",")[0]?.trim().replace(/\/$/, "");
  if (!process.env.RESEND_API_KEY || !process.env.RESET_FROM || !origin || currentDemo()) {
    return res.status(503).json({ error: "Email recovery is unavailable here. Demo visitors can use Reset demo." });
  }
  const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase().trim() : "";
  if (email.length <= 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    void deliver(email, origin).catch(() => console.error("Password reset delivery failed."));
  }
  res.status(202).json({ accepted: true });
});

recovery.post("/reset-password", async (req, res) => {
  const { token, password } = req.body ?? {};
  if (currentDemo() || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    return res.status(400).json({ error: unavailable });
  const hash = digest(token);
  const lookup = await pool.query(
    `SELECT email FROM password_resets JOIN users ON users.id=user_id
    WHERE token_hash=$1 AND expires_at>now()`,
    [hash],
  );
  if (!lookup.rowCount) return res.status(400).json({ error: unavailable });
  const problem = passwordProblem(password, lookup.rows[0].email);
  if (problem) return res.status(400).json({ error: problem });
  const passwordHash = await hashPassword(password);
  const result = await pool.query(
    `WITH used AS (
    DELETE FROM password_resets WHERE token_hash=$1 AND expires_at>now() RETURNING user_id
  ), revoked AS (
    DELETE FROM refresh_tokens WHERE user_id IN (SELECT user_id FROM used)
  ) UPDATE users SET password_hash=$2 WHERE id IN (SELECT user_id FROM used)`,
    [hash, passwordHash],
  );
  if (!result.rowCount) return res.status(400).json({ error: unavailable });
  res.sendStatus(204);
});
