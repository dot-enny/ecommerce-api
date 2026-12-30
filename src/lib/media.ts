import { createHash, randomUUID } from "node:crypto";
import { currentDemo } from "../scope.js";
import { publicPool } from "../db.js";
import type { RequestHandler } from "express";

const cloud = process.env.CLOUDINARY_CLOUD_NAME;
const key = process.env.CLOUDINARY_API_KEY;
const secret = process.env.CLOUDINARY_API_SECRET;
export function cloudReady() {
  return !!(cloud && key && secret);
}

async function cloudRequest(action: "upload" | "destroy", publicId: string, file?: Buffer) {
  if (!cloud || !key || !secret) throw new Error("Cloudinary is not configured.");
  const params: Record<string, string> = { public_id: publicId, timestamp: String(Math.floor(Date.now() / 1000)) };
  if (file) {
    // Dynamic folders use asset_folder for permissions independently of the delivery ID.
    params.asset_folder = publicId.split("/").slice(0, 2).join("/");
    params.overwrite = "false";
  } else params.invalidate = "true";
  const message = Object.keys(params)
    .sort()
    .map((k) => k + "=" + params[k])
    .join("&");
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append("api_key", key);
  form.append(
    "signature",
    createHash("sha256")
      .update(message + secret)
      .digest("hex"),
  );
  if (file) form.append("file", new Blob([new Uint8Array(file)]), "product");
  const response = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/${action}`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("Cloudinary " + action + " failed (" + response.status + ")");
  return (await response.json()) as { secure_url?: string; existing?: boolean; result?: string };
}

export async function uploadImage(id: string, file: Buffer) {
  const result = await cloudRequest("upload", id, file);
  if (!result.secure_url?.startsWith("https://res.cloudinary.com/")) throw new Error("Missing delivery URL");
  return result;
}

export async function cleanDemoImages(demo: string) {
  const { rows } = await publicPool.query("SELECT asset FROM public.demo_images WHERE store_id=$1", [demo]);
  for (const { asset } of rows) {
    const { result } = await cloudRequest("destroy", asset);
    if (result !== "ok" && result !== "not found") throw new Error("Image cleanup failed");
    await publicPool.query("DELETE FROM public.demo_images WHERE asset=$1", [asset]);
  }
}

export function imageBytes(bytes: Buffer) {
  return (
    bytes.subarray(0, 3).toString("hex") === "ffd8ff" ||
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ||
    (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP")
  );
}

export const uploadProduct: RequestHandler = async (req, res) => {
  if (!cloudReady()) return res.status(503).json({ error: "Image uploads need Cloudinary configuration." });
  if (!Buffer.isBuffer(req.body) || !imageBytes(req.body))
    return res.status(400).json({ error: "Choose a JPEG, PNG or WebP image." });
  const demo = currentDemo();
  const id = "plinth/" + (demo ? "demos/" + demo : "products") + "/" + randomUUID();
  if (demo) {
    // Reserve a bounded slot before upload, including images in abandoned drafts.
    const reserved = await publicPool.query(
      `INSERT INTO public.demo_images (store_id,asset,slot)
      SELECT $1,$2,slots.slot FROM generate_series(1,5) AS slots(slot)
      WHERE NOT EXISTS (SELECT 1 FROM public.demo_images i WHERE i.store_id=$1 AND i.slot=slots.slot)
      LIMIT 1 ON CONFLICT DO NOTHING`,
      [demo, id],
    );
    if (!reserved.rowCount)
      return res.status(429).json({ error: "This demo allows five image uploads. Reset to start over." });
  }
  try {
    const result = await uploadImage(id, req.body);
    return res.status(201).json({ image_url: result.secure_url });
  } catch {
    return res.status(502).json({ error: "Could not upload this image. Please try again." });
  }
};
