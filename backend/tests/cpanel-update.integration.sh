#!/usr/bin/env bash
set -euo pipefail
umask 077

# Run only against a fresh loopback-only database created for this test.
[[ "$#" == 3 && "${GYM_DB_DSN:-}" =~ ^mysql:host=127\.0\.0\.1\;port=[0-9]+\;dbname=gym_smoke_fixture\;charset=utf8mb4$ ]]
[[ "${GYM_DB_USER:-}" != "${GYM_UPDATE_RUNTIME_USER:-}" ]]
for secret in "$GYM_DB_USER" "$GYM_DB_PASSWORD" "$GYM_UPDATE_RUNTIME_USER" "$GYM_UPDATE_RUNTIME_PASSWORD"; do
    [[ "$secret" =~ ^[a-zA-Z0-9_]+$ ]]
done
install_zip=$(realpath "$1")
update_zip=$(realpath "$2")
bootstrap=$(realpath "$3")
for artifact in "$install_zip" "$update_zip" "$bootstrap"; do
    (cd -- "$(dirname -- "$artifact")" && sha256sum --strict -c "$(basename -- "$artifact").sha256")
done
php_cli=$(command -v "${GYM_UPDATE_TEST_PHP:-php}")
site=$(mktemp -d)
trap 'rm -rf -- "$site"' EXIT
unzip -q "$install_zip" -d "$site"
private="$site/gym-private"
web="$site/public_html"
cd "$private"
test ! -e cpanel-update.php
cp "$bootstrap" "$(basename -- "$bootstrap")"
cp "$bootstrap.sha256" "$(basename -- "$bootstrap").sha256"
sha256sum --strict -c "$(basename -- "$bootstrap").sha256"
mv -- "$(basename -- "$bootstrap")" cpanel-update.php
chmod 600 cpanel-update.php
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
"$php_cli" backend/bin/migrate.php verify
printf 'fixture-operator-only-password\n' | "$php_cli" backend/bin/account.php create 77777777-7777-4777-8777-777777777777 update-fixture@example.test admin
photo=member-media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png
printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=' | base64 -d > "$photo"
cat > "$site/data-fixture.php" <<'PHP'
<?php
require $argv[1] . '/backend/src/database.php';
require $argv[1] . '/backend/src/GymSchema.php';
$db = database(getenv('GYM_CONFIG_FILE'));
if ($argv[2] === 'seed') {
    $db->exec("INSERT INTO members (id, member_id, full_name, phone, membership_type, membership_status, payment_status, photo_url)
        VALUES (101, 'FIXTURE-UPDATE', 'Update fixture', '+9770000000000', 'monthly', 'active', 'unpaid',
        '/api/members/photo?key=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png')");
    $db->exec("INSERT INTO invoices (id, invoice_number, member_ref, customer_name, billing_date, invoice_status, payment_status,
        subtotal_minor, total_minor, paid_minor, balance_minor, created_by)
        VALUES (201, '507', 101, 'Update fixture', '2025-05-01', 'issued', 'partially_paid', 1200, 1200, 400, 800,
        '77777777-7777-4777-8777-777777777777')");
    $db->exec("INSERT INTO invoice_payments (invoice_id, amount_minor, payment_method, payment_date, received_by)
        VALUES (201, 400, 'cash', '2025-05-01', '77777777-7777-4777-8777-777777777777')");
    exit;
}
foreach (GymSchema::TABLES as $table) {
    $rows = array_map('serialize', $db->query("SELECT * FROM `$table`")->fetchAll(PDO::FETCH_ASSOC));
    sort($rows, SORT_STRING);
    echo $table, ' ', hash('sha256', serialize($rows)), PHP_EOL;
}
PHP
"$php_cli" "$site/data-fixture.php" "$private" seed
data_digest() { "$php_cli" "$site/data-fixture.php" "$private" digest; }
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

index_identity() { stat -c '%d:%i' "$web/index.html"; }
original_index=$(index_identity)
sha256sum config.php migration.php backup.env backup.sh member-media/keep "$photo" logs/keep sessions/keep "$web/.htaccess" > "$site/protected.sha"
data_digest > "$site/data.sha"
"$php_cli" backend/bin/reconcile.php snapshot > "$site/expected.json"
cp "$update_zip" inbox/update.zip
digest=$(sha256sum inbox/update.zip | cut -d ' ' -f1)

reject 'Enable maintenance' update apply inbox/update.zip "$digest" "$private/backups/placeholder.zip"
update hold
grep -Fq 'R=503' "$web/.htaccess"
archive=$(backup)
sha256sum "$archive" >> "$site/protected.sha"
reject 'checksum differs' update apply inbox/update.zip "$(printf '%064d' 0)" "$archive"
cp inbox/update.zip inbox/rejected.zip
"$php_cli" -r '$z=new ZipArchive(); $z->open($argv[1]); $z->addFromString("gym-private/config.php", "unexpected"); $z->close();' inbox/rejected.zip
reject 'Unexpected file' update apply inbox/rejected.zip "$(sha256sum inbox/rejected.zip | cut -d ' ' -f1)" "$archive"

update apply inbox/update.zip "$digest" "$archive"
update open
[[ "$(index_identity)" != "$original_index" ]]
sha256sum -c "$site/protected.sha"
"$php_cli" backend/bin/reconcile.php compare "$site/expected.json"
data_digest | cmp "$site/data.sha" -
update hold
update rollback
update open
[[ "$(index_identity)" == "$original_index" ]]
sha256sum -c "$site/protected.sha"
data_digest | cmp "$site/data.sha" -

update hold
archive=$(backup)
update apply inbox/update.zip "$digest" "$archive"
update open
[[ "$(index_identity)" != "$original_index" ]]
sha256sum -c "$site/protected.sha"
data_digest | cmp "$site/data.sha" -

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
