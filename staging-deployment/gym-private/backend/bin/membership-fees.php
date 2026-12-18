<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli' || ($argv[1] ?? '') !== 'run' || $argc !== 2) {
    fwrite(STDERR, "Usage: php membership-fees.php run\n");
    exit(2);
}
require __DIR__ . '/../src/database.php';
require __DIR__ . '/../src/MembershipFeeSchedule.php';

try {
    $db = database(getenv('GYM_CONFIG_FILE') ?: null);
    $schedule = new MembershipFeeSchedule($db);
    $ids = $db->query("SELECT id FROM members WHERE fee_schedule_start IS NOT NULL
        AND is_active = 1 AND deleted_at IS NULL AND membership_status = 'active' ORDER BY id")->fetchAll(PDO::FETCH_COLUMN);
    $created = $blocked = 0;
    foreach ($ids as $id) {
        $result = $schedule->member((int) $id, 'run');
        $created += $result['created'];
        $blocked += (int) ($result['blocking'] !== null);
    }
    echo json_encode(['members' => count($ids), 'created' => $created, 'blocked' => $blocked], JSON_THROW_ON_ERROR), PHP_EOL;
    exit($blocked ? 1 : 0);
} catch (Throwable) {
    fwrite(STDERR, "Membership fee generation failed. Review the private server logs and configuration.\n");
    exit(1);
}
