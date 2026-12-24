<?php
declare(strict_types=1);

/**
 * RFC 6238 TOTP (SHA-1, 6 digits, 30-second step) with no dependencies.
 * Secrets are 160-bit random values encoded as unpadded base32 (RFC 4648),
 * the format authenticator apps expect in otpauth:// URLs.
 */
final class Totp
{
    public const DIGITS = 6;
    public const STEP_SECONDS = 30;
    private const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

    public static function generateSecret(): string
    {
        return self::base32Encode(random_bytes(20));
    }

    public static function base32Encode(string $bytes): string
    {
        $encoded = '';
        $buffer = 0;
        $bits = 0;
        foreach (str_split($bytes) as $byte) {
            $buffer = ($buffer << 8) | ord($byte);
            $bits += 8;
            while ($bits >= 5) {
                $bits -= 5;
                $encoded .= self::BASE32_ALPHABET[($buffer >> $bits) & 31];
            }
        }
        if ($bits > 0) {
            $encoded .= self::BASE32_ALPHABET[($buffer << (5 - $bits)) & 31];
        }
        return $encoded;
    }

    public static function base32Decode(string $secret): ?string
    {
        $secret = strtoupper(str_replace([' ', '-'], '', trim($secret)));
        $secret = rtrim($secret, '=');
        if ($secret === '' || preg_match('/^[A-Z2-7]+$/D', $secret) !== 1) {
            return null;
        }
        $decoded = '';
        $buffer = 0;
        $bits = 0;
        foreach (str_split($secret) as $char) {
            $buffer = ($buffer << 5) | strpos(self::BASE32_ALPHABET, $char);
            $bits += 5;
            if ($bits >= 8) {
                $bits -= 8;
                $decoded .= chr(($buffer >> $bits) & 255);
            }
        }
        return $decoded === '' ? null : $decoded;
    }

    public static function code(string $secret, int $timestamp, int $digits = self::DIGITS): ?string
    {
        $key = self::base32Decode($secret);
        if ($key === null) {
            return null;
        }
        return self::codeForCounter($key, intdiv($timestamp, self::STEP_SECONDS), $digits);
    }

    private static function codeForCounter(string $key, int $counter, int $digits): string
    {
        // RFC 4226: 8-byte big-endian counter, HMAC-SHA-1, dynamic truncation.
        $binaryCounter = pack('N2', intdiv($counter, 4294967296), $counter % 4294967296);
        $hash = hash_hmac('sha1', $binaryCounter, $key, true);
        $offset = ord($hash[19]) & 0x0f;
        $value = ((ord($hash[$offset]) & 0x7f) << 24)
            | (ord($hash[$offset + 1]) << 16)
            | (ord($hash[$offset + 2]) << 8)
            | ord($hash[$offset + 3]);
        return str_pad((string) ($value % (10 ** $digits)), $digits, '0', STR_PAD_LEFT);
    }

    /**
     * Verify a 6-digit code allowing one step of clock drift either way.
     * Returns the matched counter (for replay protection) or null.
     */
    public static function verify(string $secret, mixed $code, ?int $timestamp = null): ?int
    {
        if (!is_string($code)) {
            return null;
        }
        $code = str_replace([' ', '-'], '', trim($code));
        if (preg_match('/^\d{6}$/D', $code) !== 1) {
            return null;
        }
        $key = self::base32Decode($secret);
        if ($key === null) {
            return null;
        }
        $counter = intdiv($timestamp ?? time(), self::STEP_SECONDS);
        foreach ([$counter, $counter - 1, $counter + 1] as $candidate) {
            if ($candidate >= 0 && hash_equals(self::codeForCounter($key, $candidate, self::DIGITS), $code)) {
                return $candidate;
            }
        }
        return null;
    }

    public static function otpauthUrl(string $issuer, string $account, string $secret): string
    {
        $label = rawurlencode($issuer) . ':' . rawurlencode($account);
        $query = http_build_query([
            'secret' => $secret,
            'issuer' => $issuer,
            'algorithm' => 'SHA1',
            'digits' => self::DIGITS,
            'period' => self::STEP_SECONDS,
        ], '', '&', PHP_QUERY_RFC3986);
        return 'otpauth://totp/' . $label . '?' . $query;
    }

    /** Recovery codes: 80-bit base32, grouped for reading aloud/typing. */
    public static function generateRecoveryCode(): string
    {
        return implode('-', str_split(self::base32Encode(random_bytes(10)), 4));
    }

    /** Canonical form used for hashing: uppercase, no separators. */
    public static function normalizeRecoveryCode(mixed $code): ?string
    {
        if (!is_string($code)) {
            return null;
        }
        $normalized = strtoupper(str_replace([' ', '-'], '', trim($code)));
        return preg_match('/^[A-Z2-7]{16}$/D', $normalized) === 1 ? $normalized : null;
    }
}
