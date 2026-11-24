<?php
declare(strict_types=1);

require __DIR__ . '/../src/database.php';
require __DIR__ . '/../src/MembershipFeeSchedule.php';
require __DIR__ . '/../src/MembershipBilling.php';
require __DIR__ . '/../src/Members.php';

if (!preg_match('/^mysql:host=127\.0\.0\.1;port=\d+;dbname=gym_migration_test;charset=utf8mb4$/D', getenv('GYM_DB_DSN') ?: '')) exit(2);
$db = database();
$actor = '00000000-0000-4000-8000-000000000001';
$today = '2026-11-24';
$label = 'Schedule fixture ' . bin2hex(random_bytes(4));
$db->prepare("INSERT INTO pricing_items (kind,title,price,cadence) VALUES ('plan',?,'NPR 2,500.50','/month')")->execute([$label]);

function check(bool $result, string $description): void
{
    if (!$result) throw new RuntimeException($description);
}

function fixture(PDO $db, string $label, string $start, ?string $due, bool $active = true, bool $deleted = false): int
{
    $db->prepare("INSERT INTO members (member_id,full_name,phone,membership_type,membership_status,payment_status,
        start_date,payment_due_date,is_active,deleted_at) VALUES (?,?,?,?,'active','unpaid',?,?,?,?)")
        ->execute([bin2hex(random_bytes(8)), 'Schedule fixture', bin2hex(random_bytes(6)), $label, $start, $due,
            (int) $active, $deleted ? '2026-11-24' : null]);
    return (int) $db->lastInsertId();
}

function ledger(PDO $db, int $member): array
{
    $query = $db->prepare('SELECT * FROM membership_fees WHERE member_id = ? ORDER BY billing_month');
    $query->execute([$member]);
    return $query->fetchAll(PDO::FETCH_ASSOC);
}

$schedule = new MembershipFeeSchedule($db, $today);
$member = fixture($db, $label, '2026-08-26', '2026-08-28');
$plan = $schedule->member($member, 'preview');
check(ledger($db, $member) === [], 'Preview must not create charges');
check(array_column($plan['fees'], 1) === ['2083-05', '2083-06', '2083-07', '2083-08'], 'Bhadra through Mangsir');
check(array_column($plan['fees'], 5) === ['2026-08-28', '2026-09-28', '2026-10-29', '2026-11-28'], 'Exact BS due-day recurrence');
check(array_column($plan['fees'], 6) === ['overdue', 'overdue', 'overdue', 'unpaid'], 'Overdue and current statuses');
check($schedule->member($member, 'apply', $plan['token'])['created'] === 4, 'Apply reviewed charges');
try {
    $schedule->member($member, 'apply', $plan['token']);
    throw new RuntimeException('A stale preview must not apply again');
} catch (DomainException $error) {
    check($error->getMessage() === 'The preview changed. Review a new preview.', 'Replayed preview is rejected');
}
check((new MembershipFeeSchedule($db, $today))->member($member, 'run')['created'] === 0, 'Repeated run after service reconstruction');
$fees = ledger($db, $member);
check(array_column($fees, 'amount_minor') === array_fill(0, 4, 250050), 'Exact monthly plan price');
try {
    $db->prepare("INSERT INTO membership_fees (member_id,billing_month,billing_period_bs,due_date,amount_minor)
        VALUES (?,'2026-08-18','2083-05','2026-08-28',250050)")->execute([$member]);
    throw new RuntimeException('A duplicate BS period must be rejected even with a different AD date');
} catch (PDOException $error) {
    check($error->getCode() === '23000', 'Database rejects duplicate BS period');
}
$billing = new MembershipBilling($db);
$key = 'ed4d30a8-d4b4-4be0-9dfd-' . bin2hex(random_bytes(6));
$payment = ['memberId' => $member, 'feeIds' => [$fees[0]['id'], $fees[1]['id']], 'amountMinor' => 300000, 'paymentMethod' => 'cash'];
$first = $billing->pay($payment, $key, $actor);
check($first[0] === 201, 'Collect payment against generated periods');
check($billing->pay($payment, $key, $actor)[1]['invoice_id'] === $first[1]['invoice_id'], 'Payment retry returns original invoice');
$after = ledger($db, $member);
check(array_column($after,'status') === ['paid','partial','overdue','unpaid'], 'Paid, partial and untouched outstanding periods');
check($after[1]['paid_amount_minor'] === 49950, 'Partial balance preserved');
check((new MembershipFeeSchedule($db, '2026-12-20'))->member($member, 'run')['created'] === 1, 'A later run catches up after Poush starts');
check(ledger($db, $member)[1]['paid_amount_minor'] === 49950, 'Monthly catch-up never overwrites payments');
check((new MembershipFeeSchedule($db, '2026-12-21'))->member($member, 'run')['created'] === 0, 'Poush accrues once');
check($billing->cancel(['invoiceId' => $first[1]['invoice_id'], 'reason' => 'Fixture reversal'], $actor)[0] === 200, 'Generated fee payment can be reversed');
check(ledger($db, $member)[1]['paid_amount_minor'] === 0, 'Reversal restores the original balance');

$current = fixture($db, $label, '2026-11-17', '2026-11-17');
check(count($schedule->member($current, 'preview')['fees']) === 1, 'One charge in current BS month');
$old = fixture($db, $label, '2026-08-26', '2026-08-26');
$db->prepare("INSERT INTO membership_fees (member_id,billing_month,due_date,status,amount_minor)
    VALUES (?,'2026-08-01','2026-08-26','paid',250050)")->execute([$old]);
check($schedule->member($old, 'preview')['blocking'] !== null, 'Do not guess how to map an older ledger');
foreach ([[false, false], [true, true]] as [$active, $deleted]) {
    $id = fixture($db, $label, '2026-08-26', null, $active, $deleted);
    check($schedule->member($id, 'preview')['blocking'] !== null && ledger($db, $id) === [], 'Skip inactive or deleted members');
}
$year = fixture($db, $label, '2027-03-16', '2027-03-16');
$yearPlan = (new MembershipFeeSchedule($db, '2027-04-15'))->member($year, 'preview');
check(array_column($yearPlan['fees'], 1) === ['2083-12','2084-01'], 'BS year rollover');
check($yearPlan['fees'][0][2] === '2027-04-13', 'BS year-end cutoff');

echo "Membership fee schedule scenarios passed.\n";
