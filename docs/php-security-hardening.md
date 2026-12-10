# PHP security review and deployment gates

## Trust boundary and permissions

```text
Browser -> HTTPS / same-origin requests -> Apache public_html -> PHP API -> local MariaDB
                                                               |-> private images and archives
                                                               |-> configured SMTP / HTTPS webhook
Privileged operator -> private CLI configuration -> migrations, account administration, backup and restore
```

The PHP release contains static React assets and a small public PHP bootstrap. Browser inputs are untrusted. The API looks up the current enabled account, session version and role in MariaDB. Writes require the CSRF token bound to the server session, and the API authorizes protected routes before calling their handlers. Member records represent gym customers and do not grant application accounts.

| Actor | Permissions |
| --- | --- |
| Anonymous | Published website data and published catalog media, anonymous session and sign-in |
| Viewer | Published data, own session and sign-out |
| Administrator | All staff reads and approved writes, including member and attendance operations, billing and reversals, stock, reports, Studio, settings, structured legacy import and encrypted archive download |
| Private CLI operator | Account creation and reset, migrations, backup/restore, bulk reconciliation and media maintenance |

The application has no subscription entitlement or integrated payment processor. Membership payments are operator-recorded receipts. PHP derives membership balances from its BS fee ledger and checks payment allocations against fees owned by the selected member. It derives product rates from inventory and computes taxes, discounts and balances server-side. Training and miscellaneous prices are existing administrator-entered charges, with audited invoice issuance and server-side range checks. Legacy CSV imports may set historical profile metadata when a member has no ledger. They cannot overwrite ledger-backed payment metadata. The structured legacy import accepts known dataset fields and does not execute SQL statements supplied by a browser.

## Findings and changes

| Severity | Evidence and resolution |
| --- | --- |
| High | Legacy member notifications referenced a browser-injected webhook credential. Git history contains populated legacy webhook settings. Removed browser dispatch and its configuration, preserved PHP server-side notifications, and restricted Vite to a public configuration allowlist. PHP packaging checks static filenames, recognizable credential markers and matching private environment values without emitting the values. |
| High | Member uploads previously relied on image header recognition and stored original bytes. PHP now decodes and re-encodes supported images, caps dimensions and pixels, and authorizes private reads. Apache blocks common sensitive file types and unexpected PHP paths. |
| Medium | Existing sessions reloaded a changed role but could adopt it without fresh authentication. PHP now invalidates a session on role changes. This also signs out sessions issued before this change. |
| Medium | Several mutation paths silently ignored extra fields. The PHP dispatcher and billing handlers reject unexpected fields. Server-side settings and receipt projections omit internal columns. |
| Medium | Anonymous requests could reach MariaDB before rejection. Missing administrator identity is now rejected early. Uploads and reports have per-operator throttles, PHP has request, connection and MariaDB statement time bounds, and public packaging excludes arbitrary files. |
| Low | Applying a BS fee schedule through Billing lacked a staff audit event. Successful unblocked applications now write an audit event in the same transaction. |

Existing controls include native prepared statements, disabled multi-statement queries, secure session cookies, login throttling, database checks and foreign keys, row-level locks, payment idempotency, audit events, and CLI-managed account creation. This release requires no schema migration. For rollback, return to the prior application release and preserve the existing database and private files.

## DirectAdmin gates

- Use the PHP package and the private configuration layout described in the shared-hosting guide. Supply the MariaDB DSN and dedicated runtime account, private member/catalog media and archive directories, and any SMTP and member webhook settings through private server configuration.
- Disable remote MariaDB access. Keep the runtime account scoped to the single gym database with the DML it needs. Use a separate private identity for DDL and staff-account CLI operations. Where the panel allows table grants, give the runtime account SELECT on the account columns used by Auth, INSERT only on the audit tables, and DELETE only where web workflows require it. It needs SELECT, INSERT and UPDATE on login_limits. Avoid global privileges, FILE, GRANT OPTION and privileges on other databases. If the panel cannot apply narrow grants, confirm the resulting privilege scope with the host before release.
- Enable Force HTTPS Redirect in cPanel and confirm trusted HTTPS detection in PHP. Verify that Apache honors the packaged security headers and rewrite rules and that there is no public alias to private files. The CSP restricts scripts, connections and form submissions to this origin while preserving external image, font and map resources used by the public site.
- Verify that migrated member portraits use private PHP URLs. Review any historical external URLs and their source storage permissions before cutover.
- Keep PHP errors in private logs. Set upload_max_filesize to 5M, post_max_size to at least 8M, and a hosting-appropriate memory and execution limit. The public Apache request ceiling is 8 MiB. Use disk quotas and monitor private storage growth. Reconcile superseded portrait files under a reviewed private maintenance workflow.
- Configure web-server request throttles and worker/concurrency limits for public APIs and sign-in traffic. The app limits login attempts, uploads, reports and invoice mail in their respective windows. Schedule private cleanup of login_limits rows older than seven days using the operator account. The window_started index supports cleanup in small batches.
- Treat the historical webhook secret and any capability-bearing webhook URL as exposed. Identify deployed consumers and old bundles, issue replacements at the receiving service with owner approval, update the private PHP configuration, validate delivery on staging, then revoke the old values and purge obsolete bundles and caches. History scanning used targeted filename, assignment and credential-pattern checks. Review other refs and archived releases with an approved secret scanner before release.

Run `node --test backend/tests/security-boundary.test.mjs`, `npm test`, and `npm run package:php`. Run the repository's MariaDB integration and Apache Chromium smoke suites on disposable fixtures before promoting a release. Verify backups and restoration separately using the private CLI identity.

## Local verification

At checkpoint `d201794`, the frontend suite passed 225 tests. PHP 8.2.17 and disposable MariaDB 10.6.23 passed the authentication and authorization suite, billing concurrency and retry tests, BS membership schedule scenarios, and encrypted backup and recovery. Chromium passed the packaged HTTPS journeys, including the four Bhadra-to-Mangsir periods, on Apache 2.4.52 with the locally available PHP 8.1 module. Rehearse the package on the intended cPanel PHP 8.2+ host before release.
