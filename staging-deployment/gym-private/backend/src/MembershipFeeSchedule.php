<?php
declare(strict_types=1);

final class MembershipFeeSchedule
{
    private const MONTHS = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashoj',
        'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
    private array $periods = [];
    private array $starts = [];
    private string $today;

    public function __construct(private PDO $db, ?string $date = null)
    {
        $this->today = $date ?? (new DateTimeImmutable('today', new DateTimeZone('Asia/Kathmandu')))->format('Y-m-d');
        $calendar = json_decode(file_get_contents(__DIR__ . '/bs-month-starts.json'), true, flags: JSON_THROW_ON_ERROR);
        foreach ($calendar as $year => $starts) {
            foreach ($starts as $month => $start) {
                $this->starts[] = $start;
                $this->periods[] = sprintf('%d-%02d', $year, $month + 1);
            }
        }
    }

    public static function label(string $period): string
    {
        return self::MONTHS[(int) substr($period, 5) - 1] . ' ' . substr($period, 0, 4);
    }

    private function index(string $date): ?int
    {
        $low = 0;
        $high = count($this->starts) - 1;
        while ($low <= $high) {
            $middle = intdiv($low + $high, 2);
            if ($this->starts[$middle] <= $date) $low = $middle + 1;
            else $high = $middle - 1;
        }
        return $high >= 0 && isset($this->starts[$high + 1]) ? $high : null;
    }

    private static function date(string $value): DateTimeImmutable
    {
        return new DateTimeImmutable($value, new DateTimeZone('UTC'));
    }

    private function dueIn(int $period, int $day): ?string
    {
        if (!isset($this->starts[$period], $this->starts[$period + 1])) return null;
        $start = self::date($this->starts[$period]);
        $days = (int) $start->diff(self::date($this->starts[$period + 1]))->days;
        return $start->modify('+' . min($day, $days - 1) . ' days')->format('Y-m-d');
    }

    public function nextDue(string $start, string $anchor, string $lastPeriod, ?string $end): ?string
    {
        $first = $this->index($start);
        $duePeriod = $this->index($anchor);
        $last = array_search($lastPeriod, $this->periods, true);
        if ($first === null || $duePeriod === null || $last === false || !isset($this->starts[$last + 1])
            || ($end !== null && $this->starts[$last + 1] > $end)) return null;
        $day = (int) self::date($this->starts[$duePeriod])->diff(self::date($anchor))->days;
        return $this->dueIn($duePeriod + $last + 1 - $first, $day);
    }

    private function pricing(string $name): ?array
    {
        $query = $this->db->prepare("SELECT p.price, p.cadence, s.currency_code, s.currency_minor_unit
            FROM pricing_items p CROSS JOIN admin_settings s
            WHERE p.kind = 'plan' AND p.is_active = 1 AND s.id = 1 AND LOWER(TRIM(p.title)) = LOWER(TRIM(?)) LIMIT 2");
        $query->execute([$name]);
        $matches = $query->fetchAll(PDO::FETCH_ASSOC);
        if (count($matches) !== 1) return null;
        $plan = $matches[0];
        if (!preg_match('~^(?:/\s*month|monthly|per\s+month|1\s+month)$~iD', trim($plan['cadence']))) return null;
        $currency = $plan['currency_code'];
        $prefix = preg_quote($currency, '~') . ($currency === 'NPR' ? '|Rs\.?|रु\.?|₨' : '');
        if (!preg_match('~^(?:(?:' . $prefix . ')\s*)?(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$~iuD', trim($plan['price']), $parts)) {
            return null;
        }
        $digits = (int) $plan['currency_minor_unit'];
        $fraction = $parts[2] ?? '';
        if ($digits < 0 || $digits > 4 || strlen($fraction) > $digits) return null;
        $amount = ltrim(str_replace(',', '', $parts[1]) . str_pad($fraction, $digits, '0'), '0');
        if ($amount === '' || strlen($amount) > 15) return null;
        return [(int) $amount, $currency];
    }

    public function preview(array $member, bool $enroll = false): array
    {
        $start = $member['fee_schedule_start'] ?? ($enroll ? $member['start_date'] : null);
        $due = $member['fee_schedule_due'] ?? ($enroll ? ($member['payment_due_date'] ?? $start) : null);
        $result = ['blocking' => null, 'start' => $start, 'due' => $due, 'fees' => []];
        if (!$member['is_active'] || $member['deleted_at'] !== null || $member['membership_status'] !== 'active') {
            return array_replace($result, ['blocking' => 'The member must have an active membership.']);
        }
        if ($start === null || $due === null || $due < $start) {
            return array_replace($result, ['blocking' => 'A valid start date and initial due date are required.']);
        }
        if ($enroll && $member['fee_schedule_start'] === null) {
            $evidence = $this->db->prepare("SELECT EXISTS(SELECT 1 FROM membership_fees WHERE member_id = ?)
                OR EXISTS(SELECT 1 FROM invoices WHERE member_ref = ?)");
            $evidence->execute([$member['id'], $member['id']]);
            if ($member['payment_status'] !== 'unpaid' || (int) $evidence->fetchColumn()) {
                return array_replace($result, ['blocking' => 'Existing payment or ledger evidence needs manual review before enrollment.']);
            }
        }
        $pricing = $this->pricing($member['membership_type']);
        if (!$pricing) return array_replace($result, ['blocking' => 'Choose a unique active monthly plan with a positive price in Website Studio → Pricing.']);
        $last = min($this->today, $member['end_date'] ?? $this->today);
        if ($last < $start) return $result;
        [$first, $end, $duePeriod] = [$this->index($start), $this->index($last), $this->index($due)];
        if ($first === null || $end === null || $duePeriod === null) {
            return array_replace($result, ['blocking' => 'The date range is outside the supported billing calendar.']);
        }
        $existing = $this->db->prepare('SELECT billing_month, billing_period_bs FROM membership_fees WHERE member_id = ?');
        $existing->execute([$member['id']]);
        $used = [];
        foreach ($existing->fetchAll(PDO::FETCH_ASSOC) as $fee) {
            if ($fee['billing_period_bs'] === null) {
                return array_replace($result, ['blocking' => 'Existing fee periods need manual review before BS charges can be generated.']);
            }
            $used[$fee['billing_period_bs']] = true;
        }
        $day = (int) self::date($this->starts[$duePeriod])->diff(self::date($due))->days;
        for ($index = $first; $index <= $end; $index++) {
            $period = $this->periods[$index];
            if (isset($used[$period])) continue;
            $date = $this->dueIn($duePeriod + $index - $first, $day);
            if ($date === null) {
                return array_replace($result, ['blocking' => 'A due date falls outside the supported billing calendar.', 'fees' => []]);
            }
            $result['fees'][] = [$this->starts[$index], $period,
                self::date($this->starts[$index + 1])->modify('-1 day')->format('Y-m-d'),
                $pricing[0], $pricing[1], $date, $date < $this->today ? 'overdue' : 'unpaid'];
        }
        return $result;
    }

    public function apply(array $member, array $plan, bool $enroll): int
    {
        if ($plan['blocking'] !== null) return 0;
        if ($enroll) {
            $this->db->prepare('UPDATE members SET fee_schedule_start = ?, fee_schedule_due = ? WHERE id = ?')
                ->execute([$plan['start'], $plan['due'], $member['id']]);
        }
        $insert = $this->db->prepare('INSERT INTO membership_fees
            (member_id,billing_month,billing_period_bs,billing_period_end,amount_minor,currency_code,due_date,status)
            VALUES (?,?,?,?,?,?,?,?)');
        foreach ($plan['fees'] as $fee) $insert->execute([$member['id'], ...$fee]);
        if ($plan['fees'] !== []) {
            $this->db->prepare("UPDATE members SET payment_due_date = (SELECT MIN(due_date) FROM membership_fees
                WHERE member_id = ? AND status <> 'paid' AND amount_minor > paid_amount_minor),
                payment_status = IF(payment_due_date < ?, 'overdue', 'unpaid') WHERE id = ?")
                ->execute([$member['id'], $this->today, $member['id']]);
        }
        return count($plan['fees']);
    }

    public function member(int $id, string $mode, ?string $expected = null, ?string $actor = null): array
    {
        $this->db->beginTransaction();
        try {
            $query = $this->db->prepare('SELECT * FROM members WHERE id = ? FOR UPDATE');
            $query->execute([$id]);
            $member = $query->fetch(PDO::FETCH_ASSOC);
            if (!$member) throw new DomainException('Member not found.');
            $plan = $this->preview($member, $mode !== 'run');
            $plan['token'] = hash('sha256', json_encode([$id, $plan], JSON_THROW_ON_ERROR));
            if ($mode === 'apply' && ($expected === null || !hash_equals($plan['token'], $expected))) {
                throw new DomainException('The preview changed. Review a new preview.');
            }
            if ($mode !== 'preview') {
                $plan['created'] = $this->apply($member, $plan, $mode === 'apply');
                $this->db->prepare("UPDATE membership_fees SET status = 'overdue'
                    WHERE member_id = ? AND billing_period_bs IS NOT NULL AND status = 'unpaid' AND due_date < ?")
                    ->execute([$id, $this->today]);
            }
            if ($mode === 'apply' && $actor !== null && $plan['blocking'] === null) {
                audit($this->db, 'membership.fee_schedule.apply', $actor);
            }
            $this->db->commit();
            return $plan;
        } catch (Throwable $error) {
            $this->db->rollBack();
            throw $error;
        }
    }
}
