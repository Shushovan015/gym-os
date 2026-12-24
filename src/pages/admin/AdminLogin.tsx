import { useCallback, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Eye, EyeOff, LockKeyhole, ShieldCheck } from "lucide-react";
import { PhpApiError, phpSignIn, phpVerifyMfa } from "@src/Client/phpApi";
import { AdminButton, AdminCard, AdminField, AdminInput, AdminNotice } from "@src/components/admin/AdminUI";
import LoginIntro from "@src/components/branding/LoginIntro";
import gymLogo from "@src/assets/logo.jpg";
export default function AdminLogin() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [loginSucceeded, setLoginSucceeded] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const finishLogin = useCallback(() => navigate("/admin/members", { replace: true }), [navigate]);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError("");
    setSubmitting(true);
    try {
      if (mfaRequired) {
        await phpVerifyMfa(mfaCode.trim(), trustDevice);
      } else {
        const result = await phpSignIn(email.trim(), password);
        if (result.mfaRequired) {
          setPassword("");
          setMfaRequired(true);
          return;
        }
      }
      setLoginSucceeded(true);
    } catch (failure) {
      setError(failure instanceof PhpApiError ? failure.message : "Could not reach the gym API. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };
  if (loginSucceeded) return <LoginIntro onComplete={finishLogin} />;
  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_30%_35%,rgba(245,158,11,0.09),transparent_30rem),#070a0f] px-4 py-8 text-slate-100">
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-5xl items-center justify-center">
        <div className="grid w-full overflow-hidden rounded-3xl border border-slate-800 bg-slate-950/80 shadow-[0_32px_100px_rgba(0,0,0,0.55)] backdrop-blur-xl lg:grid-cols-[1.15fr_0.85fr]">
          <section className="relative flex flex-col items-center justify-center border-b border-slate-800 bg-[radial-gradient(circle_at_50%_40%,rgba(245,158,11,0.12),transparent_65%)] px-6 py-10 text-center lg:border-b-0 lg:border-r lg:px-10 lg:py-12">
            <img
              src={gymLogo}
              alt="A&A Health Club"
              className="h-auto w-[min(19rem,68vw)] rounded-2xl border border-amber-400/20 object-contain shadow-[0_24px_70px_rgba(245,158,11,0.13)]"
            />
            <div className="mt-7 inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs font-semibold text-amber-200">
              <ShieldCheck className="h-4 w-4" />
              Secure gym administration
            </div>
            <h1 className="mt-4 text-2xl font-black leading-tight text-white sm:text-3xl">A&A Health Club</h1>
            <p className="mt-2 max-w-md text-sm leading-6 text-slate-400">Members, attendance, billing and inventory in one protected workspace.</p>
          </section>

          <AdminCard className="flex flex-col justify-center rounded-none border-0 bg-transparent p-6 shadow-none sm:p-9 lg:p-10">
            <div className="mb-6 flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-400/10 text-amber-200">
                <LockKeyhole className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-2xl font-black tracking-normal text-white">Admin login</h1>
                <p className="text-sm text-slate-500">Sign in to continue to your dashboard.</p>
              </div>
            </div>

            {error ? <AdminNotice tone="danger">{error}</AdminNotice> : null}

            {!mfaRequired ? (
            <form onSubmit={onSubmit} className="mt-5 space-y-4">
              <AdminField label="Email">
                <AdminInput type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
              </AdminField>
              <AdminField label="Password">
                <div className="relative">
                  <AdminInput
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    required
                    className="pr-11"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((visible) => !visible)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    className="absolute inset-y-0 right-0 inline-flex w-11 items-center justify-center text-slate-400 transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </AdminField>
              <AdminButton type="submit" variant="primary" className="w-full" disabled={submitting}>
                {submitting ? "Signing in..." : "Sign in"}
              </AdminButton>
            </form>
            ) : null}
            {mfaRequired ? (
              <form onSubmit={onSubmit} className="mt-5 space-y-4">
                <AdminNotice tone="warning">
                  Two-factor authentication is on for this account. Enter the 6-digit code from your authenticator app, or a recovery code.
                </AdminNotice>
                <AdminField label="Authentication code">
                  <AdminInput
                    value={mfaCode}
                    onChange={(event) => setMfaCode(event.target.value)}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    placeholder="123456"
                    autoFocus
                    required
                  />
                </AdminField>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                  <input
                    type="checkbox"
                    checked={trustDevice}
                    onChange={(event) => setTrustDevice(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-amber-400"
                  />
                  <span className="text-sm text-slate-300">
                    Trust this browser for 30 days
                    <span className="mt-0.5 block text-xs leading-5 text-slate-500">
                      Skip the code on this browser; your password is still required every time. Only tick this on your
                      own computer or phone, not a shared one.
                    </span>
                  </span>
                </label>
                <AdminButton type="submit" variant="primary" className="w-full" disabled={submitting}>
                  {submitting ? "Verifying..." : "Verify code"}
                </AdminButton>
              </form>
            ) : null}
          </AdminCard>
        </div>
      </div>
    </div>
  );
}
