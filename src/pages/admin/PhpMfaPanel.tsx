import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { phpGet, phpPost } from "@src/Client/phpApi";
import {
  AdminBadge,
  AdminButton,
  AdminCard,
  AdminField,
  AdminInput,
  AdminNotice,
  AdminSectionTitle,
} from "@src/components/admin/AdminUI";

type MfaStatus = { enabled: boolean; recoveryCodesRemaining: number };
type Enrolment = { secret: string; otpauthUrl: string };
type TrustedDevice = {
  id: number;
  label: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
};

const grouped = (secret: string) => secret.match(/.{1,4}/g)?.join(" ") ?? secret;
const formatDate = (value: string) =>
  new Date(`${value.replace(" ", "T")}Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

export default function PhpMfaPanel() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [devices, setDevices] = useState<TrustedDevice[]>([]);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState("");
  const [enrolPassword, setEnrolPassword] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadStatus = () =>
    phpGet<MfaStatus>("/auth/mfa/status")
      .then(async (next) => {
        setStatus(next);
        if (next.enabled) {
          const result = await phpGet<{ devices: TrustedDevice[] }>("/auth/mfa/trusted-devices");
          setDevices(result.devices);
        } else {
          setDevices([]);
        }
      })
      .catch((issue: Error) => setError(issue.message));

  useEffect(() => {
    void loadStatus();
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The request could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const startEnrolment = () =>
    run(async () => {
      setRecoveryCodes([]);
      setCode("");
      setEnrolPassword("");
      setEnrolment(await phpPost<Enrolment>("/auth/mfa/enrol", {}));
    });

  const confirmEnrolment = () =>
    run(async () => {
      const result = await phpPost<{ enabled: boolean; recoveryCodes: string[] }>("/auth/mfa/confirm", {
        code: code.trim(),
        password: enrolPassword,
      });
      setEnrolment(null);
      setCode("");
      setEnrolPassword("");
      setRecoveryCodes(result.recoveryCodes);
      setMessage("Two-factor authentication is on. Save your recovery codes now; they are shown only once.");
      await loadStatus();
    });

  const disable = () =>
    run(async () => {
      await phpPost("/auth/mfa/disable", { password: disablePassword, code: disableCode.trim() });
      setDisablePassword("");
      setDisableCode("");
      setRecoveryCodes([]);
      setDevices([]);
      setMessage("Two-factor authentication is off.");
      await loadStatus();
    });

  const revokeDevice = (device: TrustedDevice) =>
    run(async () => {
      const result = await phpPost<{ devices: TrustedDevice[] }>("/auth/mfa/trusted-devices/revoke", {
        id: device.id,
      });
      setDevices(result.devices);
      setMessage(`Trusted browser removed: ${device.label}. It will need a code at next sign-in.`);
    });

  const revokeAllDevices = () =>
    run(async () => {
      await phpPost("/auth/mfa/trusted-devices/revoke-all", {});
      setDevices([]);
      setMessage("All trusted browsers removed. Every browser will need a code at next sign-in.");
    });

  return (
    <AdminCard>
      <AdminSectionTitle
        title="Two-factor authentication"
        description="Require a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password) as well as your password when signing in."
      />
      <div className="mt-5 space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <span className="flex items-center gap-2 text-sm text-slate-300">
            <ShieldCheck className="h-4 w-4 text-amber-300" />
            Authenticator app
          </span>
          {status === null ? (
            <AdminBadge tone="muted">Loading</AdminBadge>
          ) : (
            <AdminBadge tone={status.enabled ? "success" : "muted"}>{status.enabled ? "On" : "Off"}</AdminBadge>
          )}
        </div>

        {error ? <AdminNotice tone="danger">{error}</AdminNotice> : null}
        {message ? <AdminNotice tone="success">{message}</AdminNotice> : null}

        {recoveryCodes.length ? (
          <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-4">
            <p className="text-sm font-semibold text-amber-200">Recovery codes</p>
            <p className="mt-1 text-sm text-slate-300">
              Each code works once if you lose your phone. Store them in a password manager or print them. They will not be shown again.
            </p>
            <ul className="mt-3 grid grid-cols-1 gap-1 font-mono text-sm text-slate-100 sm:grid-cols-2">
              {recoveryCodes.map((recoveryCode) => (
                <li key={recoveryCode}>{recoveryCode}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {status && !status.enabled && !enrolment ? (
          <AdminButton type="button" variant="primary" onClick={startEnrolment} disabled={busy}>
            Set up two-factor authentication
          </AdminButton>
        ) : null}

        {enrolment ? (
          <div className="space-y-4 rounded-lg border border-slate-800 bg-slate-900/60 p-4">
            <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-300">
              <li>Open your authenticator app and choose to add an account with a setup key.</li>
              <li>
                Enter this secret key:
                <span className="mt-1 block break-all font-mono text-base text-slate-100">{grouped(enrolment.secret)}</span>
              </li>
              <li>
                On the phone itself you can instead tap{" "}
                <a className="font-semibold text-amber-300 underline" href={enrolment.otpauthUrl}>
                  open in authenticator app
                </a>
                .
              </li>
              <li>Enter the 6-digit code the app shows and your current password to finish.</li>
            </ol>
            <AdminField label="Current password">
              <AdminInput
                type="password"
                value={enrolPassword}
                onChange={(event) => setEnrolPassword(event.target.value)}
                autoComplete="current-password"
              />
            </AdminField>
            <AdminField label="Authentication code">
              <AdminInput
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="123456"
              />
            </AdminField>
            <div className="flex flex-wrap gap-2">
              <AdminButton type="button" variant="primary" onClick={confirmEnrolment} disabled={busy || !code.trim() || !enrolPassword}>
                Turn on two-factor authentication
              </AdminButton>
              <AdminButton
                type="button"
                onClick={() => {
                  setEnrolment(null);
                  setCode("");
                  setEnrolPassword("");
                }}
                disabled={busy}
              >
                Cancel
              </AdminButton>
            </div>
          </div>
        ) : null}

        {status?.enabled ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-400">
              {status.recoveryCodesRemaining} recovery {status.recoveryCodesRemaining === 1 ? "code" : "codes"} remaining.
            </p>
            <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-900/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-200">Trusted browsers</p>
                {devices.length ? (
                  <AdminButton type="button" onClick={revokeAllDevices} disabled={busy}>
                    Remove all
                  </AdminButton>
                ) : null}
              </div>
              <p className="text-sm leading-6 text-slate-400">
                Browsers you chose to trust skip the code for 30 days; the password is still required. Remove any
                browser you no longer use or do not recognise.
              </p>
              {devices.length ? (
                <ul className="divide-y divide-slate-800">
                  {devices.map((device) => (
                    <li key={device.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="text-sm">
                        <p className="flex items-center gap-2 font-medium text-slate-200">
                          {device.label}
                          {device.current ? <AdminBadge tone="success">This browser</AdminBadge> : null}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          Added {formatDate(device.createdAt)} · Last used {formatDate(device.lastUsedAt)} · Trusted
                          until {formatDate(device.expiresAt)}
                        </p>
                      </div>
                      <AdminButton type="button" onClick={() => revokeDevice(device)} disabled={busy}>
                        Remove
                      </AdminButton>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">
                  No trusted browsers yet. Tick "Trust this browser for 30 days" next time you enter a code.
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <AdminField label="Current password">
                <AdminInput
                  type="password"
                  value={disablePassword}
                  onChange={(event) => setDisablePassword(event.target.value)}
                  autoComplete="current-password"
                />
              </AdminField>
              <AdminField label="Authentication or recovery code">
                <AdminInput
                  value={disableCode}
                  onChange={(event) => setDisableCode(event.target.value)}
                  autoComplete="one-time-code"
                  placeholder="123456"
                />
              </AdminField>
            </div>
            <AdminButton
              type="button"
              onClick={disable}
              disabled={busy || !disablePassword || !disableCode.trim()}
            >
              Turn off two-factor authentication
            </AdminButton>
          </div>
        ) : null}
      </div>
    </AdminCard>
  );
}
