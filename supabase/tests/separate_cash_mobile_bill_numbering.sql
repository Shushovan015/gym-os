-- Use a disposable schema clone with all migrations applied. Never production.
-- Verifies independent Cash / Mobile Banking bill-number sequences.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() not like 'gym_bill_number_test_%' then raise exception 'Disposable test database required'; end if;
end $$;
insert into auth.users(id,email) values('00000000-0000-4000-8000-000000000924','bill-number-test@example.invalid') on conflict(id) do nothing;
insert into public.profiles(id,role) values('00000000-0000-4000-8000-000000000924','admin') on conflict(id) do update set role='admin';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000924',false);
insert into public.admin_settings(id) select 1 where not exists(select 1 from public.admin_settings where id=1);

do $$
declare
  bill public.invoices;
  rejected boolean;
  cash_next bigint;
  mobile_next bigint;
begin
  -- Configure independent starting numbers.
  update public.admin_settings
  set cash_bill_number = 1001, mobile_banking_bill_number = 5001
  where id = 1;

  -- Previews are read-only and sequence-specific.
  if public.next_bill_number('cash') <> '1001'
     or public.next_bill_number('mobile_banking') <> '5001'
     or public.next_bill_number('bank_transfer') <> '5001'
     or public.next_bill_number() <> '1001' then
    raise exception 'Preview did not return the per-sequence next numbers';
  end if;
  if public.next_bill_number('cash') <> '1001' then
    raise exception 'Preview consumed a number';
  end if;

  -- Spec scenario: Cash, Cash, Mobile, Cash, Mobile, Mobile.
  insert into public.invoices(customer_name, bill_number_type) values('Cash 1','cash') returning * into bill;
  if bill.invoice_number <> '1001' then raise exception 'Cash 1 expected 1001 got %', bill.invoice_number; end if;
  insert into public.invoices(customer_name, bill_number_type) values('Cash 2','cash') returning * into bill;
  if bill.invoice_number <> '1002' then raise exception 'Cash 2 expected 1002 got %', bill.invoice_number; end if;
  insert into public.invoices(customer_name, bill_number_type) values('Mobile 1','mobile_banking') returning * into bill;
  if bill.invoice_number <> '5001' then raise exception 'Mobile 1 expected 5001 got %', bill.invoice_number; end if;
  insert into public.invoices(customer_name, bill_number_type) values('Cash 3','cash') returning * into bill;
  if bill.invoice_number <> '1003' then raise exception 'Cash 3 expected 1003 got %', bill.invoice_number; end if;
  insert into public.invoices(customer_name, bill_number_type) values('Mobile 2','mobile_banking') returning * into bill;
  if bill.invoice_number <> '5002' then raise exception 'Mobile 2 expected 5002 got %', bill.invoice_number; end if;
  insert into public.invoices(customer_name, bill_number_type) values('Mobile 3','mobile_banking') returning * into bill;
  if bill.invoice_number <> '5003' then raise exception 'Mobile 3 expected 5003 got %', bill.invoice_number; end if;

  -- Settings show each sequence's next number independently.
  select cash_bill_number, mobile_banking_bill_number into cash_next, mobile_next
  from public.admin_settings where id = 1;
  if cash_next <> 1004 or mobile_next <> 5004 then
    raise exception 'Settings next numbers wrong: cash % mobile %', cash_next, mobile_next;
  end if;

  -- Changing one setting never changes the other.
  update public.admin_settings set cash_bill_number = 2001 where id = 1;
  select cash_bill_number, mobile_banking_bill_number into cash_next, mobile_next
  from public.admin_settings where id = 1;
  if cash_next <> 2001 or mobile_next <> 5004 then
    raise exception 'Cash setting change affected Mobile Banking sequence';
  end if;
  if public.next_bill_number('cash') <> '2001'
     or public.next_bill_number('mobile_banking') <> '5004' then
    raise exception 'Preview after settings change is wrong';
  end if;

  -- A sequence cannot be reset onto already-issued numbers.
  rejected := false;
  begin update public.admin_settings set mobile_banking_bill_number = 5002 where id = 1;
  exception when others then rejected := true; end;
  if not rejected then raise exception 'Mobile Banking sequence could move backwards'; end if;

  -- Duplicate numbers within a sequence are rejected.
  rejected := false;
  begin insert into public.invoices(customer_name, invoice_number, bill_number_type)
        values('Duplicate cash','1002','cash');
  exception when others then rejected := true; end;
  if not rejected then raise exception 'Duplicate Cash bill number accepted'; end if;

  -- The same display number may exist once in each sequence.
  update public.admin_settings set cash_bill_number = 6001, mobile_banking_bill_number = 6001 where id = 1;
  insert into public.invoices(customer_name, bill_number_type) values('Cash overlap','cash') returning * into bill;
  if bill.invoice_number <> '6001' then raise exception 'Cash overlap expected 6001 got %', bill.invoice_number; end if;
  insert into public.invoices(customer_name, bill_number_type) values('Mobile overlap','mobile_banking') returning * into bill;
  if bill.invoice_number <> '6001' then raise exception 'Mobile overlap expected 6001 got %', bill.invoice_number; end if;

  -- Issued numbers and their sequence type are permanent.
  rejected := false;
  begin update public.invoices set bill_number_type = 'cash'
        where customer_name = 'Mobile overlap';
  exception when others then rejected := true; end;
  if not rejected then raise exception 'Issued bill sequence type changed'; end if;
end $$;
select 'PASS: independent Cash/Mobile Banking sequences, previews, settings, duplicates' as result;
