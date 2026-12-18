# Common hosting errors

Start in cPanel **Errors**, the private PHP log and the browser **Network** panel. Inspect the first failing request. Share status codes and sanitized messages only.

| Symptom | Check and resolve |
| --- | --- |
| 403 | Sensitive paths and unauthorized requests should be blocked. For a legitimate path check Directory Privacy, restrictive permissions, ownership, WAF events in cPanel and the supplied .htaccess rules. Ask the provider for a narrow exception only if a legitimate request is blocked. |
| 404 | Verify **Domains** lists the selected document root and that api/index.php and .htaccess exist there. An unknown /api route should return JSON 404. Reload a known SPA path to distinguish routing from a bad URL. |
| 500 or 503 | Read the private log. Restore the provider's PHP handler stanza if it was overwritten. Confirm Apache override support, PHP version, private config location and readable private backend, including vendor/autoload.php. |
| Blank SPA | Check index.html and assets came from the same package and that JS returns JavaScript with HTTP 200. Clear stale cache, confirm the site is at domain root and verify deep links rewrite to index.html. |
| Missing PHP extension | Compare the domain's MultiPHP or PHP Selector settings with the exact CLI's -v, --ini and -m outputs. For GD verify JPEG/PNG/WebP support. For Zip verify AES-256. Ask the provider to enable missing modules. |
| MariaDB connection | Verify the prefixed database and user names, assigned grants, the hosting DB hostname or socket and passwords. Check the same executable and private config used by the failing command. Keep connection details out of screenshots. |
| Private file permissions | Confirm the PHP handler runs as the cPanel account, each path is traversable and open_basedir allows the configured roots. Use restrictive owner permissions. Keep storage outside every document root. |
| Login or vanished session | Verify the certificate, HTTPS=on, writable private session directory and Secure host-only cookie. Reload /admin/login on the same host, then try in a private browser window. Use CLI account reset with the migration identity if needed. |
| CSRF errors | Load a fresh page and retry from the same HTTPS host so the cookie and token match. Check mixed hostnames, reverse proxies, cached API responses and Origin handling. Preserve backend CSRF validation. |
| Photo upload fails | Verify GD/Fileinfo, private path permissions, actual image format and dimensions, upload_max_filesize=5M and enough POST space. Check the 8 MiB server cap, WAF and disk quota. |
| Mail fails | Verify host, credentials, sender, TLS mode and port. Check egress and mail logs with the provider. Confirm SPF/DKIM/MX and delivery to a staging mailbox. Keep TLS certificate verification enabled. |
| Cron or billing missed | Run the exact command manually with the same CLI and private config. Check the cPanel schedule in server time, private log and execution/disk quotas. The job catches missed eligible BS periods on the next run. |
| BS date or fee differs | Compare Nepal-local date and the stored enrollment, due date, membership end, active status, price and /month cadence. Review historical evidence blocks in Billing and existing ledger periods before making corrections. |
| Migration fails | Verify PHP, database engine/version, migration grants and the configured target. Fresh install requires zero schema objects. For a partial fresh install use a new disposable database after fixing the error. For upgrades preserve logs, archive the current state and rehearse the recovery before retrying. |