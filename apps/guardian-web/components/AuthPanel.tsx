"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  APP_NAME,
  EMAIL_ADDRESS_REGEX,
  EMERGENCY_CALL_HREF,
  EMERGENCY_CALL_LABEL,
} from "../lib/config";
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
    if (!EMAIL_ADDRESS_REGEX.test(trimmed)) {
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
        "Sign-in email sent. In iPhone Home Screen mode, opening the email link launches Safari — enter the 6-digit code or paste a callback URL below to sign in inside this app.",
      );
      setShowManualForm(true);
    } else {
      setMessage("Check your email for the secure sign-in link or verification code.");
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
        if (!EMAIL_ADDRESS_REGEX.test(trimmed)) {
          setError("Enter your email address above first, then submit the verification code.");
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
    <main className="shell" style={{ maxWidth: 480, paddingTop: "max(32px, calc(env(safe-area-inset-top) + 18px))" }}>
      <div className="tab-pane stack">
        <div className="brand-lockup" style={{ marginBottom: 4 }}>
          <span className="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" />
              <circle cx="12" cy="11.5" r="2.2" fill="currentColor" />
            </svg>
          </span>
          <div>
            <div className="eyebrow">Personal safety network</div>
            <h1 style={{ fontSize: 32, margin: "2px 0 0", letterSpacing: "-0.02em" }}>{APP_NAME}</h1>
          </div>
        </div>

        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Sign in to activate emergency SOS, manage trusted contacts, capture foreground evidence, and control guardian access.
        </p>

        {platform.isStandalone && platform.isIOS && (
          <div className="notice" style={{ fontSize: 12 }}>
            <strong>iPhone Home Screen mode:</strong> Use the email verification code below (or paste a callback URL) to stay signed in inside this standalone app. Foreground GPS pauses if locked or switched away.
          </div>
        )}

        {!platform.isStandalone && platform.isIOSSafari && (
          <div className="subpanel muted" style={{ fontSize: 12 }}>
            <strong>Install on iPhone:</strong> Tap <strong>Share</strong> → <strong>Add to Home Screen</strong>. Home Screen apps keep separate storage from Safari, so sign in inside the installed icon after adding.
          </div>
        )}

        {!platform.isSecureContext && (
          <div className="danger-box" style={{ fontSize: 12 }}>
            HTTPS is required on iPhone for location permissions and camera/microphone capture.
          </div>
        )}

        {pendingInviteToken && (
          <div className="notice">
            Guardian invitation link opened. Sign in with the <strong>invited email address</strong> to accept or decline access.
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

        <div className="panel stack-sm">
          <button
            type="button"
            className="button secondary sm"
            onClick={() => setShowManualForm((prev) => !prev)}
          >
            {showManualForm
              ? "Hide verification code / callback sign-in"
              : "iPhone Home Screen? Enter code or callback URL"}
          </button>
          {showManualForm && (
            <form className="stack-sm confirm-drawer" onSubmit={handleCompleteManualSignIn} style={{ marginTop: 4 }}>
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
                Complete sign-in
              </button>
            </form>
          )}
        </div>

        <a
          href={EMERGENCY_CALL_HREF}
          className="button danger full"
          style={{ textDecoration: "none" }}
        >
          {EMERGENCY_CALL_LABEL}
        </a>

        <footer className="muted" style={{ fontSize: 12, textAlign: "center" }}>
          Browser and Home Screen PWAs cannot track GPS reliably in the background.{" "}
          <Link href="/privacy" style={{ color: "#e2e8f0" }}>Privacy</Link> ·{" "}
          <Link href="/terms" style={{ color: "#e2e8f0" }}>Terms</Link>
        </footer>
      </div>
    </main>
  );
}
