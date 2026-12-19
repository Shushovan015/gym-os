import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { signStagingDeployRequest } from "../../scripts/staging-deploy-signature.mjs";

test("GitHub Actions and PHP produce the same HMAC-SHA256 signature", () => {
  const timestamp = "1797700000";
  const requestId = "0123456789abcdef0123456789abcdef";
  const body = '{"action":"hold"}';
  const key = "K".repeat(64);
  const nodeSignature = signStagingDeployRequest(timestamp, requestId, body, key);
  const php = spawnSync("php", ["-r", `require 'backend/deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php'; echo DeploymentAuthenticator::signature('${timestamp}', '${requestId}', '${body}', '${key}');`], { encoding: "utf8" });
  assert.equal(php.status, 0, php.stderr);
  assert.equal(nodeSignature, php.stdout);
  const cli = spawnSync("node", ["scripts/staging-deploy-signature.mjs", timestamp, requestId, "POST", "/api/deploy", body], {
    encoding: "utf8", env: { ...process.env, STAGING_DEPLOY_HMAC_KEY: key },
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, nodeSignature);
  const probeSignature = signStagingDeployRequest(timestamp, requestId, "", key, "GET", "/api/auth/session");
  const phpProbe = spawnSync("php", ["-r", `require 'backend/deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php'; echo DeploymentAuthenticator::signature('${timestamp}', '${requestId}', '', '${key}', 'GET', '/api/auth/session');`], { encoding: "utf8" });
  assert.equal(phpProbe.status, 0, phpProbe.stderr);
  assert.equal(probeSignature, phpProbe.stdout);
  const homeSignature = signStagingDeployRequest(timestamp, requestId, "", key, "GET", "/");
  const phpHome = spawnSync("php", ["-r", `require 'backend/deploy/shared-hosting/infrastructure/DeploymentAuthenticator.php'; echo DeploymentAuthenticator::signature('${timestamp}', '${requestId}', '', '${key}', 'GET', '/');`], { encoding: "utf8" });
  assert.equal(phpHome.status, 0, phpHome.stderr);
  assert.equal(homeSignature, phpHome.stdout);
  assert.throws(() => signStagingDeployRequest(timestamp, requestId, "", key, "GET", "/api/anything"));
  assert.throws(() => signStagingDeployRequest(timestamp, requestId, body, "short"));
});

const zip = spawnSync("php", ["-r", "exit(class_exists('ZipArchive') ? 0 : 1);"]);

test("staging deployment authentication, locking and recovery boundaries", () => {
  const result = spawnSync("php", ["backend/tests/staging-deployment.php"], {
    encoding: "utf8",
    env: { ...process.env },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  if (zip.status === 0) {
    assert.match(result.stdout, /HMAC, replay, concurrency, failure recovery, unsafe ZIP, production-path/);
  } else {
    assert.match(result.stdout, /Authentication, replay, lock and production-path tests passed/);
  }
});
