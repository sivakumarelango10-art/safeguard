"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

interface AuthPanelProps {
  supabase: SupabaseClient;
  pendingInviteToken: string | null;
}

export function AuthPanel({ supabase, pendingInviteToken }: AuthPanelProps) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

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

    const redirectTo =
      pendingInviteToken
        ? `${window.location.origin}/?invite=${encodeURIComponent(pendingInviteToken)}`
        : window.location.origin;

    const { error: authError } = await supabase.auth.signInWithOtp({
      email: trimmed,
      options: { emailRedirectTo: redirectTo },
    });

    if (authError) {
      setError(authError.message);
    } else {
      setMessage("Check your email for the secure magic sign-in link.");
    }
    setBusy(false);
  }

  return (
    <main className="shell" style={{ maxWidth: 540, paddingTop: 64 }}>
      <div className="eyebrow">Personal safety network</div>
      <h1 style={{ fontSize: 38, margin: "8px 0 8px" }}>SAFEGUARD</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Sign in with your email to manage trusted contacts, run safe SOS tests, and control guardian access.
      </p>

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

      <div className="stack-sm" style={{ marginTop: 20 }}>
        <a
          href="tel:112"
          className="button secondary full"
          style={{ textDecoration: "none", textAlign: "center" }}
        >
          Call India&apos;s emergency number 112
        </a>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          For immediate danger in India, call 112. This software is a development dashboard and not an emergency-response service.
        </p>
      </div>
    </main>
  );
}
