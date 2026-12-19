# One-time staging infrastructure bootstrap

This procedure installs only the deployment infrastructure on NepalCloud staging. It does not activate the ZIP's application files, run SQL or migrations, change the database, or write private configuration. Do not use it for production.

## Explicit install allowlist

From the package, the installer reads and installs only these six files:

| Package entry | Staging destination |
| --- | --- |
| `gym-private/deployment/DeploymentGate.php` | `gym-private/deployment/DeploymentGate.php` |
| `gym-private/deployment/DeploymentAuthenticator.php` | `gym-private/deployment/DeploymentAuthenticator.php` |
| `gym-private/deployment/StagingDeployment.php` | `gym-private/deployment/StagingDeployment.php` |
| `gym-private/deployment/DeploymentRequestRouter.php` | `gym-private/deployment/DeploymentRequestRouter.php` |
| `gym-private/backend/src/DeploymentGate.php` | `gym-private/backend/src/DeploymentGate.php` (fee-worker compatibility shim) |
| `public_html/api/index.php` | `public_html/api/index.php` |

The update archive also contains the normal app release. The bootstrap validates its ZIP paths but never extracts or copies application source, frontend assets, migrations, or CLI application scripts. The app router hands normal requests to the existing backend; the API wrapper applies shared locking, while deployment requests are handled by the private HMAC-authenticated router. The existing fee-worker command stays the same and resolves the shared lock through the shim.

The installer refuses non-canonical or non-staging paths, a checksum mismatch, unsafe or unexpected ZIP entries, missing current backend dependencies, invalid PHP syntax, missing private config files or `.htaccess`, and config that does not target only the fixed staging DSN with separate non-root runtime/migration users, a 32-byte HMAC key, and a 24-byte backup password. It fingerprints `config.php`, `migration.php`, and `.htaccess` before installation and verifies they remain byte-for-byte unchanged. It creates and verifies a timestamped infrastructure-only ZIP backup in the private backups directory before replacing any target. The recovery journal and lock are added under the existing private `updates` directory.

## Operator steps

1. Make sure `STAGING_DEPLOY_ENABLED` is not `true` while bootstrapping. In GitHub Actions, dispatch **Prepare cPanel update** with **Upload the tested package to the staging inbox** enabled and **Activate the uploaded package on staging** disabled. Wait for tests, build, and verified FTPS upload to finish. Do not use the older `aa-health-club-update-rHn0FX-cpanel.zip` unless it contains the new `gym-private/deployment/` entries; packages built before this separation are not compatible.
2. In DirectAdmin File Manager, copy `backend/deploy/shared-hosting/staging-bootstrap.php` from this branch to the private staging directory as `/home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/staging-bootstrap.php`. Keep it outside `public_html`. Use a controlled maintenance window: older in-flight API requests and any manually started fee worker do not participate in the new lock until the wrapper has been installed. No fee cron was found on this hosting account.
3. Confirm the staging `public_html/.htaccess` exists, is readable, and contains the site's current DirectAdmin/Apache rewrite and security rules. The installer will preserve and hash-check it; it does not install or overwrite `.htaccess`.
4. In DirectAdmin Terminal, run the dry run using the uploaded ZIP and its checksum sidecar:

   ```sh
   php /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/staging-bootstrap.php --dry-run /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/inbox/aa-health-club-update-<PACKAGE_ID>-cpanel.zip /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/inbox/aa-health-club-update-<PACKAGE_ID>-cpanel.zip.sha256
   ```

   Continue only if it reports the expected six staging targets, the private backup/journal artifacts it will create, unchanged config and `.htaccess` hashes, and a passing checksum. The checksum sidecar must match the ZIP filename and the standard `SHA256  filename` format.
5. Run this single installation command, using the same package ID:

   ```sh
   php /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/staging-bootstrap.php --install /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/inbox/aa-health-club-update-<PACKAGE_ID>-cpanel.zip /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/inbox/aa-health-club-update-<PACKAGE_ID>-cpanel.zip.sha256
   ```

   The command prints a recovery ID. It uses PHP filesystem, ZipArchive, hashing, and PHP parser operations only; it does not call shell/process-launch functions.
6. Verify the installed files and preserved config/rewrite hashes:

   ```sh
   php /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/staging-bootstrap.php --verify <RECOVERY_ID>
   ```

   Then verify the endpoint rejects an unsigned deployment request. Expected HTTP status: `401`.

   ```sh
   curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' -H 'Content-Type: application/json' --data '{}' https://staging.aakashshakya.com.np/api/deploy
   ```

   An unsigned request cannot change deployment state. Do not send a signed `prepare`, `hold`, or later action as a bootstrap test.

## Rollback

If verification fails, or the install is interrupted, keep the site in the controlled maintenance window and run:

```sh
php /home/aakashsh/domains/staging.aakashshakya.com.np/gym-private/staging-bootstrap.php --rollback <RECOVERY_ID>
```

Rollback verifies the private backup digest, checks that target files and the deployment state were not changed by a later application release, restores only the six allowlisted infrastructure files, and rechecks configuration and `.htaccess` hashes. If those checks fail, it stops without overwriting the changed files. Use bootstrap rollback only before the first application deployment. Preserve the journal and backup for investigation. Do not clear the journal or maintenance markers manually.

## Future application updates

The bootstrap is a one-time infrastructure installation. After it has been verified, application changes follow [STAGING-AUTOMATED-DEPLOYMENT.md](STAGING-AUTOMATED-DEPLOYMENT.md): pushes to `migration/php-mariadb` run tests and build the update; with `STAGING_DEPLOY_ENABLED=true`, the workflow transfers by verified FTPS and submits signed phases that include backup, migrations, file activation, health checks, and reopen. A package upload-only dispatch does not activate it. The recurring activation requires the package's infrastructure files to match the installed bootstrap; changes to deployment infrastructure must be reviewed and installed through this bootstrap/rollback procedure separately. Do not enable automatic pushes until the bootstrap and unsigned-request check have passed on staging.

The repository and tests cannot confirm the hosting account's CLI PHP version, ZipArchive availability, filesystem `flock()` interoperability, or whether the DirectAdmin maintenance window has drained old requests. The installer stops when required PHP extensions, files, directories, or path checks fail. No server installation is performed by this document or by local tests.
