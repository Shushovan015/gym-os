import { useEffect, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { phpGet, phpPost } from "@src/Client/phpApi";
import { AdminButton, AdminDialog, AdminLoading, AdminNotice } from "@src/components/admin/AdminUI";
import type { InvoiceRow } from "./types";
type Delivery = {
  id?: number;
  invoice_id: number;
  status: "sending" | "sent" | "failed" | "uncertain";
  error_message?: string | null;
  message_token?: string;
};
type EmailStatus = {
  delivery: Delivery | null;
  recipient: string | null;
  sender: string | null;
};
export function useBillEmail(invoices: InvoiceRow[], onSuccess: (message: string) => void, enabled = true) {
  const [deliveries, setDeliveries] = useState<Record<number, Delivery>>({});
  const [target, setTarget] = useState<InvoiceRow | null>(null);
  const [recipient, setRecipient] = useState("");
  const [phpSender, setPhpSender] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const guard = useRef(false);
  const requestId = useRef(0);
  const ids = Array.from(new Set(invoices.map((invoice) => invoice.id)))
    .sort((a, b) => a - b)
    .join(",");
  useEffect(() => {
    return;
  }, [enabled, ids]);
  useEffect(
    () => () => {
      requestId.current += 1;
    },
    [],
  );
  const close = () => {
    if (guard.current) return;
    requestId.current += 1;
    setTarget(null);
  };
  const prepare = async (invoice: InvoiceRow) => {
    if (guard.current) return;
    const currentRequest = ++requestId.current;
    setTarget(invoice);
    setRecipient("");
    setError("");
    setPreparing(true);
    try {
      const status = await phpGet<EmailStatus>(`/invoices/email?id=${invoice.id}`);
      if (currentRequest !== requestId.current) return;
      setPhpSender(status.sender);
      setRecipient(status.recipient ?? "");
      const delivery = status.delivery;
      if (delivery) setDeliveries((current) => ({ ...current, [invoice.id]: delivery }));
      if (!status.recipient) throw new Error("Save a verified email address on the member's profile first.");
      return;
    } catch (problem) {
      if (currentRequest === requestId.current) setError(problem instanceof Error ? problem.message : "Could not check the member email. Try again.");
    } finally {
      if (currentRequest === requestId.current) setPreparing(false);
    }
  };
  const send = async () => {
    if (!target || !recipient || guard.current) return;
    const invoice = target;
    const currentRequest = requestId.current;
    guard.current = true;
    setSending(true);
    setError("");
    try {
      const previous = deliveries[invoice.id];
      const result =
        previous?.status === "sending"
          ? await phpGet<EmailStatus>(`/invoices/email?id=${invoice.id}`)
          : await phpPost<{
              delivery: Delivery;
            }>("/invoices/email/send", {
              invoiceId: invoice.id,
              expectedEmail: recipient,
              retryId: previous?.status === "failed" ? previous.id : undefined,
            });
      if (currentRequest !== requestId.current || !result.delivery) return;
      const delivery = result.delivery;
      setDeliveries((current) => ({ ...current, [invoice.id]: delivery }));
      if (delivery.status === "sent") {
        onSuccess(`Bill ${invoice.invoice_number} was accepted by SMTP for ${recipient}.`);
        setTarget(null);
      }
      return;
    } catch (problem) {
      if (currentRequest === requestId.current) setError(problem instanceof Error ? problem.message : "Could not confirm bill delivery.");
    } finally {
      guard.current = false;
      if (currentRequest === requestId.current) setSending(false);
    }
  };
  const reconcile = async () => {
    if (!target || guard.current) return;
    const evidence = window.prompt("Enter the SMTP log or provider reference confirming acceptance.");
    if (!evidence?.trim()) return;
    guard.current = true;
    setSending(true);
    setError("");
    try {
      const { delivery } = await phpPost<{
        delivery: Delivery;
      }>("/invoices/email/reconcile", { invoiceId: target.id, evidence });
      setDeliveries((current) => ({ ...current, [target.id]: delivery }));
      onSuccess(`Bill ${target.invoice_number} delivery was reconciled.`);
      setTarget(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not reconcile the delivery.");
    } finally {
      guard.current = false;
      setSending(false);
    }
  };
  const targetStatus = target ? deliveries[target.id]?.status : undefined;
  const blocked = targetStatus === "sent" || targetStatus === "uncertain";
  const effectiveSender = phpSender;
  const messageToken = target ? deliveries[target.id]?.message_token : null;
  const button = (invoice: InvoiceRow) => {
    if (!enabled) return null;
    const status = deliveries[invoice.id]?.status;
    return (
      <AdminButton
        variant="secondary"
        disabled={sending || status === "sent" || invoice.invoice_status !== "issued" || !invoice.member_ref}
        title={!invoice.member_ref ? "Link this bill to a member with a saved email" : undefined}
        onClick={() => void prepare(invoice)}
      >
        <Mail className="h-4 w-4" />
        {status === "sent" ? "Bill sent" : status === "uncertain" || status === "sending" ? "Check email status" : "Send Bill"}
      </AdminButton>
    );
  };
  const dialog = (
    <AdminDialog
      open={Boolean(target)}
      title={`Send bill ${target?.invoice_number ?? ""}?`}
      onClose={close}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <AdminButton disabled={sending} onClick={close}>
            Close
          </AdminButton>
          {targetStatus === "uncertain" && (
            <AdminButton disabled={sending} onClick={() => void reconcile()}>
              Record confirmed delivery
            </AdminButton>
          )}
          <AdminButton variant="primary" disabled={preparing || sending || !recipient || !effectiveSender || blocked} onClick={() => void send()}>
            {sending ? "Sending..." : targetStatus === "sending" ? "Check status" : targetStatus === "failed" ? "Retry delivery" : "Confirm and send"}
          </AdminButton>
        </div>
      }
    >
      <div className="space-y-3" aria-live="polite">
        {preparing ? (
          <AdminLoading label="Checking member email..." />
        ) : (
          <p className="break-words text-sm text-slate-300">
            Send to <b>{recipient || "the member's saved email"}</b> from <b>{effectiveSender || "an unconfigured sender"}</b>.
          </p>
        )}
        <p className="text-sm text-slate-400">Includes the bill and a printable invoice. Sending requires internet. Each invoice can be sent once.</p>
        {!effectiveSender ? <AdminNotice tone="warning">{"Invoice SMTP delivery is unconfigured."}</AdminNotice> : null}
        {targetStatus === "sent" ? <AdminNotice tone="success">This bill was already sent.</AdminNotice> : null}
        {targetStatus === "uncertain" ? (
          <AdminNotice tone="warning">{`Delivery is uncertain and resending is blocked. Check the SMTP provider's logs for bill-${messageToken ?? ""} before recording confirmation.`}</AdminNotice>
        ) : null}
        {targetStatus === "failed" ? (
          <AdminNotice tone="warning">Delivery failed before message transfer. You can retry after checking the SMTP configuration.</AdminNotice>
        ) : null}
        {targetStatus === "sending" ? <AdminNotice>This bill is already being sent. Checking its status will not send another copy.</AdminNotice> : null}
        {error ? <AdminNotice tone="danger">{error}</AdminNotice> : null}
      </div>
    </AdminDialog>
  );
  return { button, dialog };
}
