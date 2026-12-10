# Install once, then apply cPanel updates

The original installer remains the starting point for an empty database and the recovery copy of the previous release. It includes the schema, first-admin CLI, encrypted backup script and installation guide. It predates the updater, so install the separately verified bootstrap once per environment.

| File in `releases` | Purpose |
| --- | --- |
| `aa-health-club-bA86nh-cpanel.zip` | Original fresh installation and previous release |
| `cpanel-update-8597432.php` | One-time updater bootstrap from commit `8597432` |
| `aa-health-club-update-IgZR8t-cpanel.zip` | First code-only update |

Keep the matching `.sha256` file for each artifact. Keep these files and the update guide somewhere separate from the hosting account. Compare checksums with your trusted local copies before activation. Never put these artifacts in a public document root.

## Exact order

1. **Install staging.** Create the protected staging domain and an empty disposable staging database. Extract the original ZIP privately and follow its `INSTALL.md` for the public and private layout, PHP CLI, runtime and migration users, schema installation, first administrator, and TLS. Configure its existing encrypted backup script using `backup.env.example` and an owner-only `backup.env`. Create synthetic test data before applying the update.
2. **Install the updater once.** Upload `cpanel-update-8597432.php` and its checksum to the installed staging `gym-private` directory using cPanel File Manager or SFTP. In cPanel Terminal or SSH, run the following. Substitute the actual account path. If an updater already exists, keep it and check its version or checksum before replacing it.

```bash
cd /home/ACCOUNT/staging/gym-private
sha256sum --strict -c cpanel-update-8597432.php.sha256 &&
  test ! -e cpanel-update.php &&
  mv -- cpanel-update-8597432.php cpanel-update.php &&
  chmod 600 cpanel-update.php &&
  mkdir -p inbox &&
  chmod 700 inbox
```

3. **Apply the code-only update.** Upload the update ZIP and its checksum to `gym-private/inbox`. Pause the write jobs in cPanel Cron Jobs and let in-flight writes finish. From the same staging Terminal directory, select the correct PHP CLI and web root, then enable maintenance.

```bash
PHP_CLI=/usr/local/bin/ea-php82
DOCROOT=/home/ACCOUNT/staging/public_html
ZIP=inbox/aa-health-club-update-IgZR8t-cpanel.zip
(cd inbox && sha256sum --strict -c aa-health-club-update-IgZR8t-cpanel.zip.sha256) &&
"$PHP_CLI" cpanel-update.php "$DOCROOT" hold
```

   From outside the server, confirm HTTP 503 with your staging credentials. Create the encrypted backup and substitute its printed absolute path for `BACKUP` below. Use the approved update SHA-256 printed on this page and in the checksum file. This update includes no new migrations, so it needs no `--migrate` flag.

```bash
/bin/bash ./backup.sh create
BACKUP=/home/ACCOUNT/staging/gym-private/backups/REPLACE_WITH_ARCHIVE.zip
/bin/bash ./backup.sh check "$BACKUP" &&
"$PHP_CLI" cpanel-update.php "$DOCROOT" apply "$ZIP" 47fca83585e0082ea9b8119c7821d91bd88e2f16331df5720adee6d6a15a324f "$BACKUP" &&
"$PHP_CLI" cpanel-update.php "$DOCROOT" open
```

4. **Verify staging, then rehearse rollback.** Run the HTTPS checks in [the update guide](CPANEL-UPDATES.md), sign in and check the synthetic records and photos. To roll back, keep writes paused, run `hold`, confirm 503, run `rollback`, then `open` and check HTTPS again. The updater restores the previous code from private storage. To reapply, repeat step 3 with a newly created encrypted backup.
5. **Promote only after staging passes.** For a new production installation, repeat steps 1–3 using its own document root, private directory, users and empty database, then follow the DNS and launch checks in the original guide. For an existing installation of the original release, start at step 2. Keep the original ZIP and a verified encrypted backup available. Resume the fee and backup jobs only after the production HTTPS checks pass.

The workflow uses prebuilt files and documented shell commands. Hosting configuration and credentials still need to be supplied on the account. Future application changes are made and built on your computer or CI, then transferred as update ZIPs. See [the update guide](CPANEL-UPDATES.md) for staging approval, optional GitHub uploads, and recovery after schema-changing updates.

## Local compatibility result

The three artifacts passed checksum verification and the PHP 8.2 and disposable MariaDB rehearsal. The original ZIP installed through migration 027 and created the first administrator. The standalone bootstrap applied the exact update ZIP, restored the original files on rollback, and reapplied the same ZIP from a fresh encrypted backup. All 47 application table contents matched before and after each code-only operation. The synthetic photo, private configuration, backup, session and log files, and original .htaccess checksum also matched. Apache separately verified the HTTP 503 gate, certificate challenge path and SPA reopening. NepalCloud account settings still need the staging checks.
