"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildMagicLinkRedirectUrl,
  parseStandaloneSignInInput,
  type ClientPlatformInfo,
} from "../lib/pwa";

interface AuthPanelProps {
  supabase: SupabaseClient;
  pendingInviteToken: string | null;
  platform: ClientPlatformInfo;
  initialAuthError?: string | null;
}

export function AuthPanel({
  supabase,
  pendingInviteToken,
  platform,
  initialAuthError = null,
}: AuthPanelProps) {
  const [email, setEmail] = useState("");
  const [manualInput, setManualInput] = useState("");
  const [showManualForm, setShowManualForm] = useState(platform.isStandalone);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(initialAuthError ?? "");

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");

    const redirectTo = buildMagicLinkRedirectUrl(window.location.origin, pendingInviteToken);

    const { error: authError } = await supabase.auth.signInWithOtp({
      email: trimmed,
      options: { emailRedirectTo: redirectTo },
    });

    if (authError) {
      setError(authError.message);
    } else if (platform.isStandalone && platform.isIOS) {
      setMessage(
        "Sign-in email sent. On iPhone Home Screen mode, tapping the email link opens Safari instead of this app — enter the 6-digit verification code from the email or paste a callback URL below to stay signed in here.",
      );
      setShowManualForm(true);
    } else {
      setMessage("Check your email for the secure sign-in link (or verification code).");
    }
    setBusy(false);
  }

  async function handleCompleteManualSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");

    const parsed = parseStandaloneSignInInput(manualInput);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }

    setBusy(true);
    try {
      if (parsed.kind === "otp") {
        const trimmed = email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
          setError("Enter your email address in the field above first, then submit the verification code.");
          setBusy(false);
          return;
        }
        const { error: otpError } = await supabase.auth.verifyOtp({
          email: trimmed,
          token: parsed.token,
          type: "email",
        });
        if (otpError) setError(otpError.message);
        else setMessage("Signed in inside this standalone app.");
      } else if (parsed.kind === "session") {
        const { error: sessionError } = await supabase.auth.setSession({
          access_token: parsed.accessToken,
          refresh_token: parsed.refreshToken,
        });
        if (sessionError) setError(sessionError.message);
        else setMessage("Session restored inside this standalone app.");
      } else if (parsed.kind === "token_hash") {
        const { error: hashError } = await supabase.auth.verifyOtp({
          token_hash: parsed.tokenHash,
          type: parsed.otpType,
        });
        if (hashError) setError(hashError.message);
        else setMessage("Verified inside this standalone app.");
      } else {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(parsed.code);
        if (exchangeError) setError(exchangeError.message);
        else setMessage("Code exchanged inside this standalone app.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell" style={{ maxWidth: 540, paddingTop: 48 }}>
      <div className="eyebrow">Personal safety network</div>
      <h1 style={{ fontSize: 38, margin: "8px 0 8px" }}>SAFEGUARD</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Sign in with your email to manage trusted contacts, activate emergency SOS, record foreground evidence, and control guardian access.
      </p>

      {platform.isStandalone && platform.isIOS && (
        <div className="notice" style={{ marginBottom: 14 }}>
          <strong>iPhone Home Screen mode active</strong>
          <div style={{ fontSize: 12, marginTop: 4 }}>
            Apple isolates Home Screen app sessions from Safari. Use an email verification code (recommended) or paste a sign-in callback URL below so your session persists directly inside this Home Screen app. Foreground GPS works only while this app stays open and unlocked.
          </div>
        </div>
      )}

      {!platform.isStandalone && platform.isIOSSafari && (
        <div className="subpanel" style={{ marginBottom: 14, fontSize: 12 }}>
          <strong>Install on iPhone Home Screen:</strong> Tap <strong>Share</strong> in Safari and choose{" "}
          <strong>Add to Home Screen</strong>. Because Home Screen apps keep separate storage from Safari, sign in again after launching from the Home Screen icon.
        </div>
      )}

      {!platform.isSecureContext && (
        <div className="danger-box" style={{ marginBottom: 14, fontSize: 12 }}>
          This page is not running over HTTPS. iPhone Safari and Home Screen PWAs require HTTPS for location permissions and audio/video recording.
        </div>
      )}

      {pendingInviteToken && (
        <div className="notice" style={{ marginBottom: 16 }}>
          You opened a guardian invitation link. Sign in using the <strong>invited email address</strong> to review and accept or decline access.
        </div>
      )}

      <form className="panel stack" onSubmit={signIn} noValidate>
        <div>
          <label htmlFor="auth-email" className="label">
            Email address
          </label>
          <input
            id="auth-email"
            className="field"
            type="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
          />
        </div>
        <button className="button full" disabled={busy}>
          {busy ? "Sending sign-in link..." : "Send secure sign-in link"}
        </button>
        {message && <p className="success" role="status">{message}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </form>

      <div className="panel stack-sm" style={{ marginTop: 14 }}>
        <button
          type="button"
          className="button secondary sm"
          onClick={() => setShowManualForm((prev) => !prev)}
        >
          {showManualForm
            ? "Hide Home Screen code / callback sign-in"
            : "Signing in from iPhone Home Screen? Enter code or callback link"}
        </button>
        {showManualForm && (
          <form className="stack-sm" onSubmit={handleCompleteManualSignIn} style={{ marginTop: 6 }}>
            <label htmlFor="standalone-auth-input" className="label" style={{ marginBottom: 0 }}>
              6-digit email code or callback URL
            </label>
            <input
              id="standalone-auth-input"
              className="field"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="123456 or https://...#access_token=..."
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <button type="submit" className="button secondary sm" disabled={busy}>
              Complete sign-in here
            </button>
          </form>
        )}
      </div>

      <div className="stack-sm" style={{ marginTop: 20 }}>
        <a
          href="tel:112"
          className="button secondary full"
          style={{ textDecoration: "none", textAlign: "center" }}
        >
          Call India&apos;s emergency number 112
        </a>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          For immediate danger in India, call 112 directly. Browser and Home Screen PWAs cannot guarantee continuous background GPS tracking when locked or suspended.
        </p>
      </div>
    </main>
  );
}
