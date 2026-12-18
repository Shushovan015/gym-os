<?php
declare(strict_types=1);

final class MembershipFees
{
    public function __construct(private PDO $db)
    {
    }

    public function outstanding(mixed $page): array
    {
        $number = filter_var($page, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100000]]);
        if ($number === false) return [422, ['error' => 'Invalid fee page.']];
        $offset = ($number - 1) * 25;
        $query = $this->db->prepare("SELECT f.id, m.member_id, m.full_name, f.billing_month, f.billing_period_bs,
            f.due_date, f.amount_minor, f.paid_amount_minor, f.currency_code,
            CASE WHEN f.status = 'unpaid' AND f.due_date < ? THEN 'overdue' ELSE f.status END AS status
            FROM membership_fees f JOIN members m ON m.id = f.member_id
            WHERE m.deleted_at IS NULL AND f.status <> 'paid' AND f.amount_minor > f.paid_amount_minor
            ORDER BY f.due_date, f.id LIMIT 26 OFFSET $offset");
        $query->execute([(new DateTimeImmutable('today', new DateTimeZone('Asia/Kathmandu')))->format('Y-m-d')]);
        $fees = $query->fetchAll(PDO::FETCH_ASSOC);
        return [200, ['fees' => array_slice($fees, 0, 25), 'hasNext' => count($fees) > 25]];
    }

    public function status(mixed $member): array
    {
        $id = filter_var($member, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if ($id === false) {
            return [422, ['error' => 'Invalid member ID.']];
        }
        $enrolled = $this->db->prepare('SELECT fee_schedule_start FROM members WHERE id = ? AND fee_schedule_start IS NOT NULL');
        $enrolled->execute([$id]);
        if ($enrolled->fetchColumn() !== false) (new MembershipFeeSchedule($this->db))->member($id, 'run');
        $query = $this->db->prepare('SELECT f.*, s.currency_code AS default_currency
            FROM members m
            JOIN admin_settings s ON s.id = 1
            LEFT JOIN membership_fees f ON f.member_id = m.id
            WHERE m.id = ? ORDER BY f.billing_month, f.id');
        $query->execute([$id]);
        $first = $query->fetch(PDO::FETCH_ASSOC);
        if ($first === false) {
            return [404, ['error' => 'Member was not found.']];
        }
        $summary = [
            'total_due' => 0, 'total_paid' => 0, 'overdue_count' => 0, 'unpaid_count' => 0, 'partial_count' => 0,
            'paid_count' => 0, 'next_due_date' => null, 'next_due_amount' => null, 'next_due_month' => null,
            'currency_code' => $first['currency_code'] ?? $first['default_currency'],
        ];
        $paid = [];
        $outstanding = [];
        $fee = $first;
        while ($fee && $fee['id'] !== null) {
            unset($fee['default_currency']);
            foreach (['created_at', 'updated_at', 'paid_at'] as $field) {
                if ($fee[$field] !== null) {
                    $fee[$field] = str_replace(' ', 'T', $fee[$field]) . 'Z';
                }
            }
            $summary[$fee['status'] . '_count']++;
            $summary['total_paid'] += $fee['paid_amount_minor'];
            $fee['outstanding_minor'] = $fee['amount_minor'] - $fee['paid_amount_minor'];
            if ($fee['status'] === 'paid') {
                $paid[] = $fee;
            } else {
                $summary['total_due'] += $fee['outstanding_minor'];
                if ($summary['next_due_date'] === null || $fee['due_date'] < $summary['next_due_date']) {
                    $summary['next_due_date'] = $fee['due_date'];
                    $summary['next_due_month'] = $fee['billing_month'];
                    $summary['next_due_amount'] = $fee['outstanding_minor'];
                }
                $outstanding[] = $fee;
            }
            $fee = $query->fetch(PDO::FETCH_ASSOC);
        }
        return [200, [
            'has_outstanding' => $outstanding !== [],
            'outstanding_fees' => $outstanding ?: null,
            'paid_fees' => array_slice(array_reverse($paid), 0, 12) ?: null,
            'summary' => $summary,
        ]];
    }
}
