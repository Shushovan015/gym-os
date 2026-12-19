# Automated staging activation

This document describes the staging-only HMAC deployment path in `cpanel-update.yml`. It does not configure or deploy to the hosting account. The separate legacy `cpanel-update.php` utility is not used by this workflow; it invokes disabled process functions and must not be used on this hosting setup.

## Fixed target and request boundary

The endpoint accepts only signed `POST /api/deploy` requests and fixed actions: `prepare`, `hold`, `backup`, `migrate`, `activate`, `health`, and `open`. The staging document root, private directory, and MariaDB database name are constants in `backend/src/StagingDeployment.php`. Requests cannot supply shell commands, SQL, database names, or destination paths. Production paths fail the target check. HMAC-SHA256 covers the HTTP method, exact path, timestamp, unique request ID, and body digest. The endpoint accepts a narrow timestamp window, consumes request IDs once, and rejects duplicate IDs.

All API requests take a shared private-file application lock before dispatch, including fee-generating GET requests. The CLI fee worker takes that same lock for its whole operation. `hold` first writes a pending-maintenance marker, causing new API/worker work to stop, then waits for existing shared-lock holders before switching the web rewrite gate to maintenance. This requires the PHP account and CLI account to use the same local filesystem and lock semantics.

The deployment uses PHP filesystem, ZipArchive, PDO, and OpenSSL operations in-process. It does not invoke `exec`, `proc_open`, or shell commands. It validates the package digest and a strict ZIP file allowlist, enters maintenance, creates and verifies the encrypted backup, then changes application files or schema. The original `.htaccess` is saved privately before its maintenance gate is installed; that gate is the only live application-adjacent file changed before the backup. It applies only the repository migration files against the fixed staging database and swaps owned code paths on the same filesystem. Its state file records the full Git revision and only permits the declared phase order. Retries are bound to that same revision and safely handle lost responses at phase boundaries. Failures/interruption keep API writes blocked until authenticated recovery. A schema migration may partially commit; this workflow does not claim or attempt automatic database rollback. Human recovery is required after an interrupted or failed migration.

## One-time staging installation still required

Before enabling an Actions run, an operator must manually install the reviewed release files with the hosting File Manager or another trusted administrative channel. This task did not upload or install anything. Install the package contents at the confirmed staging locations:

- `/home/aakashsh/domains/staging.aakashshakya.com.np/public_html`
- `/home/aakashsh/domains/staging.aakashshakya.com.np/gym-private`

At minimum, the initial installation must include the updated API entry points, `backend/src/DeploymentGate.php`, `backend/src/MigrationRunner.php`, `backend/src/StagingDeployment.php`, the updated fee and migration CLI scripts, and the shared-hosting API wrapper. The update package does not include `.htaccess`. Preserve the existing staging `.htaccess` and verify that it exists and contains the host's required rules before activation; do not replace it with a package file. Preserve the existing private configuration, database credentials, backups, logs, sessions, and media.

The API wrapper derives `GYM_PRIVATE_DIR` and `GYM_WEB_ROOT` from the private config and current document root. Set the private config's `GYM_DEPLOY_HMAC_KEY` and `GYM_BACKUP_PASSWORD`. Generate the deployment key as at least 32 random bytes and use the same value only in the staging PHP config and the `cpanel-staging` GitHub environment secret `STAGING_DEPLOY_HMAC_KEY`. The backup password must match the existing encrypted backup setup and be at least 24 bytes. Set `GYM_BACKUP_DIR` to `/home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/backups`.

Both `config.php` and `migration.php` must use this exact DSN:

```php
'GYM_DB_DSN' => 'mysql:host=localhost;dbname=aakashsh_gym_staging;charset=utf8mb4',
```

The endpoint rejects any changed host, database name, socket, port, or extra DSN option, then verifies `SELECT DATABASE()` on the opened connection. Use a restricted runtime database user and a different migration user, both granted access only to `aakashsh_gym_staging`; do not use `root`. Create private `inbox`, `updates`, and `backups` directories outside the document root. Ensure the web PHP user and CLI fee worker can use the same `updates/application.lock` file and that `flock()` coordinates between those users.

The workflow uses the existing FTPS staging transfer settings and strict TLS certificate verification, then sends only signed deployment requests to the fixed staging HTTPS endpoint. Its activation job checks out the same commit as the artifact with no secrets available to checkout or dependency-install steps; the HMAC secret is scoped to the signing/activation step. It never activates production. Keep `STAGING_DEPLOY_HMAC_KEY` out of logs, artifacts, and source control. Restrict the `cpanel-staging` environment to `migration/php-mariadb` and protect that branch with required reviews. Do not configure required environment reviewers if every eligible push must deploy without a manual approval; adding that gate makes activation semi-automatic. A push to `migration/php-mariadb` runs tests, builds/checksums the update, uploads by FTPS, then activates staging automatically. To recover a failed action, choose its phase in `resume_from`; the package filename may change on rebuild, but the server reuses only a verified prepared payload recorded for that exact Git revision. If the branch has advanced, supply the failed run's full SHA in `resume_revision`. The server allows this only for an existing state with that revision; a newly prepared package must match its checked-out SHA. It does not permit skipping phases or applying another revision over an incomplete one.

The exact GitHub environment settings are secrets `STAGING_FTP_PASSWORD` and `STAGING_DEPLOY_HMAC_KEY`, plus variables `STAGING_FTP_HOST`, `STAGING_FTP_PORT` (`21`), `STAGING_FTP_USER`, and `STAGING_FTP_INBOX`. The FTPS user and inbox must be restricted to staging's private inbox. The deployment endpoint itself is hard-coded to the staging HTTPS domain and fixed staging paths/database; no production endpoint, path, or database is accepted.

## Host requirements and remaining operational limits

The host must provide PHP ZipArchive, PDO MySQL, OpenSSL, writable private directories, Apache-compatible `.htaccess`, and reliable `flock()` on the shared filesystem. Preserve and verify the existing staging `.htaccess`; the update package does not contain this file, and activation requires the existing rules so it can save and restore them around maintenance. No fee cron is required for deployment, and no existing fee cron was found on this hosting account. If a fee cron is added later, verify lock interoperability between web PHP and CLI, configure it to invoke `backend/bin/membership-fees.php` with `GYM_CONFIG_FILE` pointing to the staging `config.php`, and confirm it handles status 75 during maintenance. No provider access or cron modification was performed.

The implementation has no database rollback. The encrypted backup is a recovery artifact and must be restored by an operator only after reviewing the state and a recovery plan. Do not clear maintenance or incomplete markers to force a site open. Preserve the state file, workspace, prior code, backup, and logs until recovery is complete.

## Tests

Run the normal project tests, security boundary tests, PHP fixture, and signing tests:

```bash
npm ci
npm test
node --test backend/tests/security-boundary.test.mjs backend/tests/staging-deployment.test.mjs
php backend/tests/staging-deployment.php
```

The PHP deployment fixture uses isolated temporary paths only when `GYM_DEPLOYMENT_TEST=1` is set by the test. It covers HMAC authentication, replay, shared/exclusive lock behavior, failure/retry state handling, malformed/unsafe archives, and production path rejection.
