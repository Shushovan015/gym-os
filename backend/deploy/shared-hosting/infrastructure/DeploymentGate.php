<?php
declare(strict_types=1);

final class DeploymentGate
{
    public static function shared(string $privateDirectory): mixed
    {
        $updates = self::updatesDirectory($privateDirectory);
        $path = $updates . '/application.lock';
        if (is_link($path)) throw new RuntimeException('Application request lock is unsafe.');
        $handle = fopen($path, 'c');
        if (!is_resource($handle) || !flock($handle, LOCK_SH)) {
            if (is_resource($handle)) fclose($handle);
            throw new RuntimeException('Application request lock is unavailable.');
        }
        if (file_exists($updates . '/maintenance') || is_link($updates . '/maintenance')
            || file_exists($updates . '/maintenance-pending') || is_link($updates . '/maintenance-pending')) {
            flock($handle, LOCK_UN);
            fclose($handle);
            return false;
        }
        return $handle;
    }

    public static function exclusive(string $privateDirectory): mixed
    {
        $path = self::updatesDirectory($privateDirectory) . '/application.lock';
        if (is_link($path)) throw new RuntimeException('Application request lock is unsafe.');
        $handle = fopen($path, 'c');
        if (!is_resource($handle) || !flock($handle, LOCK_EX)) {
            if (is_resource($handle)) fclose($handle);
            throw new RuntimeException('Could not wait for active application requests.');
        }
        return $handle;
    }

    public static function authenticatedProbe(string $privateDirectory): mixed
    {
        $updates = self::updatesDirectory($privateDirectory);
        $path = $updates . '/application.lock';
        if (is_link($path)) throw new RuntimeException('Application request lock is unsafe.');
        $handle = fopen($path, 'c');
        if (!is_resource($handle) || !flock($handle, LOCK_SH)) {
            if (is_resource($handle)) fclose($handle);
            throw new RuntimeException('Application request lock is unavailable.');
        }
        return $handle;
    }

    public static function updatesDirectory(string $privateDirectory): string
    {
        $private = realpath($privateDirectory);
        if ($private === false || !is_dir($private) || is_link($privateDirectory)) {
            throw new RuntimeException('Private deployment directory is unavailable.');
        }
        $updates = $private . '/updates';
        if (is_link($updates) || (!is_dir($updates) && !mkdir($updates, 0700))) {
            throw new RuntimeException('Private deployment state directory is unavailable.');
        }
        return $updates;
    }
}
