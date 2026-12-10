import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";

test("operator commands fail without printing a database exception or configuration details", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gym-cli-error-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = join(directory, "private-fixture.php");
  writeFileSync(config, "<?php throw new RuntimeException('fixture-password-marker');");
  for (const [command, args, stdin] of [
    ["migrate", ["install"], ""],
    ["account", ["create", "f9be51f2-a4a1-4653-8437-85f48a6485aa", "fixture@example.test", "admin"], "fixture-stdin-password\n"],
  ]) {
    const result = spawnSync("php", [`backend/bin/${command}.php`, ...args], {
      input: stdin,
      encoding: "utf8",
      env: { ...process.env, GYM_CONFIG_FILE: config },
    });
    assert.equal(result.status, 1, command);
    assert.equal(/Stack trace|fixture-password-marker|fixture-stdin-password/.test(result.stdout + result.stderr), false, command);
  }
});

test("the PHP trust boundary rejects anonymous writes before opening a database connection", async (t) => {
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const sessions = mkdtempSync(join(tmpdir(), "gym-api-security-"));
  const server = spawn("php", ["-d", `session.save_path=${sessions}`, "-S", `127.0.0.1:${port}`,
    "-t", "backend/public", "backend/tests/router.php"], {
    env: { ...process.env, GYM_AUTH_TEST: "1", GYM_DB_DSN: "", GYM_DB_USER: "", GYM_DB_PASSWORD: "" },
    stdio: "ignore",
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      await new Promise((resolve) => {
        server.once("exit", resolve);
        server.kill();
      });
    }
    rmSync(sessions, { recursive: true, force: true });
  });

  const request = (path, options) => fetch(`http://127.0.0.1:${port}/api/${path}`, options);
  let session;
  for (let attempt = 0; ; attempt++) {
    try {
      session = await request("auth/session");
      break;
    } catch (error) {
      if (attempt === 30) throw error;
      await setTimeout(100);
    }
  }
  assert.equal(session.status, 200);
  const rawCookie = session.headers.get("set-cookie");
  assert.match(rawCookie, /^__Host-gym=.+; path=\/; secure; HttpOnly; SameSite=Lax$/i);
  const cookie = rawCookie.split(";")[0];
  const { csrfToken, user } = await session.json();
  assert.equal(user, null);

  const headers = { Cookie: cookie, "Content-Type": "application/json", "X-CSRF-Token": csrfToken };
  for (const [path, body] of [
    ["members/save", { full_name: "Fixture" }],
    ["members/save", { id: 1, full_name: "Fixture edit" }],
    ["members/change", { action: "delete", ids: [1] }],
    ["admin/legacy-import", { members: [], memberships: [], bills: [] }],
    ["membership/payments", { memberId: 1, amountMinor: 1, isPaid: true }],
    ["membership/cancel-invoice", { invoiceId: 1, reason: "Fixture" }],
  ]) {
    const response = await request(path, { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
  assert.equal((await request("members/details?id[]=1")).status, 422);
  const protectedRead = await request("members/details?id=1");
  assert.equal(protectedRead.status, 401);
  assert.equal(protectedRead.headers.get("set-cookie"), null);
  assert.equal((await request("members/save", {
    method: "POST", headers: { Cookie: cookie, Origin: "https://example.test" }, body: "{}",
  })).status, 403);
  assert.equal((await request("auth/login", {
    method: "POST", headers, body: JSON.stringify({ password: "x".repeat(5000) }),
  })).status, 413);
});
