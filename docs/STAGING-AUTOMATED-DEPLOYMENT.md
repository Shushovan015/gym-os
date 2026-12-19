# Automated staging activation

This document describes the recurring staging update workflow in `cpanel-update.yml`. The separate [one-time infrastructure bootstrap](STAGING-BOOTSTRAP.md) installs only the authenticated deployment handler, request router, lock gate, API wrapper, and fee-worker lock shim; it does not install or activate an application release. The legacy `cpanel-update.php` utility is not used by this workflow; it invokes disabled process functions and must not be used on this hosting setup.

## Fixed target and request boundary

The private deployment endpoint accepts only HMAC-authenticated `POST /api/deploy` requests and fixed actions: `prepare`, `hold`, `backup`, `migrate`, `activate`, `health`, and `open`. Deployment authentication, handling, request routing, and locking live under `gym-private/deployment/`, separately from the swappable application backend. The staging document root, private directory, and MariaDB database name are constants in `backend/deploy/shared-hosting/infrastructure/StagingDeployment.php`. Requests cannot supply shell commands, SQL, database names, or destination paths. Production paths fail the target check. HMAC-SHA256 covers the HTTP method, exact path, timestamp, unique request ID, and body digest. The endpoint accepts a narrow timestamp window, consumes request IDs once, and rejects duplicate IDs. There is no unauthenticated deployment action.

All API requests take a shared private-file application lock before dispatch, including fee-generating GET requests. The CLI fee worker takes that same lock for its whole operation. `hold` first writes a pending-maintenance marker, causing new API/worker work to stop, then waits for existing shared-lock holders before switching the web rewrite gate to maintenance. This requires the PHP account and CLI account to use the same local filesystem and lock semantics.

The deployment uses PHP filesystem, ZipArchive, PDO, and OpenSSL operations in-process. It does not invoke `exec`, `proc_open`, or shell commands. It validates the package digest and a strict ZIP file allowlist, enters maintenance, creates and verifies the encrypted backup, then changes application files or schema. The original `.htaccess` is saved privately before its maintenance gate is installed; that gate is the only live application-adjacent file changed before the backup. It applies only the repository migration files against the fixed staging database and swaps owned code paths on the same filesystem. Its state file records the full Git revision and only permits the declared phase order. Retries are bound to that same revision and safely handle lost responses at phase boundaries. Failures/interruption keep API writes blocked until authenticated recovery. A schema migration may partially commit; this workflow does not claim or attempt automatic database rollback. Human recovery is required after an interrupted or failed migration.

## One-time staging bootstrap

Follow [STAGING-BOOTSTRAP.md](STAGING-BOOTSTRAP.md) once before enabling automatic pushes. It verifies the package checksum and canonical staging paths, backs up the infrastructure files it will replace, and installs only its allowlist. It does not replace the application backend or frontend, run migrations, or modify configuration, data, or `.htaccess`.

The workflow uses the existing FTPS staging transfer settings and strict TLS certificate verification, then sends only signed deployment requests to the fixed staging HTTPS endpoint. Its activation job checks out the same commit as the artifact with no secrets available to checkout or dependency-install steps; the HMAC secret is scoped to the signing/activation step. It never activates production. Keep `STAGING_DEPLOY_HMAC_KEY` out of logs, artifacts, and source control. Restrict the `cpanel-staging` environment to `migration/php-mariadb` and protect that branch with required reviews. Do not configure required environment reviewers if every eligible push must deploy without a manual approval; adding that gate makes activation semi-automatic. A push to `migration/php-mariadb` runs tests, builds/checksums the update, uploads by FTPS, then activates staging automatically. To recover a failed action, choose its phase in `resume_from`; the package filename may change on rebuild, but the server reuses only a verified prepared payload recorded for that exact Git revision. If the branch has advanced, supply the failed run's full SHA in `resume_revision`. The server allows this only for an existing state with that revision; a newly prepared package must match its checked-out SHA. It does not permit skipping phases or applying another revision over an incomplete one.

The exact GitHub environment settings are secrets `STAGING_FTP_PASSWORD` and `STAGING_DEPLOY_HMAC_KEY`, plus variables `STAGING_FTP_HOST`, `STAGING_FTP_PORT` (`21`), `STAGING_FTP_USER`, `STAGING_FTP_INBOX`, and `STAGING_DEPLOY_ENABLED` (`true` to enable push-triggered activation). The FTPS user and inbox must be restricted to staging's private inbox. The deployment endpoint itself is hard-coded to the staging HTTPS domain and fixed staging paths/database; no production endpoint, path, or database is accepted.

## Host requirements and remaining operational limits

The host must provide PHP ZipArchive, PDO MySQL, OpenSSL, writable private directories, Apache-compatible `.htaccess`, and reliable `flock()` on the shared filesystem. Preserve and verify the existing staging `.htaccess`; the update package does not contain this file, and activation requires the existing rules so it can save and restore them around maintenance. No fee cron is required for deployment, and no existing fee cron was found on this hosting account. If a fee cron is added later, configure it to invoke `backend/bin/membership-fees.php` with `GYM_CONFIG_FILE` pointing to the staging `config.php`; the worker uses the same private deployment lock and exits with status 75 during maintenance. The one-time bootstrap itself must be run during a controlled staging maintenance window because older in-flight requests do not yet participate in the new lock.

The implementation has no database rollback. The encrypted backup is a recovery artifact and must be restored by an operator only after reviewing the state and a recovery plan. Do not clear maintenance or incomplete markers to force a site open. Preserve the state file, workspace, prior code, backup, and logs until recovery is complete.

## Tests

Run the normal project tests, security boundary tests, PHP fixture, and signing tests:

```bash
npm ci
npm test
node --test backend/tests/security-boundary.test.mjs backend/tests/staging-deployment.test.mjs
node --test backend/tests/staging-bootstrap.test.mjs
php backend/tests/staging-deployment.php
php backend/tests/staging-bootstrap.php
```

The PHP deployment fixture uses isolated temporary paths only when `GYM_DEPLOYMENT_TEST=1` is set by the test. It covers HMAC authentication, replay, shared/exclusive lock behavior, failure/retry state handling, malformed/unsafe archives, and production path rejection.
