import { createHmac, createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function signStagingDeployRequest(timestamp, requestId, body, key, method = "POST", path = "/api/deploy") {
  if (!/^\d{10,12}$/.test(timestamp) || !/^[a-f0-9]{32}$/.test(requestId)
      || typeof body !== "string" || typeof key !== "string" || Buffer.byteLength(key) < 32
      || !((method === "POST" && path === "/api/deploy")
        || (method === "GET" && path === "/")
        || (method === "GET" && ["/api/auth/session", "/api/members"].includes(path)))) {
    throw new Error("Invalid staging deployment signing input.");
  }
  const message = `${method}\n${path}\n${timestamp}\n${requestId}\n${createHash("sha256").update(body).digest("hex")}`;
  return createHmac("sha256", key).update(message).digest("hex");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [timestamp, requestId, method, path, body] = process.argv.slice(2);
  const key = process.env.STAGING_DEPLOY_HMAC_KEY ?? "";
  try {
    process.stdout.write(signStagingDeployRequest(timestamp, requestId, body, key, method, path));
  } catch {
    process.stderr.write("Could not sign staging deployment request.\n");
    process.exitCode = 2;
  }
}
