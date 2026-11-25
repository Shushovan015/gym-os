<?php
declare(strict_types=1);

final class ApiInput
{
    public static function phone(mixed $value): bool
    {
        if (!is_string($value) || strlen($value) > 32 || !preg_match('/^\+?[0-9][0-9 ()-]*[0-9]$/D', $value)) {
            return false;
        }
        $digits = preg_match_all('/[0-9]/', $value);
        return $digits >= 3 && $digits <= 20;
    }
}
