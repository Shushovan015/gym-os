import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("staging infrastructure bootstrap stays allowlisted and recoverable", () => {
  const result = spawnSync("php", ["backend/tests/staging-bootstrap.php"], {
    encoding: "utf8",
    env: { ...process.env },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-secret-marker/);
  assert.match(result.stdout, /^(?:Bootstrap install, dry-run, rollback, interruption, traversal, unexpected-file, production-path, and preservation tests passed\.|Bootstrap tests skipped \(PHP Zip extension missing\)\.)$/m);
});
