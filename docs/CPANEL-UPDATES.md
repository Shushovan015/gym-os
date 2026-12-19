# Update A&A Health Club on cPanel

For the HMAC-authenticated staging-only Actions activation path and its one-time manual installation requirements, see [Automated staging activation](STAGING-AUTOMATED-DEPLOYMENT.md). That staging design supersedes the older optional-workflow guidance at the end of this document. Do not use the legacy `cpanel-update.php` process-based updater on hosts where process execution is disabled.

Start with the existing fresh installation on the cpanel-release-2026-12-10 tag. Use this guide for later updates. The update ZIP replaces compiled frontend and PHP code and can append approved MariaDB migrations. It leaves the installed configuration, sessions, photos, catalog media, logs, encrypted backups and document-root settings in place. The account runs PHP CLI and Bash. Node.js and Composer run on your computer or CI.

If you are starting from the original installer or have no local source checkout, use the [standalone updater handoff](CPANEL-UPDATE-COMPATIBILITY.md) for the verified download, checksum and one-time installation commands.

## One-time setup

1. Keep the Git repository **private**. Keep the fresh-install ZIP and its checksum for recovery. In VS Code, open the repository and switch to your maintenance branch. Keep .env files, private configs and keys out of Git.
2. Keep the protected staging subdomain on its own document root, private directory, synthetic database and SMTP settings. Prefer a separate cPanel account for staging if you intend to give a CI transfer credential access. Configure a separate restricted runtime user and migration user for each environment. Start with the same application release in both environments.
3. In cPanel **Domains**, note your exact document root. This workflow expects the web root and gym-private to be sibling directories on the same filesystem, with gym-private outside every web root, as in the original runbook. Do this for both sites. Ask NepalCloud to confirm owner-run PHP, PHP CLI, PHP Zip with AES-256, Bash, proc_open, same-filesystem renames, SFTP or **File Manager**, **Terminal** or SSH, and Apache-compatible per-directory rewrite rules. Confirm that the staging protection and certificate challenge paths work.
4. Via **File Manager** or authenticated SFTP, upload backend/deploy/shared-hosting/cpanel-update.php from your trusted checkout to each gym-private directory. In **Terminal** or SSH, set it to owner-only and create the private upload inbox. Preserve the existing private backup.sh and its owner-only backup.env. Keep archive, log and photo folders under gym-private. This one-time tool upload is independent of the update ZIPs.

```bash
cd /home/ACCOUNT/gym-private
chmod 600 cpanel-update.php
mkdir -p inbox
chmod 700 inbox
PHP_CLI=/usr/local/bin/ea-php82
"$PHP_CLI" -v
"$PHP_CLI" -r 'exit(PHP_VERSION_ID >= 80200 && class_exists("ZipArchive") && function_exists("proc_open") ? 0 : 1);'
```

Replace the home path for staging. The preferred web account and SSH operator must be able to read/write the appropriate files as described by NepalCloud. Restrict operator access using a dedicated SSH key and verify the host fingerprint through the provider before accepting it. Use a staging-scoped SSH key for transfers; cPanel **SSH Access → Manage SSH Keys** is account-wide on many plans. Ask the provider for a separate, restricted SFTP identity or a staging-only cPanel account before enabling CI uploads. A cPanel account-wide key on a shared staging/production account is unsuitable for CI. Use File Manager uploads if scoped SFTP is unavailable.

## Build in VS Code

In **Terminal → New Terminal** on your own machine after saving and reviewing changes, use:

```bash
npm ci
npm test
node --test backend/tests/security-boundary.test.mjs
composer install --working-dir=backend --no-dev --prefer-dist --optimize-autoloader
npm run package:update
```

Commit the source on your maintenance branch and record the commit alongside the build. Include any new numbered migration after the existing files and preserve the content of existing migrations. Windows and Linux line endings are normalized as in the installer. Review migration locks, expected data changes, and recovery requirements before moving beyond staging. Use the update ZIP and matching .sha256 file in the local releases folder. Keep the exact tested ZIP, because a rebuild can produce different ZIP timestamps. npm run package:php still builds the full installer if needed.

## Manual staging update

1. Upload the ZIP and its SHA-256 file to the staging gym-private/inbox using SFTP or **File Manager**. Keep the ZIP outside the web root. Compare the digest from the trusted local build with the transferred file using sha256sum on the server. Keep that trusted digest for the apply command.
2. In cPanel **Cron Jobs**, save the exact billing and backup job schedule/commands, then pause these jobs. Pause any other operator writes. Run hold with the staging paths below. From outside the host confirm the site returns HTTP 503 before taking a backup. When staging uses Directory Privacy, use an authenticated request, for example curl --user STAGING_LOGIN -I https://STAGING_HOST/. Let in-flight writes and jobs finish before proceeding. If 503 does not appear, stop and check .htaccess, CDNs, and the hosting provider's rewrite support.
3. Create and verify a fresh encrypted backup. Keep the printed archive path. The updater checks that archive using the existing private backup credentials and only accepts a backup created during maintenance. Apply the code and then reopen the site after the CLI confirms a verified schema. Use the same commands for production later with its paths and its own backup. Replace all placeholder uppercase values.

```bash
cd /home/ACCOUNT/staging/gym-private
PHP_CLI=/usr/local/bin/ea-php82
DOCROOT=/home/ACCOUNT/staging/public_html
"$PHP_CLI" cpanel-update.php "$DOCROOT" hold
```

```bash
sha256sum inbox/UPDATE.zip
/bin/bash ./backup.sh create
/bin/bash ./backup.sh check /absolute/private/path/BACKUP.zip
"$PHP_CLI" cpanel-update.php "$DOCROOT" apply inbox/UPDATE.zip APPROVED_SHA256 /absolute/private/path/BACKUP.zip
"$PHP_CLI" cpanel-update.php "$DOCROOT" open
```

For an update with reviewed new migrations, add --migrate to apply after successful staging review. The updater uses migration.php only for the database checks and migrations. It checks the current schema, applies the new migrations under the existing migration lock, verifies the candidate schema and swaps the owned code paths behind the maintenance gate. MariaDB DDL may commit partway through a failure. The updater keeps maintenance enabled if the switch or migration fails. Do not edit cPanel-managed .htaccess rules during the window. Updates to permanent .htaccess rules require a separately reviewed manual merge on staging and production to preserve provider handlers, TLS and staging protection.

4. After open, use HTTPS to check the homepage, an SPA deep link, and /api/auth/session. Expect JSON with user null, no-store and a Secure HttpOnly session cookie from the API. Check protected /api/members is denied while signed out. Sign in, verify Members, Billing, Attendance, Inventory, Reports and Studio, and do representative writes on staging. Check photos and backup listing, review logs, then resume staging jobs and verify their output. Reload tabs with old assets and purge cached HTML if using a CDN. If web PHP serves stale code, ask NepalCloud how to reload the PHP handler or clear OPcache for the domain. Do this before promoting to production.
5. Record the source commit, ZIP filename, SHA-256, staging results, migration list, backup path and approval. Transfer that exact ZIP to production's private inbox. Repeat the maintenance, backup and apply procedure there only after reviewing staging. Smoke-test production before resuming jobs. Production doesn't need the GitHub workflow or deployment credentials.

For the unauthenticated HTTPS checks, replace HOST with the actual domain. For a password-protected staging site, add `--user STAGING_LOGIN` to each curl command and enter the password when prompted.

```bash
curl -fsS -o /dev/null https://HOST/
curl -fsS -o /dev/null https://HOST/admin/billing
curl -fsS -i https://HOST/api/auth/session
curl -sS -o /dev/null -w '%{http_code}\n' https://HOST/api/members
```

The final command should print 401. If the public or API checks fail after reopening, enable maintenance again and keep write jobs paused while diagnosing or rolling back.

## Rollback and recovery

For an update with identical migration files, pause jobs, run hold, verify 503, and run:

```bash
"$PHP_CLI" cpanel-update.php "$DOCROOT" rollback
"$PHP_CLI" cpanel-update.php "$DOCROOT" open
```

The updater restores the prior PHP code, SPA and assets from private storage after checking the schema. It does not undo user writes. Verify HTTPS and smoke-test before resuming jobs. Retain the prior code and backup until the change has been stable.

If a migration was attempted, keep maintenance enabled through investigation. Preserve the current database, files and logs, plus the pre-update archive. For a forward repair, have an operator review the exact schema and use the matching code and a verified migration plan. For a restore, follow BACKUP-RESTORE-AND-UPDATES.md. Use a new isolated database and empty media folders with the matching previous release. Test and reconcile it before deliberately repointing the site. Keep the live database and its files available for investigation. The updater leaves a private incomplete record to prevent an accidental open. After a manual recovery, verify the restored code and database, then have the operator move the acknowledged gym-private/updates/incomplete marker to a private incident folder before running open. Never clear it merely to bypass a failed verification.

The updates folder holds previous code and verified incoming payloads. Periodically review it and remove obsolete, completed workspaces after storing the matching ZIP and backups off-host. Keep the workspace recorded in updates/last.json while its rollback is needed. Leave maintenance markers and any in-progress workspace alone.

## Optional GitHub Actions

1. Before pushing, review tracked files and history for earlier credentials, including the legacy Supabase environment. If the history has ever contained secrets, start with a clean PHP source snapshot in a new private repository and copy in this workflow and the updater. Keep the legacy repository private and offline. Commit the workflow to the private repository's default branch. Under **Actions → Prepare cPanel update → Run workflow**, select the reviewed branch or tag. Leave upload_staging off to build and download the ZIP and checksum only. The build job has no hosting credentials. Download the run's artifact and follow the manual procedure.
2. For optional staging transfer, create **Settings → Environments → cpanel-staging**. Restrict allowed branches/tags and require a reviewer if your plan supports it. Add environment secrets STAGING_SFTP_KEY (dedicated key) and STAGING_KNOWN_HOSTS (the verified server key line from your provider, including [HOST]:PORT for a non-default port). Add environment variables STAGING_SFTP_HOST, STAGING_SFTP_PORT, STAGING_SFTP_USER and STAGING_SFTP_INBOX (the absolute SFTP-visible private path ending in /inbox). Keep the key and verified host fingerprint out of Git. The uploader strictly verifies the host key and uploads into the staging inbox only.
3. Approve an upload on a reviewed run, then use staging **Terminal** to follow the same maintenance, backup, apply and checks above. The workflow never activates staging or production. An operator promotes the verified digest to production. If runner IP restrictions, SSH keys, SFTP, or environment controls are unavailable, leave upload_staging off and use File Manager or your trusted manual SFTP session.
