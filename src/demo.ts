import { cleanDemoImages } from "./lib/media.js";
import { randomBytes } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { closeStore, publicPool, pool, schema } from "./db.js";
import { currentDemo, schemaName, withDemo } from "./scope.js";
import { issueSession } from "./modules/auth/services/auth.service.js";
import { redis } from "./redis.js";

const lifetime = 2 * 60 * 60 * 1000;
const cookie = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict" as const };
const tables = ["categories", "products", "users", "carts", "cart_items", "orders", "order_items", "admin_audit_logs"];

export async function isActiveDemo(id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) return false;
  const result = await publicPool.query("SELECT 1 FROM public.demo_stores WHERE id=$1 AND expires_at > now()", [id]);
  return !!result.rowCount;
}

export const selectStore: RequestHandler = async (req, res, next) => {
  const id = req.signedCookies?.plinth_demo;
  if (!id) return next();
  res.set("Cache-Control", "private, no-store");
  if (!(await isActiveDemo(id))) {
    res.clearCookie("plinth_demo", { ...cookie, path: "/" });
    res.clearCookie("refreshToken", { ...cookie, path: "/api/auth" });
    if (req.method === "GET" && /^\/(products|categories)(\/|$)/.test(req.path)) return next();
    if (req.path !== "/demo/session")
      return res.status(401).json({ code: "SESSION_EXPIRED", error: "Your demo expired." });
    return next();
  }
  withDemo(id, next);
};

async function provision(previous?: string) {
  const id = randomBytes(16).toString("hex");
  const name = schemaName(id);
  const client = await publicPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE public.demo_stores IN SHARE ROW EXCLUSIVE MODE");
    const count = await client.query(
      "SELECT count(*)::int AS n FROM public.demo_stores WHERE expires_at > now() AND id IS DISTINCT FROM $1",
      [previous ?? null],
    );
    if (count.rows[0].n >= 24) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(`CREATE SCHEMA ${name}; SET LOCAL search_path TO ${name}`);
    await client.query(schema);
    await client.query(
      tables
        .map(
          (table) =>
            `INSERT INTO ${table} SELECT * FROM plinth_fixture.${table};
       SELECT setval('${table}_id_seq', GREATEST(COALESCE(max(id), 0), ${table === "products" ? 500 : 1})) FROM ${table};`,
        )
        .join("\n"),
    );
    // Keep the fixture's relative order history in the console's 30 day window.
    await client.query(`UPDATE orders SET created_at = now() - ((SELECT max(created_at) FROM orders) - created_at);
      UPDATE admin_audit_logs SET created_at = now() - ((SELECT max(created_at) FROM admin_audit_logs) - created_at);`);
    await client.query("INSERT INTO public.demo_stores VALUES ($1,now() + interval '2 hours')", [id]);
    if (previous) await client.query("UPDATE public.demo_stores SET expires_at=now() WHERE id=$1", [previous]);
    await client.query("COMMIT");
    return id;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export const demoRoutes = Router();
demoRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
demoRoutes.get("/status", (_req, res) => res.json({ active: !!currentDemo() }));
demoRoutes.post("/session", async (req, res) => {
  if (!req.is("application/json") || !["customer", "admin"].includes(req.body?.role)) {
    return res.status(400).json({ error: "Choose a demo role." });
  }
  let id = currentDemo();
  if (!id || req.body.reset === true) {
    const key = "demo:starts:" + Math.floor(Date.now() / 60000);
    const starts = await redis.incr(key);
    if (starts === 1) await redis.expire(key, 120);
    if (starts > 10) return res.status(429).json({ error: "Please try again in a minute." });
    id = (await provision(id)) ?? undefined;
    if (!id) return res.status(503).json({ error: "All demo stores are busy. Please try again later." });
    res.cookie("plinth_demo", id, { ...cookie, signed: true, path: "/", maxAge: lifetime });
  }
  const { user, rawToken, accessToken } = await withDemo(id, async () => {
    const email = req.body.role === "admin" ? "adaeze.obi@plinth.example" : "sade.martins@example.com";
    const result = await pool.query("SELECT id,email,name,role FROM users WHERE email=$1", [email]);
    return issueSession(result.rows[0]);
  });
  res.cookie("refreshToken", rawToken, { ...cookie, path: "/api/auth", maxAge: lifetime });
  return res.json({ user, accessToken });
});
demoRoutes.post("/exit", async (req, res) => {
  if (!req.is("application/json")) return res.sendStatus(400);
  if (currentDemo())
    await publicPool.query("UPDATE public.demo_stores SET expires_at=now() WHERE id=$1", [currentDemo()]);
  res.clearCookie("plinth_demo", { ...cookie, path: "/" });
  res.clearCookie("refreshToken", { ...cookie, path: "/api/auth" });
  res.sendStatus(204);
});

export async function sweepStores(run: () => Promise<unknown>) {
  const { rows } = await publicPool.query("SELECT id, expires_at <= now() AS expired FROM public.demo_stores");
  for (const { id, expired } of rows) {
    try {
      if (!expired) {
        await withDemo(id, run);
        continue;
      }
      await cleanDemoImages(id);
      await closeStore(id);
      await publicPool.query(`DROP SCHEMA IF EXISTS ${schemaName(id)} CASCADE`);
      await publicPool.query("DELETE FROM public.demo_stores WHERE id=$1 AND expires_at<=now()", [id]);
    } catch (error) {
      console.error("Demo maintenance failed. Will retry.", error);
    }
  }
}
