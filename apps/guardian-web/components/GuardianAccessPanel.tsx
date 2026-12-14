"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  GUARDIAN_INVITE_EXPIRY_OPTIONS,
  SIGNED_EVIDENCE_TTL_SECONDS,
  buildMapCoordinatesUrl,
} from "../lib/config";
import {
  buildGuardianInviteLink,
  formatScopeBadges,
  validateGuardianInviteInput,
} from "../lib/guardian";
import { classifyLocationFreshness, isAuthSessionError } from "../lib/sos";
import type {
  GuardianAuditLog,
  GuardianGrant,
  GuardianInvitation,
  GuardianSharedGrantData,
  PendingIncomingInvitation,
} from "../lib/types";

interface GuardianAccessPanelProps {
  supabase: SupabaseClient;
  userId: string;
  initialInviteToken: string | null;
  outgoingInvitations: GuardianInvitation[];
  outgoingGrants: GuardianGrant[];
  incomingInvitations: PendingIncomingInvitation[];
  sharedData: GuardianSharedGrantData[];
  auditLogs: GuardianAuditLog[];
  onRefresh: () => Promise<void>;
  onAuthExpired: () => void;
  onStatusMessage: (msg: string) => void;
  onErrorMessage: (err: string) => void;
}

export function GuardianAccessPanel({
  supabase,
  initialInviteToken,
  outgoingInvitations,
  outgoingGrants,
  incomingInvitations,
  sharedData,
  auditLogs,
  onRefresh,
  onAuthExpired,
  onStatusMessage,
  onErrorMessage,
}: GuardianAccessPanelProps) {
  const [subTab, setSubTab] = useState<"owner" | "guardian">(
    initialInviteToken || incomingInvitations.length > 0 ? "guardian" : "owner",
  );

  // Invite creation state
  const [inviteEmail, setInviteEmail] = useState("");
  const [guardianLabel, setGuardianLabel] = useState("");
  const [scopeSessions, setScopeSessions] = useState(true);
  const [scopeLiveLoc, setScopeLiveLoc] = useState(true);
  const [scopeLocHistory, setScopeLocHistory] = useState(false);
  const [scopeEvidence, setScopeEvidence] = useState(false);
  const [expiresHours, setExpiresHours] = useState(168);
  const [generatedInvite, setGeneratedInvite] = useState<{
    token: string;
    email: string;
    expiresAt: string;
  } | null>(null);

  // Incoming token input & clock for expiry display
  const [manualToken, setManualToken] = useState(initialInviteToken ?? "");
  const [confirmRevokeGrantId, setConfirmRevokeGrantId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  async function handleCreateInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onErrorMessage("");
    onStatusMessage("");

    const validated = validateGuardianInviteInput({
      email: inviteEmail,
      label: guardianLabel,
      scopes: {
        viewSessions: scopeSessions,
        viewLiveLocation: scopeLiveLoc,
        viewLocationHistory: scopeLocHistory,
        viewEvidence: scopeEvidence,
      },
    });

    if (!validated.ok) {
      onErrorMessage(validated.error);
      return;
    }

    setBusy(true);
    const { data, error } = await supabase.rpc("create_guardian_invitation", {
      p_invited_email: validated.email,
      p_guardian_label: validated.label,
      p_scope_view_sessions: validated.scopes.viewSessions,
      p_scope_view_live_location: validated.scopes.viewLiveLocation,
      p_scope_view_location_history: validated.scopes.viewLocationHistory,
      p_scope_view_evidence: validated.scopes.viewEvidence,
      p_expires_hours: expiresHours,
    });

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else if (data?.invite_token) {
      setGeneratedInvite({
        token: data.invite_token,
        email: data.invited_email,
        expiresAt: data.expires_at,
      });
      setInviteEmail("");
      setGuardianLabel("");
      onStatusMessage(
        `Guardian invitation created for ${data.invited_email}. Share the one-time link or wait for them to sign in and accept.`,
      );
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleRevokeInvitation(invitationId: string) {
    setBusy(true);
    onErrorMessage("");
    const { error } = await supabase.rpc("revoke_guardian_invitation", {
      p_invitation_id: invitationId,
    });
    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage("Invitation revoked.");
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleSweepExpired() {
    setBusy(true);
    onErrorMessage("");
    const { data, error } = await supabase.rpc("expire_overdue_guardian_invitations");
    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage(`Marked ${data ?? 0} overdue invitation(s) as expired.`);
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleToggleGrantScope(grant: GuardianGrant, field: keyof Pick<
    GuardianGrant,
    "can_view_sessions" | "can_view_live_location" | "can_view_location_history" | "can_view_evidence"
  >) {
    const next = {
      sessions: field === "can_view_sessions" ? !grant.can_view_sessions : grant.can_view_sessions,
      live: field === "can_view_live_location" ? !grant.can_view_live_location : grant.can_view_live_location,
      history: field === "can_view_location_history" ? !grant.can_view_location_history : grant.can_view_location_history,
      evidence: field === "can_view_evidence" ? !grant.can_view_evidence : grant.can_view_evidence,
    };

    setBusy(true);
    onErrorMessage("");
    const { error } = await supabase.rpc("update_guardian_grant_scopes", {
      p_grant_id: grant.id,
      p_can_view_sessions: next.sessions || next.live || next.history || next.evidence,
      p_can_view_live_location: next.live,
      p_can_view_location_history: next.history,
      p_can_view_evidence: next.evidence,
    });

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage(`Updated guardian scope for ${grant.guardian_label}.`);
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleRevokeGrant(grantId: string, label: string) {
    setBusy(true);
    onErrorMessage("");
    const { error } = await supabase.rpc("revoke_guardian_grant", { p_grant_id: grantId });
    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      setConfirmRevokeGrantId(null);
      onStatusMessage(`Access revoked for ${label}.`);
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleAcceptInvitation(invitationId: string | null, token: string | null) {
    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const { error } = await supabase.rpc("accept_guardian_invitation", {
      p_invitation_id: invitationId,
      p_token: token,
    });

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      setManualToken("");
      onStatusMessage("Guardian invitation accepted. Scoped emergency view is now active.");
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleDeclineInvitation(invitationId: string) {
    setBusy(true);
    onErrorMessage("");
    const { error } = await supabase.rpc("decline_guardian_invitation", {
      p_invitation_id: invitationId,
    });
    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage("Guardian invitation declined.");
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleOpenSharedEvidence(evidenceId: string, storagePath: string) {
    setBusy(true);
    onErrorMessage("");
    const { error: auditErr } = await supabase.rpc("record_guardian_evidence_view", {
      p_evidence_id: evidenceId,
    });
    if (auditErr) {
      onErrorMessage(auditErr.message);
      setBusy(false);
      return;
    }
    const { data, error } = await supabase.storage
      .from("emergency-evidence")
      .createSignedUrl(storagePath, SIGNED_EVIDENCE_TTL_SECONDS);
    if (error || !data?.signedUrl) {
      onErrorMessage(error?.message ?? "Could not generate signed URL.");
    } else {
      window.open(data.signedUrl, "_blank", "noopener,noreferrer");
    }
    setBusy(false);
  }

  const activeOutgoingGrants = outgoingGrants.filter((g) => g.status === "active");

  return (
    <section className="panel stack" aria-labelledby="guardian-access-heading">
      <div className="row between">
        <div>
          <div className="eyebrow">Consent &amp; scoped sharing</div>
          <h2 id="guardian-access-heading" style={{ margin: "6px 0 0" }}>
            Guardian access control
          </h2>
        </div>
        <div className="row">
          <button
            type="button"
            className={`tab ${subTab === "owner" ? "active" : ""}`}
            onClick={() => setSubTab("owner")}
          >
            Share my status ({activeOutgoingGrants.length})
          </button>
          <button
            type="button"
            className={`tab ${subTab === "guardian" ? "active" : ""}`}
            onClick={() => setSubTab("guardian")}
          >
            Guardian view ({sharedData.length}
            {incomingInvitations.length > 0 ? ` · ${incomingInvitations.length} pending` : ""})
          </button>
        </div>
      </div>

      <p className="muted" style={{ fontSize: 13, margin: 0 }}>
        Guardians only see information after accepting an explicit email invitation, strictly within the permissions you grant. Being listed as a WhatsApp trusted contact never grants dashboard access.
      </p>

      {subTab === "owner" ? (
        <div className="stack">
          <form className="subpanel stack" onSubmit={handleCreateInvitation}>
            <strong style={{ fontSize: 14 }}>Invite a trusted guardian</strong>
            <div className="grid">
              <div>
                <label className="label" htmlFor="guardian-email">Guardian email</label>
                <input
                  id="guardian-email"
                  className="field"
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="guardian@example.com"
                />
              </div>
              <div>
                <label className="label" htmlFor="guardian-label">Display label</label>
                <input
                  id="guardian-label"
                  className="field"
                  required
                  value={guardianLabel}
                  onChange={(e) => setGuardianLabel(e.target.value)}
                  placeholder="Sister / Partner"
                />
              </div>
            </div>

            <div className="stack-sm">
              <span className="label" style={{ margin: 0 }}>Explicit permission scopes</span>
              <label className="row" style={{ fontSize: 13 }}>
                <input type="checkbox" checked={scopeSessions} onChange={(e) => setScopeSessions(e.target.checked)} />
                <span>View SOS session status (active/resolved)</span>
              </label>
              <label className="row" style={{ fontSize: 13 }}>
                <input type="checkbox" checked={scopeLiveLoc} onChange={(e) => setScopeLiveLoc(e.target.checked)} />
                <span>View latest GPS coordinates</span>
              </label>
              <label className="row" style={{ fontSize: 13 }}>
                <input type="checkbox" checked={scopeLocHistory} onChange={(e) => setScopeLocHistory(e.target.checked)} />
                <span>View GPS location history trail</span>
              </label>
              <label className="row" style={{ fontSize: 13 }}>
                <input type="checkbox" checked={scopeEvidence} onChange={(e) => setScopeEvidence(e.target.checked)} />
                <span>View recorded audio/video evidence</span>
              </label>
            </div>

            <div className="row between">
              <div>
                <label className="label" htmlFor="invite-expiry">Invitation expires in</label>
                <select
                  id="invite-expiry"
                  className="field"
                  style={{ width: "auto" }}
                  value={expiresHours}
                  onChange={(e) => setExpiresHours(Number(e.target.value))}
                >
                  {GUARDIAN_INVITE_EXPIRY_OPTIONS.map((opt) => (
                    <option key={opt.hours} value={opt.hours}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <button className="button" type="submit" disabled={busy}>
                {busy ? "Creating..." : "Create invitation"}
              </button>
            </div>
          </form>

          {generatedInvite && (
            <div className="ok-box stack-sm">
              <strong>One-time invite link generated for {generatedInvite.email}</strong>
              <span style={{ fontSize: 12 }}>
                Expires {new Date(generatedInvite.expiresAt).toLocaleString()}. Copy and send this securely; the raw token cannot be retrieved again once dismissed.
              </span>
              <div className="mono" style={{ background: "#0b1710", padding: 8, borderRadius: 8 }}>
                {typeof window !== "undefined"
                  ? buildGuardianInviteLink(window.location.origin, generatedInvite.token)
                  : generatedInvite.token}
              </div>
              <div className="row">
                <button
                  type="button"
                  className="button sm"
                  onClick={() => {
                    const url = buildGuardianInviteLink(window.location.origin, generatedInvite.token);
                    void navigator.clipboard?.writeText(url);
                    onStatusMessage("Invite link copied to clipboard.");
                  }}
                >
                  Copy invite link
                </button>
                <button
                  type="button"
                  className="button secondary sm"
                  onClick={() => setGeneratedInvite(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <div className="subpanel stack-sm">
            <div className="row between">
              <strong style={{ fontSize: 13 }}>Active guardian grants ({activeOutgoingGrants.length})</strong>
            </div>
            {activeOutgoingGrants.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                No one currently has guardian access to your account.
              </p>
            ) : (
              activeOutgoingGrants.map((grant) => (
                <div className="contact" key={grant.id}>
                  <div className="stack-sm" style={{ flex: "1 1 240px" }}>
                    <div>
                      <strong>{grant.guardian_label}</strong>{" "}
                      <span className="mono muted">({grant.guardian_email})</span>
                    </div>
                    <div className="row" style={{ fontSize: 12 }}>
                      <label className="row" style={{ gap: 5 }}>
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={grant.can_view_sessions}
                          onChange={() => void handleToggleGrantScope(grant, "can_view_sessions")}
                        />
                        Sessions
                      </label>
                      <label className="row" style={{ gap: 5 }}>
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={grant.can_view_live_location}
                          onChange={() => void handleToggleGrantScope(grant, "can_view_live_location")}
                        />
                        Live GPS
                      </label>
                      <label className="row" style={{ gap: 5 }}>
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={grant.can_view_location_history}
                          onChange={() => void handleToggleGrantScope(grant, "can_view_location_history")}
                        />
                        GPS history
                      </label>
                      <label className="row" style={{ gap: 5 }}>
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={grant.can_view_evidence}
                          onChange={() => void handleToggleGrantScope(grant, "can_view_evidence")}
                        />
                        Evidence
                      </label>
                    </div>
                  </div>
                  {confirmRevokeGrantId === grant.id ? (
                    <div className="row confirm-drawer">
                      <button
                        type="button"
                        className="button danger sm"
                        disabled={busy}
                        onClick={() => void handleRevokeGrant(grant.id, grant.guardian_label)}
                      >
                        Confirm revoke
                      </button>
                      <button
                        type="button"
                        className="button secondary sm"
                        disabled={busy}
                        onClick={() => setConfirmRevokeGrantId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="button danger sm"
                      disabled={busy}
                      onClick={() => setConfirmRevokeGrantId(grant.id)}
                    >
                      Revoke access
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="subpanel stack-sm">
            <div className="row between">
              <strong style={{ fontSize: 13 }}>Sent invitations ({outgoingInvitations.length})</strong>
              <button type="button" className="button secondary sm" disabled={busy} onClick={() => void handleSweepExpired()}>
                Expire overdue
              </button>
            </div>
            {outgoingInvitations.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                No guardian invitations sent.
              </p>
            ) : (
              outgoingInvitations.map((inv) => {
                const isExpiredClock = inv.status === "pending" && Date.parse(inv.expires_at) <= nowMs;
                const displayStatus = isExpiredClock ? "expired" : inv.status;
                return (
                  <div className="contact" key={inv.id}>
                    <div>
                      <strong>{inv.guardian_label}</strong>{" "}
                      <span className="mono muted">({inv.invited_email})</span>
                      <div className="muted" style={{ fontSize: 12 }}>
                        Status: <strong>{displayStatus}</strong> · Expires {new Date(inv.expires_at).toLocaleString()}
                      </div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        Scopes:{" "}
                        {formatScopeBadges({
                          viewSessions: inv.scope_view_sessions,
                          viewLiveLocation: inv.scope_view_live_location,
                          viewLocationHistory: inv.scope_view_location_history,
                          viewEvidence: inv.scope_view_evidence,
                        }).join(", ")}
                      </div>
                    </div>
                    {inv.status === "pending" && !isExpiredClock && (
                      <button
                        type="button"
                        className="button secondary sm"
                        disabled={busy}
                        onClick={() => void handleRevokeInvitation(inv.id)}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <details className="subpanel">
            <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 700 }}>
              Security &amp; guardian access audit log ({auditLogs.length})
            </summary>
            <div className="stack-sm" style={{ marginTop: 10 }}>
              {auditLogs.length === 0 ? (
                <p className="muted" style={{ fontSize: 12, margin: 0 }}>No audit entries recorded yet.</p>
              ) : (
                auditLogs.map((entry) => (
                  <div key={entry.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 6, fontSize: 12 }}>
                    <div className="row between">
                      <strong>{entry.event_type}</strong>
                      <span className="muted">{new Date(entry.created_at).toLocaleString()}</span>
                    </div>
                    {Object.keys(entry.metadata ?? {}).length > 0 && (
                      <div className="mono muted" style={{ fontSize: 11 }}>
                        {JSON.stringify(entry.metadata)}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </details>
        </div>
      ) : (
        <div className="stack">
          <div className="subpanel stack-sm">
            <strong style={{ fontSize: 14 }}>Pending invitations for your email ({incomingInvitations.length})</strong>
            {incomingInvitations.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                No pending invitations for your signed-in email address.
              </p>
            ) : (
              incomingInvitations.map((inv) => (
                <div className="contact" key={inv.id}>
                  <div>
                    <strong>{inv.owner_name}</strong> invited you as <strong>{inv.guardian_label}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Requested scopes:{" "}
                      {formatScopeBadges({
                        viewSessions: inv.scope_view_sessions,
                        viewLiveLocation: inv.scope_view_live_location,
                        viewLocationHistory: inv.scope_view_location_history,
                        viewEvidence: inv.scope_view_evidence,
                      }).join(", ")}
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      Expires {new Date(inv.expires_at).toLocaleString()}
                    </div>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="button sm"
                      disabled={busy}
                      onClick={() => void handleAcceptInvitation(inv.id, null)}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="button secondary sm"
                      disabled={busy}
                      onClick={() => void handleDeclineInvitation(inv.id)}
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))
            )}

            <div className="row" style={{ marginTop: 8 }}>
              <input
                className="field"
                style={{ flex: "1 1 220px" }}
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="Paste invite token (requires matching signed-in email)"
                aria-label="Guardian invite token"
              />
              <button
                type="button"
                className="button secondary sm"
                disabled={busy || !manualToken.trim()}
                onClick={() => void handleAcceptInvitation(null, manualToken.trim())}
              >
                Accept with token
              </button>
            </div>
          </div>

          <div className="stack">
            <strong style={{ fontSize: 14 }}>Accounts sharing status with you ({sharedData.length})</strong>
            {sharedData.length === 0 ? (
              <div className="subpanel muted" style={{ fontSize: 13 }}>
                You do not have active guardian access to any account.
              </div>
            ) : (
              sharedData.map((grant) => (
                <div className="subpanel stack" key={grant.grant_id}>
                  <div className="row between">
                    <div>
                      <strong>{grant.owner_name}</strong>
                      <div className="muted" style={{ fontSize: 12 }}>
                        Granted {new Date(grant.granted_at).toLocaleDateString()} · Scopes:{" "}
                        {formatScopeBadges({
                          viewSessions: grant.can_view_sessions,
                          viewLiveLocation: grant.can_view_live_location,
                          viewLocationHistory: grant.can_view_location_history,
                          viewEvidence: grant.can_view_evidence,
                        }).join(", ")}
                      </div>
                    </div>
                    {confirmRevokeGrantId === grant.grant_id ? (
                      <div className="row confirm-drawer">
                        <button
                          type="button"
                          className="button danger sm"
                          disabled={busy}
                          onClick={() => void handleRevokeGrant(grant.grant_id, grant.owner_name)}
                        >
                          Confirm revoke
                        </button>
                        <button
                          type="button"
                          className="button secondary sm"
                          disabled={busy}
                          onClick={() => setConfirmRevokeGrantId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="button secondary sm"
                        disabled={busy}
                        onClick={() => setConfirmRevokeGrantId(grant.grant_id)}
                      >
                        Leave / Revoke
                      </button>
                    )}
                  </div>

                  {!grant.can_view_sessions ? (
                    <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                      Session visibility is disabled by the account owner.
                    </p>
                  ) : grant.sessions.length === 0 ? (
                    <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                      No emergency sessions recorded for this account.
                    </p>
                  ) : (
                    grant.sessions.map((session) => {
                      const freshness = classifyLocationFreshness(session.last_location_at);
                      return (
                        <div key={session.id} className="contact">
                          <div className="stack-sm" style={{ width: "100%" }}>
                            <div className="row between">
                              <div className="row">
                                <strong>{session.status.toUpperCase()}</strong>
                                {session.is_test_mode && <span className="pill amber">TEST MODE</span>}
                              </div>
                              <span className="muted" style={{ fontSize: 12 }}>
                                {new Date(session.started_at).toLocaleString()}
                              </span>
                            </div>

                            {grant.can_view_live_location ? (
                              <div className="muted" style={{ fontSize: 12 }}>
                                GPS freshness: {freshness.label}
                                {session.last_latitude !== null && session.last_longitude !== null && (
                                  <>
                                    {" · "}
                                    <a
                                      target="_blank"
                                      rel="noreferrer"
                                      href={buildMapCoordinatesUrl(session.last_latitude, session.last_longitude)}
                                    >
                                      Open coordinates ↗
                                    </a>
                                  </>
                                )}
                              </div>
                            ) : (
                              <div className="muted" style={{ fontSize: 12 }}>
                                Live coordinates are hidden (not authorized in this grant).
                              </div>
                            )}

                            {grant.can_view_location_history && session.location_points.length > 0 && (
                              <div className="muted" style={{ fontSize: 11 }}>
                                Location trail points: {session.location_points.length} captured (latest{" "}
                                {new Date(session.location_points[0].captured_at).toLocaleTimeString()})
                              </div>
                            )}

                            {grant.can_view_evidence && session.evidence_files.length > 0 && (
                              <div className="row" style={{ marginTop: 4 }}>
                                {session.evidence_files.map((ef) => (
                                  <button
                                    key={ef.id}
                                    type="button"
                                    className="button secondary sm"
                                    disabled={busy}
                                    onClick={() => void handleOpenSharedEvidence(ef.id, ef.storage_path)}
                                  >
                                    Open {ef.media_type} evidence
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
}
