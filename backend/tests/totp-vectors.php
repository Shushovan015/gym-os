<?php
declare(strict_types=1);

// Standalone TOTP checks; run via backend/tests/totp.test.mjs (no database).
require __DIR__ . '/../src/Totp.php';

$failures = 0;
function check(bool $condition, string $label): void
{
    global $failures;
    if (!$condition) {
        $failures++;
        fwrite(STDERR, "FAIL: {$label}\n");
    }
}

// RFC 6238 Appendix B test vectors (SHA-1, secret "12345678901234567890").
$secret = Totp::base32Encode('12345678901234567890');
check($secret === 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 'base32 encoding of RFC secret');
$vectors = [
    59 => '94287082',
    1111111109 => '07081804',
    1111111111 => '14050471',
    1234567890 => '89005924',
    2000000000 => '69279037',
    20000000000 => '65353130',
];
foreach ($vectors as $timestamp => $expected) {
    check(Totp::code($secret, $timestamp, 8) === $expected, "RFC 6238 vector at {$timestamp}");
    check(Totp::code($secret, $timestamp) === substr($expected, 2), "6-digit code at {$timestamp}");
}

// Verification window: current and ±1 step accepted, ±2 rejected.
$code = Totp::code($secret, 59);
check(Totp::verify($secret, $code, 59) === 1, 'verify current step');
check(Totp::verify($secret, $code, 89) === 1, 'verify previous step within drift window');
check(Totp::verify($secret, $code, 29) === 1, 'verify next step within drift window');
check(Totp::verify($secret, $code, 119) === null, 'reject code two steps old');
check(Totp::verify($secret, '000000', 59) === null, 'reject wrong code');
check(Totp::verify($secret, '12345', 59) === null, 'reject short code');
check(Totp::verify($secret, 287082, 59) === null, 'reject non-string code');
check(Totp::verify('not base32!', $code, 59) === null, 'reject invalid secret');

// Generated secrets: 160-bit, base32, round-trip.
$generated = Totp::generateSecret();
check(strlen($generated) === 32 && preg_match('/^[A-Z2-7]{32}$/D', $generated) === 1, 'generated secret shape');
check(strlen((string) Totp::base32Decode($generated)) === 20, 'generated secret is 160-bit');
check(Totp::verify($generated, Totp::code($generated, 1234567890), 1234567890) !== null, 'generated secret verifies');
check(Totp::base32Decode(strtolower($generated)) === Totp::base32Decode($generated), 'base32 decode is case-insensitive');

// otpauth URL carries the parameters authenticator apps need.
$url = Totp::otpauthUrl('A&A Health Club', 'admin@example.test', $generated);
check(str_starts_with($url, 'otpauth://totp/A%26A%20Health%20Club:admin%40example.test?'), 'otpauth label');
check(str_contains($url, 'secret=' . $generated), 'otpauth secret');
check(str_contains($url, 'algorithm=SHA1') && str_contains($url, 'digits=6') && str_contains($url, 'period=30'), 'otpauth parameters');

// Recovery codes: grouped base32, normalization for hashing.
$recovery = Totp::generateRecoveryCode();
check(preg_match('/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/D', $recovery) === 1, 'recovery code shape');
check(Totp::normalizeRecoveryCode(strtolower($recovery)) === str_replace('-', '', $recovery), 'recovery normalization');
check(Totp::normalizeRecoveryCode('123456') === null, 'TOTP code is not a recovery code');
check(Totp::normalizeRecoveryCode(null) === null, 'null recovery code rejected');

if ($failures > 0) {
    fwrite(STDERR, "{$failures} TOTP check(s) failed.\n");
    exit(1);
}
echo "TOTP checks passed.\n";
