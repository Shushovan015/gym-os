import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist");
const privateName = /(?:PASSWORD|SECRET|PRIVATE_KEY|SERVICE_ROLE_KEY|SIGNING_KEY|ACCESS_TOKEN|API_KEY|DB_DSN|WEBHOOK_URL)$/i;
const privateValues = new Set();
function rememberSecrets(env) {
  for (const [name, value] of Object.entries(env)) {
    if ((name.startsWith("VITE_") || privateName.test(name)) && value?.length >= 8) privateValues.add(value);
  }
}
rememberSecrets(process.env);
for (const file of [".env", ".env.local", ".env.php", ".env.php.local"]) {
  const path = join(root, file);
  if (existsSync(path)) rememberSecrets(parseEnv(readFileSync(path, "utf8")));
}
const privateContent = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsb_secret_[A-Za-z0-9_-]{16,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|sourceMappingURL\s*=/;
const staticFiles = new Set(["index.html", "members-import-template.csv", "vite.svg"]);
const assetName = /^[\w.-]+-[\w-]{8}\.(?:js|css|jpg|jpeg|png|webp|svg|woff2)$/i;
function checkDirectory(dir, assets = false) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (!assets && entry.name === "assets" && entry.isDirectory()) {
      checkDirectory(path, true);
      continue;
    }
    if (!entry.isFile() || !(assets ? assetName.test(entry.name) : staticFiles.has(entry.name))) {
      throw new Error("Unexpected file in the PHP frontend build.");
    }
    const bytes = readFileSync(path);
    if (privateContent.test(bytes.toString("utf8")) || [...privateValues].some((value) => bytes.includes(value))) {
      throw new Error("Possible private credential or source map marker in the PHP frontend build.");
    }
  }
}
if (!existsSync(join(dist, "index.html")) || !existsSync(join(dist, "assets"))) {
  throw new Error("Build the PHP frontend before checking the release.");
}
checkDirectory(dist);
console.log("Verified PHP frontend release assets.");
