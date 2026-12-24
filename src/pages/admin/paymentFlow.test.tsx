import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AdminAttendance from "./AdminAttendance";
import AdminBilling from "./AdminBilling";
import AdminMembers from "./AdminMembers";
import { formatMembershipFeeAmount } from "./adminUtils";

const member = {
  id: 42,
  full_name: "Ram Shrestha",
  member_id: "M-42",
  phone: "555-0123",
  email: "ram@example.test",
  is_active: true,
  membership_type: "monthly",
  membership_status: "active",
  payment_status: "unpaid",
  start_date: "2026-09-01",
  end_date: "2026-12-01",
  deleted_at: null,
};
const fees = [
  {
    id: 10,
    due_date: "2026-09-01",
    amount_minor: 0,
    paid_amount_minor: 0,
    currency_code: "NPR",
    status: "unpaid",
  },
  {
    id: 11,
    due_date: "2026-10-01",
    amount_minor: 100000,
    paid_amount_minor: 20000,
    currency_code: "NPR",
    status: "partial",
  },
  {
    id: 12,
    due_date: "2026-11-01",
    amount_minor: 100000,
    paid_amount_minor: 0,
    currency_code: "NPR",
    status: "unpaid",
  },
];
let outstandingFees = fees;
let payments: Array<Record<string, unknown>> = [];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

vi.mock("@src/features/billing/useBillEmail", () => ({
  useBillEmail: () => ({ deliveries: {}, button: () => null, dialog: null }),
}));

beforeEach(() => {
  outstandingFees = fees;
  payments = [];
  let snapshot: { key: string; path: string; payload: object } | null = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      if (url === "/api/auth/session") return json({ csrfToken: "csrf" });
      if (url === "/api/admin/settings") return json({ settings: {} });
      if (url === "/api/members/plans") return json({ plans: [] });
      if (url === "/api/invoices/training-plans") return json({ plans: [] });
      if (url.startsWith("/api/billing/next-number")) return json({ billNumber: "21" });
      if (url.startsWith("/api/invoices?"))
        return json({
          invoices: [],
          count: 0,
          summary: {
            revenue_today: 0,
            revenue_month: 0,
            invoices_today: 0,
            outstanding: 0,
            unpaid: 0,
            partially_paid: 0,
          },
        });
      if (url.startsWith("/api/members?"))
        return json({
          members: [member],
          count: 1,
          summary: { active: 1, enabled: 1, payment_follow_up: 1, deleted: 0 },
        });
      if (url.startsWith("/api/members/details")) return json({ member });
      if (url === "/api/members/fees?id=42")
        return json({
          has_outstanding: true,
          summary: {
            total_due: 180000,
            currency_code: "NPR",
            overdue_count: 1,
            unpaid_count: 1,
          },
          outstanding_fees: outstandingFees,
          paid_fees: [],
        });
      if (url.startsWith("/api/attendance/history")) return json({ records: [] });
      if (url.startsWith("/api/membership/payment-history")) return json({ payments: [] });
      if (url.startsWith("/api/attendance/grid"))
        return json({
          members: [member],
          count: 1,
          holidays: [],
          records: [],
          deletedRecords: [],
        });
      if (url.startsWith("/api/invoices/receipt"))
        return json({
          invoice: {
            id: 1,
            invoice_number: "21",
            customer_name: member.full_name,
            invoice_status: "issued",
            payment_status: "paid",
            billing_date: "2026-11-01",
            subtotal_minor: 80000,
            discount_minor: 0,
            tax_minor: 0,
            total_minor: 80000,
            paid_minor: 80000,
            balance_minor: 0,
            currency_code: "NPR",
          },
          items: [],
          payments: [],
        });
      if (url === "/api/billing/attempt") return json({ attempt: null });
      if (url === "/api/billing/attempt/change") {
        const request = JSON.parse(String(options?.body));
        if (request.action === "prepare") {
          snapshot = request;
          return json({});
        }
        if (request.action === "execute" && snapshot) {
          payments.push(snapshot.payload as Record<string, unknown>);
          snapshot = null;
          return json({ invoice_id: 1, invoice_number: "21" });
        }
        snapshot = null;
        return json({});
      }
      if (url === "/api/membership/payments") {
        payments.push(JSON.parse(String(options?.body)));
        return json({ invoice_id: 1, invoice_number: "21" });
      }
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("explains zero-amount fee periods and cannot create a zero-value membership bill", async () => {
  outstandingFees = [fees[0]];
  render(
    <MemoryRouter initialEntries={[{ pathname: "/admin/billing", state: { memberId: 42 } }]}>
      <AdminBilling />
    </MemoryRouter>,
  );
  const bill = within(await screen.findByRole("dialog", { name: "New Bill" }));
  expect(await bill.findByText(/1 fee period has a zero amount/)).toBeInTheDocument();
  expect(bill.getByRole("button", { name: "Create Bill" })).toBeDisabled();
  expect(bill.queryAllByRole("checkbox")).toHaveLength(0);
});

it("opens Billing for the fee period clicked in the Members popup without recording a payment", async () => {
  render(
    <MemoryRouter initialEntries={["/admin/members"]}>
      <Routes>
        <Route path="/admin/members" element={<AdminMembers />} />
        <Route path="/admin/billing" element={<AdminBilling />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click((await screen.findAllByRole("button", { name: /Ram Shrestha/ }))[0]);
  const profile = within(await screen.findByRole("dialog", { name: "Ram Shrestha" }));
  const paymentButtons = await profile.findAllByRole("button", {
    name: /^Record payment$/i,
  });
  fireEvent.click(paymentButtons[paymentButtons.length - 1]);

  const bill = within(await screen.findByRole("dialog", { name: "New Bill" }));
  expect(bill.getByDisplayValue("Ram Shrestha (M-42)")).toBeInTheDocument();
  const periods = await bill.findAllByRole("checkbox");
  expect(periods[0]).not.toBeChecked();
  expect(periods[1]).toBeChecked();
  expect(payments).toHaveLength(0);
});

it("opens the Billing dialog from Attendance and collects the reviewed fee periods once", async () => {
  render(
    <MemoryRouter initialEntries={["/admin/attendance"]}>
      <Routes>
        <Route path="/admin/attendance" element={<AdminAttendance />} />
        <Route path="/admin/billing" element={<AdminBilling />} />
      </Routes>
    </MemoryRouter>,
  );
  const profiles = await screen.findAllByRole("button", {
    name: /Ram Shrestha/,
  });
  fireEvent.click(profiles[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Record Payment" }));

  const bill = within(await screen.findByRole("dialog", { name: "New Bill" }));
  expect(bill.getByDisplayValue("Ram Shrestha (M-42)")).toBeInTheDocument();
  const feePeriods = await bill.findAllByRole("checkbox");
  expect(feePeriods).toHaveLength(2);
  expect(feePeriods[0]).toBeChecked();
  expect(bill.getByText("ram@example.test")).toBeInTheDocument();
  expect(bill.getByDisplayValue(formatMembershipFeeAmount(180000, "NPR"))).toBeInTheDocument();
  expect(bill.getByLabelText("Fee amount before tax")).toHaveValue(800);
  expect(bill.queryByText("Add a discount")).not.toBeInTheDocument();
  expect(payments).toHaveLength(0);

  fireEvent.click(bill.getAllByRole("checkbox")[1]);
  const save = bill.getByRole("button", { name: "Create Bill" });
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(() => expect(payments).toHaveLength(1));
  expect(payments[0]).toMatchObject({ feeIds: [11, 12] });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Create Bill" })).not.toBeInTheDocument());
});

it("defaults every fresh bill to Gym Member and clears the previous walk-in details", async () => {
  render(
    <MemoryRouter>
      <AdminBilling />
    </MemoryRouter>,
  );
  fireEvent.click((await screen.findAllByRole("button", { name: "New Bill" }))[0]);
  let bill = within(await screen.findByRole("dialog", { name: "New Bill" }));
  expect(bill.getByPlaceholderText("Start typing a name")).toHaveValue("");
  fireEvent.click(bill.getByRole("button", { name: "Walk-in Customer" }));
  fireEvent.change(bill.getByDisplayValue("Walk-in Customer"), {
    target: { value: "Previous customer" },
  });
  fireEvent.click(bill.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getAllByRole("button", { name: "New Bill" })[0]);
  bill = within(await screen.findByRole("dialog", { name: "New Bill" }));
  expect(bill.getByPlaceholderText("Start typing a name")).toHaveValue("");
  expect(bill.queryByDisplayValue("Previous customer")).not.toBeInTheDocument();
});
