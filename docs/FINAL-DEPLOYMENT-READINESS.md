# Final deployment readiness

## Release checkpoint

- Source tag to retain with the build: cpanel-release-2026-12-10
- ZIP: releases/aa-health-club-bA86nh-cpanel.zip
- SHA-256: 159cf9bb435c8c301441daff643d8275bcc2807800b40c0189ed1bcfa7a856e3
- Hosting target: NepalCloud cPanel Unlimited, same-origin PHP REST API and a fresh MariaDB database.
- Starting repository state: clean migration/php-mariadb at 37cf11b, following security checkpoint d201794.

Keep an independent copy of the ZIP and checksum, and keep a private copy of the Git repository with the source tag. The ZIP is a local build artifact and is excluded from Git. Verify it from the repository root with Get-FileHash -Algorithm SHA256 releases/aa-health-club-bA86nh-cpanel.zip in PowerShell, or sha256sum on Linux. Use the full hash printed by git rev-parse cpanel-release-2026-12-10 to identify the source commit.

## Local verification and replay commands

The build used Node 22.13.0. PHP CLI and PHP integration tests used PHP 8.2.17 with PDO MySQL, GD, Fileinfo, OpenSSL and Zip AES-256. MariaDB was a newly provisioned, loopback-only 10.6.23 fixture. The extracted ZIP ran on an Apache 2.4.52 HTTPS fixture with the available PHP 8.1 Apache module and a local test certificate. NepalCloud web PHP 8.2+, certificate issuance and shared-host controls require the protected staging rehearsal.

```bash
git checkout cpanel-release-2026-12-10
npm ci
composer install --working-dir=backend --no-dev --prefer-dist --optimize-autoloader
npm test
node --test backend/tests/security-boundary.test.mjs backend/tests/staff-recovery.test.mjs scripts/verify-migration-media.test.mjs
npm audit --omit=dev
composer audit --working-dir=backend --locked --no-dev
npm run package:php
```

For the MariaDB suite, create fresh disposable databases named gym_migration_test, gym_backup_fixture and gym_restore_fixture on a loopback-only MariaDB server. Set GYM_DB_DSN, GYM_BACKUP_TEST_SOURCE_DSN and GYM_BACKUP_TEST_TARGET_DSN respectively, using mysql:host=127.0.0.1;port=LOCAL_PORT;dbname=DATABASE;charset=utf8mb4. Supply a fixture-only operator user and password privately using GYM_DB_USER and GYM_DB_PASSWORD. Set GYM_PHP_EXTENSION_DIR if the Windows CLI needs explicit extension loading. Use a disposable environment for each run.

```bash
node --test --test-concurrency=1 backend/tests/auth.integration.mjs backend/tests/billing.integration.mjs backend/tests/backup.integration.mjs
php backend/tests/membership-schedule.integration.php
```

For browser verification extract the exact ZIP privately and follow INSTALL.md to install a fresh database and create an example.test administrator. Serve the extracted public_html over loopback HTTPS using Apache-compatible rewrites. Set GYM_SMOKE_ORIGIN to the loopback HTTPS origin, GYM_SMOKE_BROWSER to the local Chromium executable, and GYM_SMOKE_ADMIN_EMAIL and GYM_SMOKE_ADMIN_PASSWORD to the fixture administrator. Supply the password in the environment privately. Run the default smoke first and the following write smoke once against the same freshly installed synthetic environment.

```bash
node --test backend/tests/shared-hosting.smoke.mjs
GYM_SMOKE_MEMBERSHIP_BS=1 GYM_SMOKE_FRESH_WRITES=1 node --test backend/tests/shared-hosting.smoke.mjs
```

## Results

- Frontend: 225 tests across 34 files. Production typecheck and PHP-mode build passed. The bundle scan found no matching local credential values, private key markers, source maps or legacy SDK. The archive was checked against the public file allowlist and private release structure.
- Backend: six MariaDB integration tests passed for authentication/authorization, membership and attendance, reports and Studio, invoice mail fixture, billing retries and concurrency, stock-linked invoices and reversals, and encrypted backup/restore. The separate BS schedule scenarios passed. Four security and helper tests passed, including credential-safe CLI failure, and 61 PHP source files passed syntax checks. npm and Composer production audits reported zero advisories.
- Fresh install: rejected an initialized schema. The restricted account was denied CREATE on an empty candidate and the migration identity subsequently installed and verified it. The packaged CLI created an administrator from stdin. The restricted account served the API and could run the scheduler.
- Browser: both Chromium runs passed from the extracted ZIP over HTTPS. They covered public and Studio pages, staff sign-in, newly generated Bhadra through Mangsir fees, a partial payment and same-invoice retry, receipt, attendance, opening stock, reports, image rejection and private photo access. Invalid CSRF and requests after logout were denied. Apache denied sensitive paths and returned 404 for missing certificate challenges.
- Scheduler: two repeats with an enrolled synthetic member returned one member, zero new periods and zero blocked schedules.
- Recovery: the packaged Bash wrapper created an AES-encrypted archive with the read-only backup identity. Its integrity check and separate-database restore both reported 47 tables and one uploaded photo. The packaged reconciliation command found no differences between the restored and source snapshots.

## Hosting-dependent launch gates

- Confirm the purchased account provides an appropriate MariaDB version, PHP 8.2+ web and CLI, required PHP modules and codecs, Terminal/SSH, cron, private directories and resource quotas. Verify the PHP handler, Apache or LiteSpeed rules, HTTPS signal, file permissions, WAF behavior and log locations.
- Confirm isolated protected staging, DNS and mail record preservation, valid certificates and automatic renewal, redirect behavior and actual mailbox delivery over TLS.
- Complete the staging security checklist, an encrypted backup and independent restore, and a final traffic-cutover rehearsal. Live account access was not available. No live service or customer records were accessed.
