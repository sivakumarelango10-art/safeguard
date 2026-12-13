"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAuthSessionError } from "../lib/sos";
import type { EmergencySession, ProfileData, RetentionHealth } from "../lib/types";

const DELETE_PHRASE = "DELETE MY SAFEGUARD ACCOUNT";

interface AccountPanelProps {
  supabase: SupabaseClient;
  userId: string;
  userEmail: string;
  profile: ProfileData | null;
  activeSession: EmergencySession | null;
  retentionHealth: RetentionHealth | null;
  onRefresh: () => Promise<void>;
  onAuthExpired: () => void;
  onStatusMessage: (msg: string) => void;
  onErrorMessage: (err: string) => void;
}

export function AccountPanel({
  supabase,
  userId,
  userEmail,
  profile,
  activeSession,
  retentionHealth,
  onRefresh,
  onAuthExpired,
  onStatusMessage,
  onErrorMessage,
}: AccountPanelProps) {
  const [fullName, setFullName] = useState(profile?.full_name ?? "");
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSaveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = fullName.trim();
    if (!trimmed || trimmed.length > 100) {
      onErrorMessage("Display name must be between 1 and 100 characters.");
      return;
    }

    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const { error } = await supabase
      .from("profiles")
      .update({ full_name: trimmed })
      .eq("id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage("Profile display name updated.");
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleExportData() {
    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const { data, error } = await supabase.rpc("export_my_safeguard_data");
    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
      setBusy(false);
      return;
    }

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `safeguard-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    onStatusMessage("Personal data exported cleanly (JSON download started).");
    await onRefresh();
    setBusy(false);
  }

  async function handleDeleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeSession) {
      onErrorMessage("Resolve or cancel your active emergency session before deleting your account.");
      return;
    }
    if (confirmPhrase.trim() !== DELETE_PHRASE) {
      onErrorMessage(`Type "${DELETE_PHRASE}" exactly to confirm permanent account deletion.`);
      return;
    }
    if (!window.confirm("This permanently deletes your profile, contacts, SOS logs, guardian grants, and private evidence files. Continue?")) {
      return;
    }

    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const { data, error } = await supabase.functions.invoke("delete-account", {
      body: { confirmation: confirmPhrase.trim() },
    });

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(`Account deletion failed: ${error.message}`);
      setBusy(false);
      return;
    }

    if (data?.deleted) {
      await supabase.auth.signOut();
      onStatusMessage("Account and private evidence files deleted permanently.");
    }
    setBusy(false);
  }

  return (
    <section className="panel stack" aria-labelledby="account-heading">
      <div className="row between">
        <div>
          <div className="eyebrow">Account &amp; lifecycle</div>
          <h2 id="account-heading" style={{ margin: "6px 0 0" }}>
            Privacy, export &amp; account control
          </h2>
        </div>
        <span className="pill mono">{userEmail}</span>
      </div>

      <form className="subpanel stack" onSubmit={handleSaveProfile}>
        <strong style={{ fontSize: 14 }}>Profile identity</strong>
        <div>
          <label className="label" htmlFor="profile-name">Display name (shown to accepted guardians)</label>
          <input
            id="profile-name"
            className="field"
            value={fullName}
            maxLength={100}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Your name"
          />
        </div>
        <div className="row">
          <button className="button sm" type="submit" disabled={busy}>
            Save display name
          </button>
        </div>
      </form>

      <div className="subpanel stack-sm">
        <strong style={{ fontSize: 14 }}>Automated evidence retention status</strong>
        {retentionHealth ? (
          <div className="stack-sm" style={{ fontSize: 13 }}>
            <div className="row">
              <span className="pill">Due for purge: {retentionHealth.due_count}</span>
              <span className="pill amber">On retention hold: {retentionHealth.held_count}</span>
              <span className={`pill ${retentionHealth.failed_count > 0 ? "red" : "green"}`}>
                Purge failures: {retentionHealth.failed_count}
              </span>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              {retentionHealth.last_run
                ? `Last scheduled retention run (${retentionHealth.last_run.trigger_source}): ${retentionHealth.last_run.status} at ${new Date(retentionHealth.last_run.started_at).toLocaleString()} (purged ${retentionHealth.last_run.purged_count}, skipped holds ${retentionHealth.last_run.skipped_hold_count}).`
                : "No scheduled retention runs recorded yet."}
            </p>
          </div>
        ) : (
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>
            Retention worker summary unavailable.
          </p>
        )}
      </div>

      <div className="subpanel stack-sm">
        <strong style={{ fontSize: 14 }}>Data export &amp; legal drafts</strong>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          Download a JSON archive of your profile, contacts, emergency sessions, GPS points, evidence metadata, guardian grants, and audit logs.
        </p>
        <div className="row">
          <button type="button" className="button secondary sm" disabled={busy} onClick={() => void handleExportData()}>
            Export my data (JSON)
          </button>
          <Link href="/privacy" className="button secondary sm" style={{ textDecoration: "none" }}>
            Privacy Policy Draft
          </Link>
          <Link href="/terms" className="button secondary sm" style={{ textDecoration: "none" }}>
            Terms Draft
          </Link>
        </div>
      </div>

      <form className="danger-box stack-sm" onSubmit={handleDeleteAccount}>
        <strong>Danger zone — Delete account permanently</strong>
        <p style={{ margin: 0, fontSize: 12 }}>
          Deletes your authentication record, profile, trusted contacts, SOS history, guardian grants, and all private Storage evidence files.
        </p>
        <label className="label" htmlFor="delete-confirm" style={{ marginBottom: 0 }}>
          Type <span className="mono">{DELETE_PHRASE}</span> to confirm:
        </label>
        <input
          id="delete-confirm"
          className="field"
          value={confirmPhrase}
          onChange={(e) => setConfirmPhrase(e.target.value)}
          placeholder={DELETE_PHRASE}
        />
        <div className="row">
          <button
            type="submit"
            className="button danger sm"
            disabled={busy || Boolean(activeSession) || confirmPhrase.trim() !== DELETE_PHRASE}
          >
            {activeSession ? "End active SOS first" : "Permanently delete account"}
          </button>
        </div>
      </form>
    </section>
  );
}
