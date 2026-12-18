# A&A Health Club on NepalCloud cPanel

Use this release for a fresh installation with PHP 8.2 or newer and MariaDB. Rehearse on an isolated staging database first. The PHP frontend uses same-origin /api routes. The ZIP already contains the production build and Composer dependencies.

To rebuild from source, run `npm ci`, then `composer install --working-dir=backend --no-dev --prefer-dist --optimize-autoloader` and `npm run package:php`. Open the visible `releases` folder for the ZIP and SHA-256 file. Windows uses tar and other platforms use zip.

## What to collect from NepalCloud

After purchasing the plan, request the server IP or DNS targets, exact cPanel home directory, PHP web and CLI versions, SSH and cron access, MariaDB version, SMTP settings, and permission to place staging outside the primary web root. Replace ACCOUNT, ADMIN_EMAIL and all absolute paths with your account's values. Where cPanel offers different menu names, search for the bold labels below.

## ZIP and account layout

Keep the ZIP and this guide in a private location. Enable **Show Hidden Files** in File Manager and preserve public_html/.htaccess. Upload only the contents of the packaged public_html folder to the selected document root.

```text
ZIP/
  INSTALL.md
  PRODUCTION-SECURITY-CHECKLIST.md
  BACKUP-RESTORE-AND-UPDATES.md
  COMMON-HOSTING-ERRORS.md
  php-security-hardening.md
  backend.md
  public_html/
    .htaccess
    index.html
    members-import-template.csv
    vite.svg
    assets/
    api/index.php
  gym-private/
    config.example.php
    migration.example.php
    backup.sh
    backup.env.example
    backend/
      bin/
      database/migrations/
      public/index.php
      src/
      composer.json
      composer.lock
      vendor/

/home/ACCOUNT/
  public_html/                   primary .com.np document root
  gym-private/                   production copy of packaged gym-private
    config.php                   create from config.example.php
    migration.php                create from migration.example.php
    backup.sh
    backup.env                   create privately for backups
    member-media/
    catalog-media/
    backups/
    logs/
    sessions/
    backend/
  staging/
    public_html/                 staging subdomain document root
    gym-private/                 separate copy, with its own directories and config
```

In **Domains**, use the existing .com.np domain as the primary site, or choose **Create A New Domain** and assign an independent document root with a matching private sibling. When adding the staging hostname, clear **Share document root** and enter its dedicated docroot. If cPanel forces staging under the primary document root, ask NepalCloud for a document root outside it or use a separate account. Keep every private path outside every document root and web alias. In **Directory Privacy**, password-protect the staging document root, or ask NepalCloud for an equivalent restriction. Test staging certificate renewal with that restriction in place. Keep staging data synthetic.

The API base is `/api` on whichever HTTPS hostname served the SPA. The API resolves gym-private/config.php from the installed layout. For an alternate layout, have NepalCloud set GYM_CONFIG_FILE to an absolute private path in web PHP. A Terminal export affects CLI commands only.

## DNS, SSL and traffic cutover

1. Export or record the current authoritative DNS zone, including apex, www, MX, SPF, DKIM, DMARC, CAA and other subdomains. Keep the existing site's records and services in place while staging is tested.
2. At the current DNS provider, add only the staging record using NepalCloud's supplied A/AAAA or CNAME target. Prefer updating individual records at the current DNS provider. If you choose a nameserver change at the registrar, first reproduce and verify the whole zone on the new nameservers in **Zone Editor**. Confirm DNSSEC/DS handling with the DNS providers if enabled.
3. In **SSL/TLS Status**, issue or verify a valid certificate for staging, then enable **Force HTTPS Redirect** in **Domains**. Verify browser trust, routing and redirects. For production before DNS cutover, use a local hosts override or `curl --resolve HOST:443:SERVER_IP https://HOST/` with the certificate already present for HOST. If a valid certificate requires the new DNS records, use the protected staging hostname for HTTPS rehearsal and verify production TLS immediately at cutover.
4. Install and test the production database, settings and private directories. Once approved, change only the web records for the production hostname and intended www alias. Remove stale web AAAA records if the host supplies only IPv4. Verify certificate and redirects, browser routes, session behavior and inbound/outbound email. Keep the previous DNS values for rollback and keep the previous app and its data available.

Preserve the cPanel PHP handler stanza and stage access-control directives when merging the packaged .htaccess. Confirm routing and headers on the active server. [NepalCloud shared hosting](https://nepalcloud.com.np/shared-hosting) · [cPanel Domains](https://docs.cpanel.net/cpanel/domains/domains/)

## PHP and private configuration

Select a supported PHP 8.2+ version for both hosts in **MultiPHP Manager** or the provider's PHP Selector. In **MultiPHP INI Editor**, set these values per site where available. Replace paths for staging.

```ini
display_errors = Off
log_errors = On
error_log = "/home/ACCOUNT/gym-private/logs/php-error.log"
session.save_path = "/home/ACCOUNT/gym-private/sessions"
upload_max_filesize = 5M
post_max_size = 9M
```

Use a memory limit appropriate to the provider and test uploads near 5 MiB. Apache caps the entire request at 8 MiB. PHP needs PDO MySQL, GD with JPEG/PNG/WebP, Fileinfo, OpenSSL and sessions. Backup CLI also needs Zip with AES-256. Verify that web PHP can use putenv and that open_basedir allows the private directories. Ensure errors and session files go to the configured private paths. Use mode 0700 for private directories and 0600 for configuration and logs when PHP and Terminal run as the account owner. Confirm the provider's PHP process identity before assigning permissions.

Create the private directories shown above and copy both config examples. Put actual credentials only in the two private host files.

| Setting | Value |
| --- | --- |
| GYM_DB_DSN | mysql:host=localhost;dbname=ACCOUNT_gym;charset=utf8mb4 using the exact cPanel name and provider's database host |
| GYM_DB_USER / GYM_DB_PASSWORD | Runtime credentials in config.php, migration credentials in migration.php |
| GYM_PRIVATE_MEDIA_DIR / GYM_PRODUCT_MEDIA_DIR / GYM_BACKUP_DIR | Absolute paths to member-media, catalog-media and backups under the private directory for this site |
| GYM_SMTP_HOST / GYM_SMTP_PORT / GYM_SMTP_ENCRYPTION | Provider relay, 587 with tls for STARTTLS or 465 with ssl for implicit TLS, according to provider settings |
| GYM_SMTP_FROM / GYM_SMTP_USER / GYM_SMTP_PASSWORD | Verified sender address and private relay credentials. Leave SMTP unset until configured. |
| GYM_MEMBERS_WEBHOOK_URL / GYM_MEMBERS_WEBHOOK_SECRET | Optional HTTPS endpoint and a dedicated private secret. Leave empty when unused. |

Use the same PHP version in **Terminal**, **Cron Jobs**, and the web handler if possible. EasyApache commonly supplies /usr/local/bin/ea-php82. Use the actual path supplied by NepalCloud when PHP Selector or a jail exposes a different one. Run these checks before installation. [cPanel PHP CLI paths](https://docs.cpanel.net/ea4/php/about-php/)

```bash
PHP_CLI=/usr/local/bin/ea-php82
"$PHP_CLI" -v
"$PHP_CLI" --ini
"$PHP_CLI" -r '
$missing = array_filter(["pdo_mysql","gd","fileinfo","openssl","session","zip"], fn($ext) => !extension_loaded($ext));
if (PHP_SAPI !== "cli" || PHP_VERSION_ID < 80200 || $missing) {
    fwrite(STDERR, "Check PHP version, SAPI and modules: " . implode(", ", $missing) . PHP_EOL);
    exit(1);
}
$gd = gd_info();
if (!$gd["JPEG Support"] || !$gd["PNG Support"] || !$gd["WebP Support"] ||
    !ZipArchive::isEncryptionMethodSupported(ZipArchive::EM_AES_256)) exit(1);
echo "CLI PHP, image codecs and ZIP AES-256 available", PHP_EOL;
'
```

## Empty MariaDB and first administrator

In **Database Wizard** or **Manage My Databases**, provision a new empty database and two local users per environment. Record the full prefixed names cPanel displays. Use independent random passwords.

- Give the migration user privileges scoped to that database. cPanel's **ALL PRIVILEGES** on that database covers install, upgrades and recovery. Keep this identity in private operator configuration and remove its assignment between maintenance windows if practical.
- Give the runtime user only **SELECT**, **INSERT**, **UPDATE** and **DELETE** on that database. These are the cPanel database-wide settings. If NepalCloud supports finer grants, limit account access to SELECT on id, email, password_hash, enabled, role and session_version, allow audit event inserts, and narrow DELETE to the tables used by application workflows. Rehearse all write paths after tightening. Check both users' grants with SHOW GRANTS as each user. Leave Remote Database Access disabled.

The panel creates the database and PHP creates the schema. Run the following in cPanel Terminal or Bash over SSH. Replace the path, CLI executable and administrator email. Run in a shell without command tracing.

```bash
(
  set -e
  set +x
  umask 077
  cd /home/ACCOUNT/gym-private
  PHP_CLI=/usr/local/bin/ea-php82
  export GYM_CONFIG_FILE="$PWD/migration.php"
  "$PHP_CLI" backend/bin/migrate.php install
  "$PHP_CLI" backend/bin/migrate.php verify
  admin_id=$("$PHP_CLI" -r '$s=bin2hex(random_bytes(16)); printf("%s-%s-4%s-8%s-%s",substr($s,0,8),substr($s,8,4),substr($s,13,3),substr($s,17,3),substr($s,20,12));')
  printf 'Administrator ID: %s\n' "$admin_id"
  IFS= read -rsp 'New administrator password (15 to 72 bytes): ' gym_first_password
  printf '\n'
  printf '%s\n' "$gym_first_password" | "$PHP_CLI" backend/bin/account.php create "$admin_id" 'ADMIN_EMAIL' admin
)
```

Keep the UUID and a unique password in private operator records. If schema installation succeeds and account creation fails, repeat only the account command after fixing the reported error. A partial schema installation should be investigated and rehearsed against a new empty database. Open /admin/login over HTTPS. For account recovery use account.php reset UUID with migration.php and a password on stdin. For reviewed upgrades, take a verified backup and use migrate.php apply followed by migrate.php verify.

## Bikram Sambat monthly fees

In Studio Pricing, activate a uniquely named plan with a positive price and cadence /month. Assign it to an active member with an enrollment date and due date. The daily job derives the current period in Asia/Kathmandu and catches up missed eligible periods. The first period charges the full amount. Subsequent due days clamp in shorter BS months. If old ledger evidence blocks auto-enrollment, review it through the member's fee schedule and Billing preview.

Run the command once by hand with staging's runtime configuration, then add it under **Cron Jobs**. Use minute 15, hour 1, and * in the remaining fields. cPanel schedules by the server's clock. Use the staging paths for a separate rehearsal job.

```cron
15 1 * * * umask 077; GYM_CONFIG_FILE=/home/ACCOUNT/gym-private/config.php /usr/local/bin/ea-php82 /home/ACCOUNT/gym-private/backend/bin/membership-fees.php run >> /home/ACCOUNT/gym-private/logs/membership-fees.log 2>&1
```

In the cPanel **Command** field enter only the text after the five schedule fields. Check the private log daily for a successful run or blocked members. Rotate it privately as it grows. Output is redirected, so cPanel's cron email should not be relied on for failure detection. [cPanel Cron Jobs](https://docs.cpanel.net/cpanel/advanced/cron-jobs/)

## Backup and maintenance

Use the packaged backup.sh and its owner-only backup.env for manual or scheduled backups. Follow BACKUP-RESTORE-AND-UPDATES.md for exact commands, an isolated restore and an update rehearsal.

The archive's backend.md includes backup, recovery and reconciliation details. For backup.php and reconcile.php, export GYM_DB_DSN, GYM_DB_USER and GYM_DB_PASSWORD securely in the operator shell. For backup.php also export the three private media/archive paths, GYM_WEB_ROOT set to the actual document root, and a separate strong GYM_BACKUP_PASSWORD. Use an owner-only environment file or hidden prompts and avoid shell tracing. Pause writes for backup creation, run backup.php create and backup.php check ARCHIVE with the selected CLI, then transfer a verified encrypted copy off-server. Restore only into a separately initialized empty database with its own media paths. Retain the matching application release and keep the recovery password separately.

Keep the previous release, encrypted backups and matching recovery password for rollback. If the new release has accepted writes, preserve its database and uploaded files before switching traffic.

For a later phpMyAdmin import, use a reviewed, checksummed data-only SQL file from the same application schema. Use explicit column lists in foreign-key order and exclude accounts, sessions, migration and seed rows, schema statements and writes outside the target database. Import privately into a separately initialized candidate database with foreign-key checks enabled. A failed import can leave partial data. Use a fresh candidate after fixing the input. Reconcile relationships, counts, invoice and payment totals, stock history and media before approving a cutover.

## Staging and production verification

Run the following checks on staging with synthetic data before opening production, then repeat applicable read-only and sign-in checks on production.

- Confirm HTTP redirects to the matching HTTPS host and the browser trusts the certificate. Confirm PHP receives HTTPS=on from the web server and HSTS is sent over HTTPS. Check browser requests stay on the same origin for API calls, with no CORS or Supabase traffic. Public maps, fonts and images can use configured external resources.
- Reload /admin/billing and /studio/pricing to verify SPA routing. Check /api/auth/session returns JSON and Cache-Control no-store. Check an unknown API route returns JSON 404. Request /.env, /.git/config, /gym-private/config.php, /backup.sql and an unexpected PHP path. Expect 403 or 404.
- Verify the __Host-gym cookie has Secure, HttpOnly, SameSite=Lax, Path=/ and no Domain. Check cross-origin and missing-CSRF writes fail, anonymous protected requests fail, and a viewer cannot perform administrator writes.
- Create a synthetic member, upload a valid photo, confirm unauthorized reads fail, and reject a non-image. Record attendance and run the BS job twice to confirm repeat runs do not duplicate fees. Collect a payment and check the invoice and monthly report. Receive stock, issue a product bill and test catalog images. Edit a Studio section and validate its public rendering.
- Send an invoice to a staging mailbox using the configured TLS relay and verify receipt. Confirm private encrypted backups, logs, PHP sessions and media are outside all document roots and that a separate restore works.
- Confirm web PHP and CLI versions and extensions, MariaDB version and max_allowed_packet, runtime grants, web and CLI storage permissions, log locations and cron runs. For historical PDFs, verify an 8 MiB or larger max_allowed_packet and adequate database and archive quota.

## NepalCloud confirmations before cutover

Confirm the actual Unlimited account provides MariaDB, Terminal or SSH and cron, selectable PHP web and CLI versions with the required modules, and isolated custom document roots. Confirm AutoSSL renewal, AllowOverride/mod_rewrite and mod_headers support, trustworthy HTTPS signaling, SMTP egress, ModSecurity behavior and upload limits, CPU/worker/time limits, filesystem quotas and inode limits. Confirm access to SFTP, off-server backups and the restore path. Rehearse representative uploads, billing jobs and backup/restore within those limits. If an earlier webhook credential was used, rotate it before reuse as described in php-security-hardening.md.
