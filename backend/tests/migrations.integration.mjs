import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const phpArgs = process.env.GYM_PHP_EXTENSION_DIR
  ? ["-d", `extension_dir=${process.env.GYM_PHP_EXTENSION_DIR}`, "-d", "extension=pdo_mysql"]
  : [];

function php(script, args = []) {
  const result = spawnSync("php", [...phpArgs, script, ...args], { cwd: root, encoding: "utf8", env: process.env });
  assert.equal(result.status, 0, `${script} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}
const fixture = (...args) => php("backend/tests/migration-fixture.php", args);
const migrate = (mode) => php("backend/bin/migrate.php", [mode]);
function migrateExpectFailure(mode) {
  const result = spawnSync("php", [...phpArgs, "backend/bin/migrate.php", mode], {
    cwd: root, encoding: "utf8", env: process.env,
  });
  assert.notEqual(result.status, 0, "migration must fail loudly");
  return result;
}
const state = () => JSON.parse(fixture("state"));

function expectedTracking() {
  const directory = fileURLToPath(new URL("../database/migrations/", import.meta.url));
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((version) => ({
      version,
      checksum: createHash("sha256")
        .update(readFileSync(`${directory}${version}`, "utf8").replaceAll("\r\n", "\n"))
        .digest("hex"),
    }));
}

function assertFullyMigrated(current) {
  const expected = expectedTracking();
  assert.equal(expected.length, 32);
  assert.deepEqual(
    current.tracking.map(({ version, checksum }) => ({ version, checksum })),
    expected,
  );
  assert.ok(current.tracking.every((row) => row.applied_at), "every migration has applied_at");
  for (const table of ["admin_recovery_codes", "admin_trusted_devices", "invoice_number_sequences"]) {
    assert.ok(current.tables.includes(table), `${table} exists`);
  }
  assert.ok(!current.tables.includes("invoice_number_sequences_new"), "no leftover _new table");
  assert.ok(!current.tables.includes("invoice_number_sequences_old"), "no leftover _old table");
  assert.ok(Object.values(current.columns).every(Boolean), "030/031 columns exist");
  assert.ok(current.indexes.includes("invoices_bill_number_type_number_unique"), "per-sequence unique index exists");
  assert.ok(!current.indexes.includes("invoice_number"), "old global unique index dropped");
  assert.deepEqual(Object.keys(current.sequences).sort(), ["cash", "mobile_banking"]);
}

function assertSeededUpgrade(current) {
  assertFullyMigrated(current);
  assert.deepEqual(current.invoiceTypes, {
    1001: "cash",
    1002: "mobile_banking",
    1003: null,
    1004: null,
    "GYM-9": null,
  });
  // Cash next = max(old sequence 1003, configured start 1000, highest
  // numeric bill 1004 + 1) = 1005; mobile starts at the same value.
  assert.equal(Number(current.sequences.cash), 1005);
  assert.equal(Number(current.sequences.mobile_banking), 1005);
  assert.equal(Number(current.settings.cash_bill_number), 1005);
  assert.equal(Number(current.settings.mobile_banking_bill_number), 1005);
  assert.equal(Number(current.settings.invoice_start_number), 1005);
}

test("migrations apply fresh, upgrade from 029, and recover from partial 030 on MariaDB", () => {
  assert.match(process.env.GYM_DB_DSN ?? "", /^mysql:host=127\.0\.0\.1;port=\d+;dbname=gym_migration_test;charset=utf8mb4$/);

  // Fresh database: install 001-032, then apply again (idempotent).
  fixture("reset");
  migrate("install");
  const fresh = state();
  assertFullyMigrated(fresh);
  migrate("apply");
  migrate("verify");
  assert.deepEqual(state().tracking, fresh.tracking, "second apply changes no tracking records");

  // Upgrade path: staging/production shape at 029 with real-shaped data.
  fixture("reset");
  fixture("apply-upto", "29");
  fixture("seed-029");
  migrate("apply");
  assertSeededUpgrade(state());
  migrate("apply");
  assertSeededUpgrade(state());

  // Partial 030: crash after K statements (migration unrecorded), then
  // retry the full apply. Cut points cover the constraint, the dropped
  // index, the replacement table build, the completed swap and the
  // settings sync.
  for (const cut of [1, 6, 8, 19, 31, 35, 36]) {
    fixture("reset");
    fixture("apply-upto", "29");
    fixture("seed-029");
    fixture("partial030", String(cut));
    migrate("apply");
    assertSeededUpgrade(state());
  }

  // Worst case from the old 030 file: replacement built, old table
  // dropped, crash before rename. Retry must recover the sequence table.
  fixture("reset");
  fixture("apply-upto", "29");
  fixture("seed-029");
  fixture("partial030", "31");
  fixture("drop-sequences");
  migrate("apply");
  assertSeededUpgrade(state());

  // Incomplete replacement table: only a stale cash row survived an
  // interrupted older run. Retry must heal both rows to the seeded
  // floors instead of recording success with a missing mobile sequence.
  fixture("reset");
  fixture("apply-upto", "29");
  fixture("seed-029");
  fixture("incomplete-new");
  migrate("apply");
  assertSeededUpgrade(state());

  // Completed swap missing the mobile row (crash after swap, before the
  // migration was recorded): retry heals it.
  fixture("reset");
  fixture("apply-upto", "29");
  fixture("seed-029");
  fixture("partial030", "36");
  fixture("incomplete-sequences");
  migrate("apply");
  assertSeededUpgrade(state());

  // A sequence table that cannot be healed must fail loudly and leave
  // migration 030 unrecorded, never silently reported as recovered.
  fixture("reset");
  fixture("apply-upto", "29");
  fixture("seed-029");
  fixture("wrong-shape-sequences");
  migrateExpectFailure("apply");
  assert.ok(
    !state().tracking.some((row) => row.version.startsWith("030_")),
    "030 remains unrecorded after loud failure",
  );
});
