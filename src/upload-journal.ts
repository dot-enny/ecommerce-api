import "dotenv/config";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { cloudReady, imageBytes, uploadImage } from "./lib/media.js";

async function main() {
  const directory = process.argv[2] ?? "../plinth_client/public/images";
  const upload = process.argv.includes("--upload");
  const files = readdirSync(directory)
    .filter((f) => /^j-[a-z-]+\.webp$/.test(f))
    .sort();
  if (files.length !== 19) throw new Error("Expected all 19 Plinth WebP images.");
  if (upload && !cloudReady()) throw new Error("Configure Cloudinary in the API .env first.");
  for (const file of files) {
    const bytes = readFileSync(path.join(directory, file));
    if (!imageBytes(bytes)) throw new Error("Invalid image: " + file);
    const id = "plinth/images/" + path.parse(file).name;
    if (upload) {
      const result = await uploadImage(id, bytes);
      console.log(result.existing ? "Retained" : "Uploaded", id);
    } else console.log("Preview", id);
  }
  if (upload)
    console.log(
      "PLINTH_ASSET_BASE=https://res.cloudinary.com/" + process.env.CLOUDINARY_CLOUD_NAME + "/image/upload/plinth",
    );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
