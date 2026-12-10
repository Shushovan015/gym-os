# Backup, restore and updates

## Prepare operator access

Use cPanel Terminal or Bash over SSH. From the private release directory run these commands after replacing the account name and CLI path. The examples below assume the installed application layout in INSTALL.md.

```bash
cd /home/ACCOUNT/gym-private
umask 077
cp -n backup.env.example backup.env
chmod 600 backup.env
```

Edit backup.env in a private editor. Quote Bash values correctly, including embedded apostrophes, or use passwords generated from a long hexadecimal alphabet. Use at least 24 bytes for the archive encryption password and keep an independent copy in your password manager. For backup creation grant a separate database identity SELECT on this database, including staff and migration tables. For a restore use the target's private operator identity and separate config. Keep backup.env and restore.env outside every document root. The wrapper sources the operator-owned file. Keep write access limited to the account owner.

## Create and check

Pause application writes and cron jobs that mutate data during a planned backup, especially when uploads or catalog cleanup are active. A database snapshot is consistent, but uploaded files live on the filesystem. Allow room in quota for the temporary private workspace and finished ZIP.

```bash
cd /home/ACCOUNT/gym-private
/bin/bash ./backup.sh create
/bin/bash ./backup.sh check /home/ACCOUNT/gym-private/backups/REPLACE_WITH_ARCHIVE.zip
```

Creation verifies the archive before publishing it. Copy the encrypted archive off-server via SFTP and keep the matching release and checksum. Check copies periodically. Protect the backup ZIP even though it is encrypted. Keep passwords separately. Budget retention and test restoration regularly.

If NepalCloud supports cron, schedule a quiet backup window and keep its log private. Example cPanel Cron Jobs command for minute 40, hour 3, every day. Schedule on the server clock and avoid overlaps with the fee job, maintenance and uploads. The wrapper uses flock when available. Without it, ensure invocations cannot overlap.

```bash
umask 077; /bin/bash /home/ACCOUNT/gym-private/backup.sh create >> /home/ACCOUNT/gym-private/logs/backup.log 2>&1
```

Review the most recent output daily and rotate the log. Cron email does not capture redirected output. Schedule off-site transfer separately through a trusted operator process.

## Restore to a new database

1. Locate a verified archive, password and matching tagged release. Use cPanel to create a different empty database, credentials and isolated media paths. Keep the candidate site behind staging protection.
2. Run the matching release's migrate.php install and verify against the new database using its migration identity. Keep both target media directories empty.
3. Create owner-only restore.env from backup.env.example using the target operator credentials and target media paths. Set the same encryption password and an archive path accessible to CLI. Run the following, replacing ACCOUNT_restore with the actual prefixed database name.

```bash
cd /home/ACCOUNT/gym-private
export GYM_BACKUP_ENV="$PWD/restore.env"
/bin/bash ./backup.sh check /private/path/ARCHIVE.zip
/bin/bash ./backup.sh restore /private/path/ARCHIVE.zip ACCOUNT_restore
unset GYM_BACKUP_ENV
```

4. Verify the candidate's migration schema, reconciliation counts and balances, sample photos, invoice receipts and staff login. For reconciliation, use a private shell that exports the relevant GYM_DB_DSN, GYM_DB_USER and GYM_DB_PASSWORD, then run backend/bin/reconcile.php snapshot or compare EXPECTED_JSON with the approved PHP executable. Keep those snapshots private.
5. Keep the source database and files available for rollback. Archive data includes staff identities. Set any intended recovery password using account.php reset and its private migration config. Change the live configuration only after the owner has reviewed the candidate and approved the cutover.

## Updates and rollback

1. Check out the documented release tag in a clean clone. Build with the Node and PHP versions recorded in the release report. Verify npm and Composer lockfiles, run the tests and package locally. Verify the ZIP and its checksum. Keep a second copy of the source and artifact independent of Codex.
2. Save the current public files, cPanel-managed handler directives, private backend and private operator configuration in protected storage. Take and verify an encrypted archive. Preserve cPanel DNS and SSL settings.
3. Rehearse the upgrade against a restored copy on staging. Use private migration.php for backend/bin/migrate.php apply then verify. Preserve config.php, migration.php, sessions, media and archives while replacing code. Test public and authenticated workflows.
4. Schedule a production maintenance window, pause writes and cron, take a final verified backup, then upload and swap public files and private backend together. Keep the stable public API path and preserve the cPanel PHP handler. Run verify and a short smoke test before allowing writes and re-enabling jobs.
5. If only code changed and the old release supports the schema, restore the previous code and test. For a schema-changing upgrade, preserve the current database and media as evidence and restore the pre-update archive to a separate database with its matching code. Review and reconcile any writes that happened after the backup before switching traffic.