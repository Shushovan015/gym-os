<?php
declare(strict_types=1);

// Standalone migration statement splitter checks; run via
// backend/tests/migration-splitter.test.mjs (no database).
require __DIR__ . '/../src/MigrationRunner.php';

$failures = 0;
function check(bool $condition, string $label): void
{
    global $failures;
    if (!$condition) {
        $failures++;
        fwrite(STDERR, "FAIL: {$label}\n");
    }
}
function split(string $sql): array
{
    return MigrationRunner::splitStatements($sql);
}

// Semicolons in line comments (the 031/032 failure).
check(split("-- stored as-is; keep backups encrypted.\nALTER TABLE t ADD COLUMN c INT;")
    === ["-- stored as-is; keep backups encrypted.\nALTER TABLE t ADD COLUMN c INT"], 'semicolon in -- comment');
check(split("# hash comment; here\nSELECT 1; SELECT 2;") === ["# hash comment; here\nSELECT 1", 'SELECT 2'], 'semicolon in # comment');
check(split("SELECT 1 -- trailing; comment\n; SELECT 2") === ["SELECT 1 -- trailing; comment", 'SELECT 2'], 'trailing line comment');

// "--" without following whitespace is arithmetic, not a comment.
check(split('SELECT 1--2; SELECT 3') === ['SELECT 1--2', 'SELECT 3'], 'double minus is not a comment');

// Block comments.
check(split('/* a; b; c */ SELECT 1; /* multi
line; comment */ SELECT 2;') === ['/* a; b; c */ SELECT 1', "/* multi\nline; comment */ SELECT 2"], 'semicolons in block comments');
check(split('/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE */; SELECT 1')
    === ['/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE */', 'SELECT 1'], 'executable comment kept whole');

// Quoted strings: semicolons, escapes and doubled quotes.
check(split("INSERT INTO t VALUES ('a;b'); SELECT 2") === ["INSERT INTO t VALUES ('a;b')", 'SELECT 2'], 'semicolon in single quotes');
check(split("INSERT INTO t VALUES ('it\\'s; fine'); SELECT 2")
    === ["INSERT INTO t VALUES ('it\\'s; fine')", 'SELECT 2'], 'backslash-escaped quote');
check(split("INSERT INTO t VALUES ('it''s; fine'); SELECT 2")
    === ["INSERT INTO t VALUES ('it''s; fine')", 'SELECT 2'], 'doubled quote');
check(split('INSERT INTO t VALUES ("a;b"); SELECT 2') === ['INSERT INTO t VALUES ("a;b")', 'SELECT 2'], 'semicolon in double quotes');
check(split("INSERT INTO t VALUES ('-- not a comment;'); SELECT 2")
    === ["INSERT INTO t VALUES ('-- not a comment;')", 'SELECT 2'], 'comment marker inside string');
check(split("INSERT INTO t VALUES ('/* not; a comment */'); SELECT 2")
    === ["INSERT INTO t VALUES ('/* not; a comment */')", 'SELECT 2'], 'block comment marker inside string');

// Quoted identifiers.
check(split('ALTER TABLE `odd;name` ADD COLUMN `a``;b` INT; SELECT 2')
    === ['ALTER TABLE `odd;name` ADD COLUMN `a``;b` INT', 'SELECT 2'], 'semicolons in backtick identifiers');

// Comment-only and empty fragments are dropped.
check(split("-- only a comment;\n/* and another; */\n; ;\n") === [], 'comment-only file yields no statements');
check(split('') === [], 'empty file');
check(split('SELECT 1') === ['SELECT 1'], 'final statement without delimiter');

// DELIMITER directive (mysqldump style procedures).
$procedure = "DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//\nDELIMITER ;\nSELECT 3;";
check(split($procedure) === ['CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', 'SELECT 3'], 'DELIMITER directive');
check(split("  DELIMITER \$\$\nSELECT 1\$\$\nDELIMITER ;\nSELECT 2;") === ['SELECT 1', 'SELECT 2'], 'indented DELIMITER');

// Unterminated constructs are loud errors, not silent truncation.
foreach (["SELECT 'oops", 'SELECT /* oops', 'SELECT `oops'] as $bad) {
    try {
        split($bad);
        check(false, "unterminated input rejected: {$bad}");
    } catch (RuntimeException) {
        check(true, "unterminated input rejected: {$bad}");
    }
}

// Every real migration splits, and 031/032 yield their real statements.
$directory = __DIR__ . '/../database/migrations';
foreach (glob($directory . '/*.sql') ?: [] as $path) {
    $statements = split((string) file_get_contents($path));
    check($statements !== [], basename($path) . ' yields statements');
    foreach ($statements as $statement) {
        check(preg_match('/^(ALTER|CREATE|INSERT|UPDATE|DELETE|DROP|RENAME|SET|PREPARE|EXECUTE|DEALLOCATE|SELECT)\b/i', ltrim(preg_replace('/^(--[^\n]*\n|#[^\n]*\n|\/\*.*?\*\/\s*)+/s', '', $statement) ?? '')) === 1,
            basename($path) . ' statement starts with a SQL verb: ' . substr($statement, 0, 60));
    }
}
check(count(split((string) file_get_contents($directory . '/031_admin_totp_mfa.sql'))) === 2, '031 yields 2 statements');
check(count(split((string) file_get_contents($directory . '/032_admin_trusted_devices.sql'))) === 1, '032 yields 1 statement');

if ($failures > 0) {
    fwrite(STDERR, "{$failures} migration splitter check(s) failed\n");
    exit(1);
}
echo "Migration splitter checks passed\n";
