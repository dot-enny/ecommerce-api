// Inspect Git's index, not the working copy. Never print environment values.
const { execFileSync } = require("node:child_process");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

function check(template) {
  for (const line of template.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const assignment = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!assignment) return false;
    const [, name, value] = assignment;
    if (!value) continue;
    if (/^CLOUDINARY_|^RESEND_API_KEY$/.test(name)) return false;
    if (/(_KEY|_TOKEN|_SECRET|_PASSWORD)$/.test(name)) {
      if (name === "POSTGRES_PASSWORD" && value === "ecomm_secret_password") continue;
      if (!/^(?:sk_test_|whsec_)?replace_(?:me|with_a_long_random_secret)$/.test(value)) return false;
    }
    if (/_URL$/.test(name)) {
      try {
        const url = new URL(value);
        if (!["localhost", "127.0.0.1"].includes(url.hostname)) return false;
        if (url.password && !["ecomm_secret_password", "ecomm_test_password"].includes(url.password)) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}

if (require.main === module) {
  const files = git("ls-files", "-z").split("\0");
  const privateFile = files.some((file) => /(^|\/)\.env(?:\.|$)/.test(file) && file !== ".env.example");
  if (privateFile || !check(git("show", ":.env.example"))) {
    console.error("Keep credentials in ignored .env files. Restore the blank fields in .env.example and stage it again.");
    process.exitCode = 1;
  }
}

module.exports = check;
