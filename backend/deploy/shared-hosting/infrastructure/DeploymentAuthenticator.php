<?php
declare(strict_types=1);

final class DeploymentAuthenticator
{
    public static function signature(string $timestamp, string $requestId, string $body, string $key,
        string $method = 'POST', string $path = '/api/deploy'): string
    {
        if (!self::allowed($method, $path)) throw new InvalidArgumentException('Unsupported signed deployment route.');
        return hash_hmac('sha256', $method . "\n" . $path . "\n" . $timestamp . "\n" . $requestId . "\n" . hash('sha256', $body), $key);
    }

    public static function verifyAndConsume(string $timestamp, string $requestId, string $signature, string $body,
        string $key, string $nonceDirectory, int $now, string $method = 'POST', string $path = '/api/deploy'): bool
    {
        if (!self::allowed($method, $path) || strlen($key) < 32 || !preg_match('/^[0-9]{10,12}$/D', $timestamp)
            || abs($now - (int) $timestamp) > 300
            || !preg_match('/^[a-f0-9]{32}$/D', $requestId)
            || !preg_match('/^[a-f0-9]{64}$/D', $signature)) return false;
        $expected = self::signature($timestamp, $requestId, $body, $key, $method, $path);
        if (!hash_equals($expected, $signature)) return false;
        if (is_link($nonceDirectory)) return false;
        if (!is_dir($nonceDirectory) && !@mkdir($nonceDirectory, 0700, true) && !is_dir($nonceDirectory)) return false;
        $file = $nonceDirectory . '/' . $requestId;
        $handle = @fopen($file, 'x');
        if (!is_resource($handle)) return false;
        $written = fwrite($handle, $timestamp . "\n");
        fclose($handle);
        chmod($file, 0600);
        if ($written === false) return false;
        foreach (glob($nonceDirectory . '/*') ?: [] as $old) {
            if (preg_match('/^[a-f0-9]{32}$/D', basename($old)) && !is_link($old)
                && is_file($old) && filemtime($old) < $now - 86400) unlink($old);
        }
        return true;
    }

    private static function allowed(string $method, string $path): bool
    {
        return ($method === 'POST' && $path === '/api/deploy')
            || ($method === 'GET' && $path === '/')
            || ($method === 'GET' && in_array($path, ['/api/auth/session', '/api/members'], true));
    }
}
