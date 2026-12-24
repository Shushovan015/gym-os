<?php
declare(strict_types=1);

final class InvoiceNumbers
{
    public const METHODS = ['cash', 'mobile_banking', 'card', 'bank_transfer', 'digital_wallet', 'other'];

    public static function typeForMethod(string $method): string
    {
        return $method === 'cash' ? 'cash' : 'mobile_banking';
    }

    public static function settingsField(string $type): string
    {
        return $type === 'cash' ? 'cash_bill_number' : 'mobile_banking_bill_number';
    }

    public static function preview(PDO $db, string $method): string
    {
        $type = self::typeForMethod($method);
        $settings = $db->query('SELECT cash_bill_number, mobile_banking_bill_number FROM admin_settings WHERE id = 1')
            ->fetch(PDO::FETCH_ASSOC);
        if (!$settings) {
            throw new RuntimeException('Billing settings are missing.');
        }
        return (string) self::nextAvailable($db, $type, (int) $settings[self::settingsField($type)], false);
    }

    public static function allocate(PDO $db, string $method, int $minimum): string
    {
        $type = self::typeForMethod($method);
        $candidate = self::nextAvailable($db, $type, $minimum, true);
        $db->prepare('UPDATE invoice_number_sequences SET next_number = ? WHERE bill_number_type = ?')
            ->execute([$candidate + 1, $type]);
        return (string) $candidate;
    }

    private static function nextAvailable(PDO $db, string $type, int $minimum, bool $lock): int
    {
        $query = $db->prepare('SELECT next_number FROM invoice_number_sequences WHERE bill_number_type = ?' . ($lock ? ' FOR UPDATE' : ''));
        $query->execute([$type]);
        $next = $query->fetchColumn();
        if ($next === false) {
            throw new RuntimeException('Invoice numbering is not initialized.');
        }
        $exists = $db->prepare('SELECT id FROM invoices WHERE invoice_number = ?
            AND (bill_number_type = ? OR bill_number_type IS NULL)');
        for ($candidate = max((int) $next, $minimum); $candidate <= 9007199254740991; $candidate++) {
            $exists->execute([(string) $candidate, $type]);
            if ($exists->fetchColumn() === false) {
                return $candidate;
            }
        }
        throw new DomainException('Invoice numbers are exhausted.');
    }
}
