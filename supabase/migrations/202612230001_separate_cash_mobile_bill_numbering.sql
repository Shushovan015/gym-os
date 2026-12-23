-- Separate, independent bill-number sequences for Cash and Mobile Banking.
--
-- Behaviour preserved from the previous single-sequence design:
--   * Settings express the NEXT bill number to use for each sequence.
--   * The Billing screen preview (next_bill_number) consumes no number.
--   * Numbers are allocated in the database trigger under advisory locks,
--     so concurrent bill generation cannot receive the same number within
--     a sequence. A per-sequence unique index is the final guard.
--   * Historical invoice numbers are never rewritten.
--
-- Payment-method mapping: 'cash' uses the Cash sequence. Every other
-- method ('mobile_banking', 'bank_transfer', 'digital_wallet', 'card',
-- 'other') uses the Mobile Banking sequence, so existing non-cash methods
-- keep working and are reported with Mobile Banking.
--
-- The existing invoice_serial_seq becomes the Cash sequence and its current
-- effective next value is migrated into cash_bill_number (and kept in sync
-- with the legacy invoice_start_number column for backward compatibility).
-- The Mobile Banking sequence is initialised to the same next value, which
-- is above every historical numeric bill number, so no historical number is
-- reissued even before an admin configures a distinct starting number
-- (for example 5001) in Settings.

alter table public.admin_settings
  add column if not exists cash_bill_number bigint,
  add column if not exists mobile_banking_bill_number bigint;

alter table public.invoices
  add column if not exists bill_number_type text
    check (bill_number_type in ('cash', 'mobile_banking'));

create sequence if not exists public.mobile_banking_bill_seq
  as bigint minvalue 1 maxvalue 9007199254740991 no cycle;
revoke all on sequence public.mobile_banking_bill_seq from public, anon, authenticated;

-- Classify historical bills by their recorded payments so reports and the
-- per-sequence uniqueness rule can tell the sequences apart. Numbers
-- themselves are untouched. Bills with mixed or no payments stay
-- unclassified (null) and keep global uniqueness via a partial index below.
update public.invoices i
set bill_number_type = case
  when exists (select 1 from public.invoice_payments p
               where p.invoice_id = i.id and p.payment_method = 'cash')
       and not exists (select 1 from public.invoice_payments p
               where p.invoice_id = i.id and p.payment_method <> 'cash')
    then 'cash'
  when exists (select 1 from public.invoice_payments p
               where p.invoice_id = i.id and p.payment_method <> 'cash')
       and not exists (select 1 from public.invoice_payments p
               where p.invoice_id = i.id and p.payment_method = 'cash')
    then 'mobile_banking'
  else null
end
where i.bill_number_type is null and i.invoice_number is not null;

create or replace function public.bill_number_type_for_payment_method(p_payment_method text)
returns text
language sql immutable set search_path = public as $$
  select case when p_payment_method = 'cash' then 'cash' else 'mobile_banking' end
$$;
revoke all on function public.bill_number_type_for_payment_method(text) from public, anon, authenticated;

-- Settings trigger: validate and apply each sequence independently.
-- Changing one number never touches the other sequence.
create or replace function public.configure_invoice_start() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  seq_name text;
  seq_lock bigint;
  configured bigint;
  current_value bigint;
  allocated boolean;
  seq_next bigint;
  max_used bigint;
  bill_type text;
begin
  -- An upsert runs INSERT triggers before the UPDATE path. Validate on UPDATE.
  if tg_op = 'INSERT' and exists (select 1 from public.admin_settings where id = new.id) then
    return new;
  end if;

  -- Backward compatibility: a legacy client that only writes
  -- invoice_start_number is configuring the Cash sequence.
  if tg_op = 'UPDATE'
     and new.invoice_start_number is distinct from old.invoice_start_number
     and new.cash_bill_number is not distinct from old.cash_bill_number then
    new.cash_bill_number := new.invoice_start_number;
  end if;
  new.cash_bill_number := coalesce(new.cash_bill_number, new.invoice_start_number, 1);
  new.mobile_banking_bill_number := coalesce(new.mobile_banking_bill_number, new.cash_bill_number);
  new.invoice_start_number := new.cash_bill_number;

  foreach bill_type in array array['cash', 'mobile_banking'] loop
    if tg_op = 'INSERT'
       or (bill_type = 'cash' and new.cash_bill_number is distinct from old.cash_bill_number)
       or (bill_type = 'mobile_banking'
           and new.mobile_banking_bill_number is distinct from old.mobile_banking_bill_number) then
      if bill_type = 'cash' then
        seq_name := 'public.invoice_serial_seq'; seq_lock := 70921001;
        configured := new.cash_bill_number;
      else
        seq_name := 'public.mobile_banking_bill_seq'; seq_lock := 70921002;
        configured := new.mobile_banking_bill_number;
      end if;
      if configured < 1 or configured >= 9007199254740991 then
        raise exception 'Enter a valid % bill number',
          case when bill_type = 'cash' then 'Cash' else 'Mobile Banking' end;
      end if;
      perform pg_advisory_xact_lock(seq_lock);
      execute format('select last_value, is_called from %s', seq_name)
        into current_value, allocated;
      seq_next := case when allocated then current_value + 1 else current_value end;
      select coalesce(max(
        case when btrim(invoice_number) ~ '^[0-9]+$' then invoice_number::numeric end
      ), 0) into max_used
      from public.invoices
      where bill_number_type = bill_type or bill_number_type is null;
      if configured <= max_used then
        raise exception '% bill number % has already been issued. The next available number is %.',
          case when bill_type = 'cash' then 'Cash' else 'Mobile Banking' end,
          configured, greatest(max_used + 1, seq_next);
      end if;
      if configured < seq_next then
        raise exception '% bill number % has already been issued. The next available number is %.',
          case when bill_type = 'cash' then 'Cash' else 'Mobile Banking' end,
          configured, seq_next;
      end if;
      perform setval(seq_name, configured, false);
    end if;
  end loop;
  return new;
end $$;

-- Read-only preview per payment method: opening, cancelling, refreshing or
-- switching payment method in the form consumes no number.
drop function if exists public.next_bill_number();
create function public.next_bill_number(p_payment_method text default 'cash') returns text
language plpgsql security definer set search_path = public as $$
declare
  bill_type text := public.bill_number_type_for_payment_method(coalesce(p_payment_method, 'cash'));
  candidate bigint;
  allocated boolean;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if bill_type = 'cash' then
    select last_value, is_called into candidate, allocated from public.invoice_serial_seq;
  else
    select last_value, is_called into candidate, allocated from public.mobile_banking_bill_seq;
  end if;
  if allocated then candidate := candidate + 1; end if;
  loop
    if candidate > 9007199254740991 then raise exception 'Bill number range exhausted'; end if;
    exit when not exists (
      select 1 from public.invoices
      where (bill_number_type = bill_type or bill_number_type is null)
        and case when btrim(invoice_number) ~ '^[0-9]+$'
                 then invoice_number::numeric end = candidate
    );
    candidate := candidate + 1;
  end loop;
  return candidate::text;
end $$;
revoke all on function public.next_bill_number(text) from public, anon;
grant execute on function public.next_bill_number(text) to authenticated, service_role;

-- Allocation trigger. The invoice row carries bill_number_type (set by the
-- Billing screen / membership-fee RPC from the selected payment method;
-- direct inserts default to Cash, preserving the old single-sequence path).
-- Allocation happens under a per-sequence advisory lock inside the same
-- transaction that creates the bill, and the unique indexes below reject
-- any duplicate within a sequence even if locking were bypassed.
create or replace function public.assign_invoice_number() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  candidate bigint;
  next_available bigint;
  allocated boolean;
  supplied text;
  bill_type text;
  seq_name text;
begin
  if tg_op = 'DELETE' then
    if old.invoice_number is not null then
      raise exception 'Numbered invoices must be cancelled, not deleted';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.invoice_number is not null then
    if new.invoice_number is distinct from old.invoice_number
       or new.bill_number_type is distinct from old.bill_number_type
       or (old.invoice_status <> 'draft' and new.invoice_status = 'draft') then
      raise exception 'Issued invoice numbers are permanent';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.invoice_status <> 'issued' and new.invoice_number is null then
    return new;
  end if;

  bill_type := coalesce(new.bill_number_type, 'cash');
  if bill_type not in ('cash', 'mobile_banking') then
    raise exception 'Invalid bill number type';
  end if;
  seq_name := case when bill_type = 'cash'
                   then 'public.invoice_serial_seq'
                   else 'public.mobile_banking_bill_seq' end;

  perform pg_advisory_xact_lock(20260922, 2);
  perform pg_advisory_xact_lock(case when bill_type = 'cash' then 70921001 else 70921002 end);

  supplied := nullif(btrim(new.invoice_number), '');
  if supplied is null then
    loop
      candidate := nextval(seq_name);
      exit when not exists (
        select 1 from public.invoices
        where (bill_number_type = bill_type or bill_number_type is null)
          and case when btrim(invoice_number) ~ '^[0-9]+$'
                   then invoice_number::numeric end = candidate
      );
    end loop;
  else
    if supplied !~ '^[0-9]{1,16}$' then
      raise exception 'Bill number must be a positive whole number';
    end if;
    candidate := supplied::bigint;
    if candidate < 1 or candidate > 9007199254740991 then
      raise exception 'Bill number is outside the supported range';
    end if;
    if exists (
      select 1 from public.invoices
      where (bill_number_type = bill_type or bill_number_type is null)
        and case when btrim(invoice_number) ~ '^[0-9]+$'
                 then invoice_number::numeric end = candidate
    ) then
      raise exception 'This bill number is already used' using errcode = '23505';
    end if;
    execute format('select last_value, is_called from %s', seq_name)
      into next_available, allocated;
    if allocated then next_available := next_available + 1; end if;
    if candidate < next_available then
      raise exception 'Bill number must be at least %; choose Use next number to refresh',
        next_available;
    end if;
    perform setval(seq_name, candidate, true);
  end if;

  new.invoice_number := candidate::text;
  new.bill_number_type := bill_type;

  -- Keep Settings showing the true next number for this sequence only.
  if candidate < 9007199254740991 then
    if bill_type = 'cash' then
      update public.admin_settings
      set cash_bill_number = candidate + 1, invoice_start_number = candidate + 1
      where id = 1;
    else
      update public.admin_settings
      set mobile_banking_bill_number = candidate + 1
      where id = 1;
    end if;
  end if;
  return new;
end $$;

-- Backfill settings from the effective current sequence state and initialise
-- the Mobile Banking sequence safely (see header). Runs under both locks so
-- no bill can be allocated halfway through the migration.
do $$
declare
  current_value bigint;
  allocated boolean;
  cash_next bigint;
  max_used bigint;
begin
  perform pg_advisory_xact_lock(70921001);
  perform pg_advisory_xact_lock(70921002);
  select last_value, is_called into current_value, allocated from public.invoice_serial_seq;
  cash_next := case when allocated then current_value + 1 else current_value end;
  select coalesce(max(
    case when btrim(invoice_number) ~ '^[0-9]+$' then invoice_number::numeric end
  ), 0) into max_used from public.invoices;
  cash_next := greatest(cash_next, max_used + 1,
    coalesce((select invoice_start_number from public.admin_settings where id = 1), 1));
  if cash_next >= 9007199254740991 then raise exception 'Bill number range exhausted'; end if;
  perform setval('public.invoice_serial_seq', cash_next, false);
  perform setval('public.mobile_banking_bill_seq', cash_next, false);
  update public.admin_settings
  set cash_bill_number = cash_next,
      mobile_banking_bill_number = cash_next,
      invoice_start_number = cash_next
  where id = 1;
end $$;

alter table public.admin_settings
  alter column cash_bill_number set default 1,
  alter column cash_bill_number set not null,
  alter column mobile_banking_bill_number set default 1,
  alter column mobile_banking_bill_number set not null,
  add constraint admin_settings_cash_bill_number_check
    check (cash_bill_number between 1 and 9007199254740991),
  add constraint admin_settings_mobile_banking_bill_number_check
    check (mobile_banking_bill_number between 1 and 9007199254740991);

-- Replace global invoice-number uniqueness with per-sequence uniqueness.
-- Unclassified historical bills keep global uniqueness among themselves and
-- are also skipped by both sequences during allocation (see trigger).
alter table public.invoices drop constraint if exists invoices_invoice_number_key;
create unique index if not exists invoices_bill_number_per_sequence_key
  on public.invoices (bill_number_type, invoice_number)
  where bill_number_type is not null and invoice_number is not null;
create unique index if not exists invoices_unclassified_bill_number_key
  on public.invoices (invoice_number)
  where bill_number_type is null and invoice_number is not null;

-- Allow the explicit Mobile Banking payment method alongside the existing
-- methods, which remain valid for historical records and reporting.
alter table public.invoice_payments
  drop constraint if exists invoice_payments_payment_method_check;
alter table public.invoice_payments
  add constraint invoice_payments_payment_method_check
  check (payment_method = any (array[
    'cash', 'mobile_banking', 'card', 'bank_transfer', 'digital_wallet', 'other'
  ]::text[]));

-- RPC updates: allow 'mobile_banking' and stamp the bill-number sequence
-- from the selected payment method. Bodies are otherwise unchanged from
-- their latest definitions.

CREATE OR REPLACE FUNCTION "public"."finalize_invoice"("p_invoice_id" bigint, "p_payment_amount_minor" bigint DEFAULT 0, "p_payment_method" "text" DEFAULT 'cash'::"text", "p_payment_reference" "text" DEFAULT NULL::"text") RETURNS "public"."invoices"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare v_invoice public.invoices; v_item record; v_variant public.inventory_product_variants; v_subtotal bigint; v_tax bigint; v_total bigint; v_seq bigint; v_prefix text; v_allow_negative boolean; v_last_item_id bigint;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  perform pg_advisory_xact_lock(20260922,2);
  select * into v_invoice from public.invoices where id=p_invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if v_invoice.invoice_status <> 'draft' then raise exception 'Only draft invoices can be issued'; end if;
  select coalesce(sum(round(quantity * unit_price_minor)),0)::bigint into v_subtotal from public.invoice_items where invoice_id=p_invoice_id;
  if not exists(select 1 from public.invoice_items where invoice_id=p_invoice_id) then raise exception 'Invoice must contain at least one item'; end if;
  if v_invoice.discount_minor > v_subtotal then raise exception 'Discount exceeds invoice subtotal'; end if;
  v_tax := case when v_invoice.tax_enabled then round(((v_subtotal-v_invoice.discount_minor)::numeric*v_invoice.tax_rate_basis_points)/10000)::bigint else 0 end;
  v_total := v_subtotal - v_invoice.discount_minor + v_tax;
  if v_total < 0 then raise exception 'Discount exceeds invoice subtotal'; end if;
  if p_payment_amount_minor < 0 or p_payment_amount_minor > v_total then raise exception 'Invalid payment amount'; end if;
  select invoice_prefix,allow_negative_stock into v_prefix,v_allow_negative from public.admin_settings where id=1;
  for v_item in select * from public.invoice_items where invoice_id=p_invoice_id and item_type='product' order by variant_id loop
    select * into v_variant from public.inventory_product_variants where id=v_item.variant_id for update;
    if not found or not v_variant.is_active then raise exception 'Product variant is unavailable'; end if;
    if not coalesce(v_allow_negative,false) and v_variant.current_quantity < v_item.quantity then raise exception 'Insufficient stock for %',v_item.description; end if;
    update public.inventory_product_variants set current_quantity=current_quantity-v_item.quantity where id=v_item.variant_id;
    insert into public.stock_movements(variant_id,movement_type,quantity_delta,previous_quantity,resulting_quantity,invoice_id,reference)
    values(v_item.variant_id,'sale',-v_item.quantity,v_variant.current_quantity,v_variant.current_quantity-v_item.quantity,p_invoice_id,'Invoice sale');
  end loop;
  update public.invoice_items set tax_minor=0,line_total_minor=round(quantity*unit_price_minor)::bigint-discount_minor where invoice_id=p_invoice_id;
  select id into v_last_item_id from public.invoice_items where invoice_id=p_invoice_id order by sort_order desc,id desc limit 1;
  update public.invoice_items set tax_minor=v_tax,line_total_minor=line_total_minor+v_tax where id=v_last_item_id;
  update public.invoices set invoice_status='issued',subtotal_minor=v_subtotal,tax_minor=v_tax,total_minor=v_total,balance_minor=v_total,inventory_applied_at=now(),updated_by=auth.uid() where id=p_invoice_id;
  if p_payment_amount_minor > 0 then
    if p_payment_method not in ('cash','mobile_banking','card','bank_transfer','digital_wallet','other') then raise exception 'Invalid payment method'; end if;
    insert into public.invoice_payments(invoice_id,amount_minor,payment_method,reference) values(p_invoice_id,p_payment_amount_minor,p_payment_method,p_payment_reference);
  end if;
  perform public.recalculate_invoice_payment_state(p_invoice_id);
  update public.members m set payment_status=case when i.payment_status='paid' then 'paid' else 'unpaid' end,payment_due_date=case when i.payment_status='paid' then null else i.due_date end
  from public.invoices i where i.id=p_invoice_id and i.member_ref=m.id and exists(select 1 from public.invoice_items x where x.invoice_id=i.id and x.item_type='membership');
  select * into v_invoice from public.invoices where id=p_invoice_id; return v_invoice;
end $$;

CREATE OR REPLACE FUNCTION "public"."record_invoice_payment"("p_invoice_id" bigint, "p_amount_minor" bigint, "p_payment_method" "text", "p_payment_date" "date" DEFAULT NULL::"date", "p_reference" "text" DEFAULT NULL::"text", "p_notes" "text" DEFAULT NULL::"text") RETURNS "public"."invoice_payments"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare v_invoice public.invoices; v_payment public.invoice_payments;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  select * into v_invoice from public.invoices where id=p_invoice_id for update;
  if not found or v_invoice.invoice_status<>'issued' then raise exception 'Only issued invoices can receive payments'; end if;
  if p_amount_minor<=0 or p_amount_minor>v_invoice.balance_minor then raise exception 'Payment exceeds outstanding balance'; end if;
  if p_payment_method not in ('cash','mobile_banking','card','bank_transfer','digital_wallet','other') then raise exception 'Invalid payment method'; end if;
  insert into public.invoice_payments(invoice_id,amount_minor,payment_method,payment_date,reference,notes)
  values(p_invoice_id,p_amount_minor,p_payment_method,coalesce(p_payment_date,(timezone('Asia/Kathmandu',now()))::date),p_reference,p_notes) returning * into v_payment;
  perform public.recalculate_invoice_payment_state(p_invoice_id);
  update public.members m set payment_status=case when i.payment_status='paid' then 'paid' else 'unpaid' end,payment_due_date=case when i.payment_status='paid' then null else i.due_date end
  from public.invoices i where i.id=p_invoice_id and i.member_ref=m.id and exists(select 1 from public.invoice_items x where x.invoice_id=i.id and x.item_type='membership');
  return v_payment;
end $$;

CREATE OR REPLACE FUNCTION public.record_membership_fee_payment_multi(
    p_fee_ids bigint[],
    p_payment_method text,
    p_payment_date date DEFAULT NULL,
    p_reference text DEFAULT NULL,
    p_notes text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_fees RECORD;
    v_fee_ids bigint[];
    v_total_amount bigint := 0;
    v_total_paid bigint := 0;
    v_invoice_id bigint;
    v_member_id bigint;
    v_last_paid_due_date date;
    v_billing_months text[] := '{}';
    v_fee_data jsonb[] := '{}';
    v_settings RECORD;
    v_today date := public.get_nepal_today_ad();
    v_number text;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    IF p_fee_ids IS NULL OR array_length(p_fee_ids, 1) = 0 THEN
        RAISE EXCEPTION 'No fee periods selected';
    END IF;

    IF p_payment_method NOT IN ('cash','mobile_banking','card','bank_transfer','digital_wallet','other') THEN
        RAISE EXCEPTION 'Invalid payment method';
    END IF;

    -- Get admin settings for tax
    SELECT * INTO v_settings FROM public.admin_settings WHERE id = 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Admin settings not found';
    END IF;

    -- Get and lock the selected fees, verify they belong to same member and are unpaid/partial
    FOR v_fees IN
        SELECT mf.*, m.member_id, m.full_name, m.phone, m.email
        FROM public.membership_fees mf
        JOIN public.members m ON m.id = mf.member_id
        WHERE mf.id = ANY(p_fee_ids)
        FOR UPDATE
    LOOP
        IF v_member_id IS NULL THEN
            v_member_id := v_fees.member_id;
        ELSIF v_member_id != v_fees.member_id THEN
            RAISE EXCEPTION 'All selected fees must belong to the same member';
        END IF;

        IF v_fees.status NOT IN ('unpaid', 'overdue', 'partial') THEN
            RAISE EXCEPTION 'Fee for % is already paid and cannot be selected again', to_char(v_fees.billing_month, 'Month YYYY');
        END IF;

        v_total_amount := v_total_amount + (v_fees.amount_minor - v_fees.paid_amount_minor);
        v_fee_ids := v_fee_ids || v_fees.id;
        v_billing_months := v_billing_months || to_char(v_fees.billing_month, 'Month YYYY');

        -- Track the latest paid fee's due_date (not billing_month) to preserve the day
        IF v_last_paid_due_date IS NULL OR v_fees.due_date > v_last_paid_due_date THEN
            v_last_paid_due_date := v_fees.due_date;
        END IF;

        -- Build fee data for invoice description
        v_fee_data := v_fee_data || jsonb_build_object(
            'fee_id', v_fees.id,
            'billing_month', v_fees.billing_month,
            'amount_minor', v_fees.amount_minor,
            'paid_amount_minor', v_fees.paid_amount_minor,
            'outstanding_minor', v_fees.amount_minor - v_fees.paid_amount_minor
        );
    END LOOP;

    IF v_total_amount <= 0 THEN
        RAISE EXCEPTION 'No outstanding amount to pay';
    END IF;

    -- Create the invoice WITHOUT invoice_number (let trigger assign it)
    INSERT INTO public.invoices (
        bill_number_type,
        member_ref,
        customer_name,
        customer_phone,
        customer_email,
        billing_date,
        due_date,
        currency_code,
        discount_minor,
        tax_enabled,
        tax_label,
        tax_rate_basis_points,
        notes
    ) VALUES (
        public.bill_number_type_for_payment_method(p_payment_method),
        v_member_id,
        (SELECT full_name FROM public.members WHERE id = v_member_id),
        (SELECT phone FROM public.members WHERE id = v_member_id),
        (SELECT email FROM public.members WHERE id = v_member_id),
        v_today,
        v_today,
        v_settings.currency_code,
        0,
        v_settings.tax_enabled,
        v_settings.tax_label,
        v_settings.tax_rate_basis_points,
        p_notes
    ) RETURNING id, invoice_number INTO v_invoice_id, v_number;

    -- Create invoice items for each fee period
    FOR v_fees IN
        SELECT * FROM public.membership_fees WHERE id = ANY(p_fee_ids) ORDER BY billing_month
    LOOP
        INSERT INTO public.invoice_items (
            invoice_id,
            item_type,
            customer_type,
            product_id,
            variant_id,
            description,
            quantity,
            unit_price_minor,
            discount_minor,
            tax_minor,
            line_total_minor,
            sort_order
        ) VALUES (
            v_invoice_id,
            'membership',
            NULL,
            NULL,
            NULL,
            to_char(v_fees.billing_month, 'Month YYYY') || ' Membership Fee',
            1,
            v_fees.amount_minor - v_fees.paid_amount_minor,
            0,
            0,
            v_fees.amount_minor - v_fees.paid_amount_minor,
            0
        );
    END LOOP;

    -- Add tax to last item if tax enabled
    IF v_settings.tax_enabled AND v_settings.tax_rate_basis_points > 0 THEN
        UPDATE public.invoice_items
        SET tax_minor = round((v_total_amount::numeric * v_settings.tax_rate_basis_points) / 10000)::bigint,
            line_total_minor = line_total_minor + round((v_total_amount::numeric * v_settings.tax_rate_basis_points) / 10000)::bigint
        WHERE id = (
            SELECT id FROM public.invoice_items
            WHERE invoice_id = v_invoice_id
            ORDER BY sort_order DESC
            LIMIT 1
        );
        v_total_amount := v_total_amount + round((v_total_amount::numeric * v_settings.tax_rate_basis_points) / 10000)::bigint;
    END IF;

    -- Update invoice totals
    UPDATE public.invoices
    SET subtotal_minor = v_total_amount - CASE WHEN v_settings.tax_enabled THEN round((v_total_amount::numeric * v_settings.tax_rate_basis_points) / 10000)::bigint ELSE 0 END,
        tax_minor = CASE WHEN v_settings.tax_enabled THEN round((v_total_amount::numeric * v_settings.tax_rate_basis_points) / 10000)::bigint ELSE 0 END,
        total_minor = v_total_amount,
        balance_minor = v_total_amount
    WHERE id = v_invoice_id;

    -- Mark selected fees as paid
    UPDATE public.membership_fees
    SET paid_amount_minor = amount_minor,
        status = 'paid',
        paid_at = now(),
        paid_by = auth.uid(),
        invoice_id = v_invoice_id,
        updated_at = now()
    WHERE id = ANY(p_fee_ids);

    -- Record the payment
    INSERT INTO public.invoice_payments (
        invoice_id,
        amount_minor,
        payment_method,
        payment_date,
        reference,
        notes
    ) VALUES (
        v_invoice_id,
        v_total_amount,
        p_payment_method,
        COALESCE(p_payment_date, v_today),
        p_reference,
        p_notes
    );

    -- Update invoice as issued
    UPDATE public.invoices
    SET invoice_status = 'issued',
        payment_status = 'paid',
        paid_minor = v_total_amount,
        balance_minor = 0,
        inventory_applied_at = now(),
        updated_by = auth.uid()
    WHERE id = v_invoice_id;

    -- Update member's payment_due_date to next month after last paid fee's due_date
    -- This preserves the exact day (e.g., if due_date was 24th, next due_date will be 24th of next month)
    UPDATE public.members
    SET payment_due_date = public.add_months_preserving_day(v_last_paid_due_date, 1),
        payment_status = CASE
            WHEN EXISTS (
                SELECT 1 FROM public.membership_fees
                WHERE member_id = v_member_id AND status IN ('unpaid', 'overdue', 'partial')
            ) THEN 'unpaid'
            ELSE 'paid'
        END,
        updated_at = now()
    WHERE id = v_member_id;

    RETURN jsonb_build_object(
        'invoice_id', v_invoice_id,
        'invoice_number', v_number,
        'total_amount_minor', v_total_amount,
        'paid_months', v_billing_months,
        'next_due_date', public.add_months_preserving_day(v_last_paid_due_date, 1),
        'member_id', v_member_id
    );
END $$;
