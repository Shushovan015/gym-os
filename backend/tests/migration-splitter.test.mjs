import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("migration SQL splitter handles comments, quotes and DELIMITER", () => {
  const result = spawnSync("php", ["backend/tests/migration-splitter.php"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Migration splitter checks passed/);
});
