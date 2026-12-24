<?php
declare(strict_types=1);

final class DeploymentRequestRouter
{
    public static function dispatch(string $private, string $web, string $applicationEntry): never
    {
        $method = $_SERVER['REQUEST_METHOD'] ?? '';
        $path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
        $query = $_SERVER['QUERY_STRING'] ?? '';
        if (!is_string($path) || strlen($query) > 4096
            || ($method === 'GET' && array_filter($_GET, 'is_array'))) {
            self::respond(422, ['error' => 'Invalid request.']);
        }
        if (($_SERVER['HTTPS'] ?? '') !== 'on') self::respond(400, ['error' => 'HTTPS is required.']);

        if ($method === 'POST' && $path === '/api/deploy') {
            if (!str_starts_with(strtolower($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json')) {
                self::respond(415, ['error' => 'JSON is required.']);
            }
            if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 8192) self::respond(413, ['error' => 'Request is too large.']);
            $body = file_get_contents('php://input', false, null, 0, 8193);
            if (!is_string($body) || strlen($body) > 8192) self::respond(413, ['error' => 'Request is too large.']);
            try {
                if ($private !== StagingDeployment::PRIVATE_PATH || $web !== StagingDeployment::DOCROOT_PATH) {
                    throw new RuntimeException('Deployment target is not the fixed staging site.');
                }
                $deployment = new StagingDeployment();
                [$status, $result] = $deployment->handle($body, [
                    'timestamp' => $_SERVER['HTTP_X_GYM_DEPLOY_TIMESTAMP'] ?? '',
                    'request-id' => $_SERVER['HTTP_X_GYM_DEPLOY_REQUEST_ID'] ?? '',
                    'signature' => $_SERVER['HTTP_X_GYM_DEPLOY_SIGNATURE'] ?? '',
                ]);
                self::respond($status, $result);
            } catch (Throwable) {
                self::respond(503, ['error' => 'Deployment endpoint is unavailable.']);
            }
        }

        try {
            $updates = DeploymentGate::updatesDirectory($private);
        } catch (Throwable) {
            self::respond(503, ['error' => 'The gym API is temporarily unavailable.']);
        }
        $maintenance = file_exists($updates . '/maintenance') || is_link($updates . '/maintenance')
            || file_exists($updates . '/maintenance-pending') || is_link($updates . '/maintenance-pending');
        $homeProbe = $path === '/' && $method === 'GET' && $query === '__deploy_health=home'
            && ($_SERVER['HTTP_X_GYM_DEPLOY_HEALTH'] ?? '') === '1'
            && !isset($_COOKIE['__Host-gym']) && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) === 0;
        if ($homeProbe) {
            if (!$maintenance) self::respond(404, ['error' => 'Authenticated maintenance probe is unavailable.']);
            if (!self::authenticateProbe($private, $updates, '/')) self::respond(401, ['error' => 'Authenticated probe required.']);
            $lock = DeploymentGate::authenticatedProbe($private);
            register_shutdown_function(static function () use (&$lock): void { self::release($lock); });
            $home = $web . '/index.html';
            $realHome = realpath($home);
            $body = $realHome === $web . '/index.html' && !is_link($home) ? file_get_contents($home) : false;
            if (!is_string($body) || strlen($body) > 2 * 1024 * 1024
                || !str_contains($body, 'id="root"') || !str_contains($body, '/assets/')) {
                self::respond(503, ['error' => 'Staging homepage health check failed.']);
            }
            http_response_code(200);
            header('Content-Type: text/html; charset=utf-8');
            header('Cache-Control: no-store');
            header('X-Content-Type-Options: nosniff');
            echo $body;
            exit;
        }

        $probe = $maintenance && in_array($path, ['/api/auth/session', '/api/members'], true)
            && $method === 'GET' && $query === '' && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) === 0
            && !isset($_COOKIE['__Host-gym']);
        if ($probe) {
            if (!self::authenticateProbe($private, $updates, $path)) self::respond(401, ['error' => 'Authenticated probe required.']);
            $lock = DeploymentGate::authenticatedProbe($private);
        } else {
            $lock = DeploymentGate::shared($private);
        }
        if ($lock === false) self::respond(503, ['error' => 'The gym site is in maintenance.']);
        register_shutdown_function(static function () use (&$lock): void { self::release($lock); });
        require $applicationEntry;
        exit;
    }

    private static function authenticateProbe(string $private, string $updates, string $path): bool
    {
        try {
            StagingDeployment::assertStagingTarget($private, getenv('GYM_WEB_ROOT') ?: '');
            return DeploymentAuthenticator::verifyAndConsume(
                $_SERVER['HTTP_X_GYM_DEPLOY_TIMESTAMP'] ?? '',
                $_SERVER['HTTP_X_GYM_DEPLOY_REQUEST_ID'] ?? '',
                $_SERVER['HTTP_X_GYM_DEPLOY_SIGNATURE'] ?? '', '',
                getenv('GYM_DEPLOY_HMAC_KEY') ?: '', $updates . '/nonces', time(), 'GET', $path,
            );
        } catch (Throwable) {
            return false;
        }
    }

    private static function release(mixed &$lock): void
    {
        if (is_resource($lock)) {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
        $lock = null;
    }

    private static function respond(int $status, array $body): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        echo json_encode($body, JSON_THROW_ON_ERROR);
        exit;
    }
}
