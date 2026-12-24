import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("TOTP matches RFC 6238 vectors and verification rules", () => {
  const result = spawnSync("php", ["backend/tests/totp-vectors.php"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /TOTP checks passed/);
});
