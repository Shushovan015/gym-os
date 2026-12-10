#!/usr/bin/env bash
set -euo pipefail
umask 077

# Run only against a fresh loopback-only database created for this test.
[[ "$#" == 2 && "${GYM_DB_DSN:-}" =~ ^mysql:host=127\.0\.0\.1\;port=[0-9]+\;dbname=gym_smoke_fixture\;charset=utf8mb4$ ]]
[[ "${GYM_DB_USER:-}" != "${GYM_UPDATE_RUNTIME_USER:-}" ]]
for secret in "$GYM_DB_USER" "$GYM_DB_PASSWORD" "$GYM_UPDATE_RUNTIME_USER" "$GYM_UPDATE_RUNTIME_PASSWORD"; do
    [[ "$secret" =~ ^[a-zA-Z0-9_]+$ ]]
done
install_zip=$(realpath "$1")
update_zip=$(realpath "$2")
php_cli=$(command -v "${GYM_UPDATE_TEST_PHP:-php}")
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
site=$(mktemp -d)
trap 'rm -rf -- "$site"' EXIT
unzip -q "$install_zip" -d "$site"
private="$site/gym-private"
web="$site/public_html"
cd "$private"
cp "$repo/backend/deploy/shared-hosting/cpanel-update.php" .
mkdir inbox backups member-media catalog-media logs sessions
printf 'test portrait sentinel\n' > member-media/keep
printf 'test log sentinel\n' > logs/keep
printf 'test session sentinel\n' > sessions/keep
cat > migration.php <<PHP
<?php return ['GYM_DB_DSN' => '$GYM_DB_DSN', 'GYM_DB_USER' => '$GYM_DB_USER', 'GYM_DB_PASSWORD' => '$GYM_DB_PASSWORD'];
PHP
cat > config.php <<PHP
<?php return ['GYM_DB_DSN' => '$GYM_DB_DSN', 'GYM_DB_USER' => '$GYM_UPDATE_RUNTIME_USER', 'GYM_DB_PASSWORD' => '$GYM_UPDATE_RUNTIME_PASSWORD'];
PHP
cat > backup.env <<ENV
GYM_PHP_CLI='$php_cli'
GYM_DB_DSN='$GYM_DB_DSN'
GYM_DB_USER='$GYM_DB_USER'
GYM_DB_PASSWORD='$GYM_DB_PASSWORD'
GYM_WEB_ROOT='$web'
GYM_PRIVATE_MEDIA_DIR='$private/member-media'
GYM_PRODUCT_MEDIA_DIR='$private/catalog-media'
GYM_BACKUP_DIR='$private/backups'
GYM_BACKUP_PASSWORD='disposable-fixture-backup-password'
ENV
export GYM_CONFIG_FILE="$private/migration.php"
"$php_cli" backend/bin/migrate.php install
printf 'fixture-operator-only-password\n' | "$php_cli" backend/bin/account.php create 77777777-7777-4777-8777-777777777777 update-fixture@example.test admin
update() { "$php_cli" cpanel-update.php "$web" "$@"; }
backup() { /bin/bash backup.sh create | "$php_cli" -r 'echo json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR)["archive"];'; }
reject() {
    local expected=$1
    shift
    if "$@" > "$site/rejection.log" 2>&1 || ! grep -F "$expected" "$site/rejection.log"; then
        printf 'Expected rejection: %s\n' "$expected" >&2
        exit 1
    fi
}

printf '\n<!-- prior code fixture -->\n' >> "$web/index.html"
printf '\n# cPanel-generated fixture settings\n' >> "$web/.htaccess"
sha256sum config.php migration.php backup.env backup.sh member-media/keep logs/keep sessions/keep "$web/.htaccess" > "$site/protected.sha"
"$php_cli" backend/bin/reconcile.php snapshot > "$site/expected.json"
cp "$update_zip" inbox/update.zip
digest=$(sha256sum inbox/update.zip | cut -d ' ' -f1)

reject 'Enable maintenance' update apply inbox/update.zip "$digest" "$private/backups/placeholder.zip"
update hold
grep -Fq 'R=503' "$web/.htaccess"
archive=$(backup)
reject 'checksum differs' update apply inbox/update.zip "$(printf '%064d' 0)" "$archive"
cp inbox/update.zip inbox/rejected.zip
"$php_cli" -r '$z=new ZipArchive(); $z->open($argv[1]); $z->addFromString("gym-private/config.php", "unexpected"); $z->close();' inbox/rejected.zip
reject 'Unexpected file' update apply inbox/rejected.zip "$(sha256sum inbox/rejected.zip | cut -d ' ' -f1)" "$archive"

update apply inbox/update.zip "$digest" "$archive"
update open
! grep -Fq 'prior code fixture' "$web/index.html"
sha256sum -c "$site/protected.sha"
"$php_cli" backend/bin/reconcile.php compare "$site/expected.json"
update hold
update rollback
update open
grep -Fq 'prior code fixture' "$web/index.html"
sha256sum -c "$site/protected.sha"

cp inbox/update.zip inbox/migration.zip
"$php_cli" -r '$z=new ZipArchive(); $z->open($argv[1]); $z->addFromString("gym-private/backend/database/migrations/028_update_fixture.sql", "CREATE TABLE update_fixture_marker (id INT PRIMARY KEY) ENGINE=InnoDB;"); $z->close();' inbox/migration.zip
digest=$(sha256sum inbox/migration.zip | cut -d ' ' -f1)
update hold
archive=$(backup)
reject 'Review them and rerun with --migrate' update apply inbox/migration.zip "$digest" "$archive"
update apply inbox/migration.zip "$digest" "$archive" --migrate
update open
"$php_cli" backend/bin/migrate.php verify
"$php_cli" backend/bin/reconcile.php compare "$site/expected.json"
sha256sum -c "$site/protected.sha"
update hold
reject 'Code rollback is unavailable' update rollback
update open

cp inbox/migration.zip inbox/broken-migration.zip
"$php_cli" -r '$z=new ZipArchive(); $z->open($argv[1]); $z->addFromString("gym-private/backend/database/migrations/029_broken_fixture.sql", "THIS IS INVALID SQL;"); $z->close();' inbox/broken-migration.zip
update hold
archive=$(backup)
reject 'driver code 1064' update apply inbox/broken-migration.zip "$(sha256sum inbox/broken-migration.zip | cut -d ' ' -f1)" "$archive" --migrate
reject 'An update did not finish' update open
grep -Fq 'R=503' "$web/.htaccess"
"$php_cli" backend/bin/reconcile.php compare "$site/expected.json"
printf 'Disposable update, data preservation, code rollback and migration failure checks passed.\n'
