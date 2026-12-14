"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import type { Session, SupabaseClient, User } from "@supabase/supabase-js";
import { AccountPanel } from "../components/AccountPanel";
import { AuthPanel } from "../components/AuthPanel";
import { ContactsPanel } from "../components/ContactsPanel";
import { EvidencePanel } from "../components/EvidencePanel";
import { GuardianAccessPanel } from "../components/GuardianAccessPanel";
import { SosPanel } from "../components/SosPanel";
import { APP_NAME, buildMapCoordinatesUrl } from "../lib/config";
import { tryGetSupabaseBrowserClient } from "../lib/supabase";
import {
  classifyLocationFreshness,
  createInitialWhatsAppReadiness,
  isAuthSessionError,
  parseEdgeWhatsAppReadiness,
  type WhatsAppReadinessState,
} from "../lib/sos";
import { extractAuthCallbackError, readBrowserPlatformInfo } from "../lib/pwa";
import type {
  Contact,
  EmergencySession,
  EvidenceFile,
  GuardianAuditLog,
  GuardianGrant,
  GuardianInvitation,
  GuardianSharedGrantData,
  NotificationLog,
  PendingIncomingInvitation,
  ProfileData,
  RetentionHealth,
} from "../lib/types";

type DashboardTab = "sos" | "evidence" | "guardians" | "account";

const subscribeNoop = () => () => {};

async function fetchDashboardSnapshot(client: SupabaseClient, uid: string) {
  return Promise.all([
    client.from("profiles").select("id,full_name,phone_number,created_at").eq("id", uid).maybeSingle(),
    client.from("trusted_contacts").select("*").eq("owner_id", uid).order("slot", { ascending: true }),
    client
      .from("emergency_sessions")
      .select(
        "id,status,is_test_mode,location_status,recording_status,started_at,ended_at,last_location_at,last_latitude,last_longitude,last_accuracy_m,resolution_note",
      )
      .eq("owner_id", uid)
      .order("started_at", { ascending: false })
      .limit(10),
    client
      .from("notification_logs")
      .select(
        "id,session_id,contact_id,channel,status,is_test_mode,attempt_count,provider_message_id,provider_status,provider_error_code,error_message,sent_at,delivered_at,read_at,created_at",
      )
      .order("created_at", { ascending: false })
      .limit(30),
    client
      .from("evidence_files")
      .select(
        "id,session_id,owner_id,media_type,storage_path,duration_seconds,sha256,mime_type,file_size_bytes,consent_confirmed_at,retention_days,retention_until,retention_hold,retention_hold_reason,deletion_status,deletion_attempts,last_deletion_error,uploaded_at,created_at,deleted_at",
      )
      .eq("owner_id", uid)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(20),
    client.rpc("get_retention_health"),
    client
      .from("guardian_invitations")
      .select(
        "id,owner_id,invited_email,guardian_label,scope_view_sessions,scope_view_live_location,scope_view_location_history,scope_view_evidence,status,expires_at,accepted_by,accepted_at,revoked_at,created_at",
      )
      .eq("owner_id", uid)
      .order("created_at", { ascending: false })
      .limit(20),
    client
      .from("guardian_grants")
      .select(
        "id,owner_id,guardian_user_id,guardian_label,guardian_email,can_view_sessions,can_view_live_location,can_view_location_history,can_view_evidence,status,granted_at,revoked_at",
      )
      .eq("owner_id", uid)
      .order("granted_at", { ascending: false }),
    client
      .from("guardian_audit_logs")
      .select("id,owner_id,actor_user_id,grant_id,invitation_id,session_id,event_type,metadata,created_at")
      .eq("owner_id", uid)
      .order("created_at", { ascending: false })
      .limit(25),
    client.rpc("get_pending_guardian_invitations"),
    client.rpc("get_guardian_shared_data"),
  ]);
}

async function fetchEdgeWhatsAppReadiness(client: SupabaseClient): Promise<WhatsAppReadinessState> {
  try {
    const { data, error } = await client.functions.invoke("notify-whatsapp", { method: "GET" });
    return parseEdgeWhatsAppReadiness({ data, error });
  } catch {
    return parseEdgeWhatsAppReadiness({ data: null, error: { message: "Readiness check failed" } });
  }
}

export default function GuardianPage() {
  const isClient = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  const { client: supabase, error: configError } = isClient
    ? tryGetSupabaseBrowserClient()
    : { client: null, error: null };

  const inviteToken = isClient
    ? new URLSearchParams(window.location.search).get("invite")
    : null;
  const platform = readBrowserPlatformInfo();

  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(null);
  const [tab, setTab] = useState<DashboardTab | null>(null);
  const [showSystemDetails, setShowSystemDetails] = useState(false);
  const [isRecordingActive, setIsRecordingActive] = useState(false);

  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [sessions, setSessions] = useState<EmergencySession[]>([]);
  const [notificationLogs, setNotificationLogs] = useState<NotificationLog[]>([]);
  const [evidenceFiles, setEvidenceFiles] = useState<EvidenceFile[]>([]);
  const [retentionHealth, setRetentionHealth] = useState<RetentionHealth | null>(null);
  const [outgoingInvitations, setOutgoingInvitations] = useState<GuardianInvitation[]>([]);
  const [outgoingGrants, setOutgoingGrants] = useState<GuardianGrant[]>([]);
  const [incomingInvitations, setIncomingInvitations] = useState<PendingIncomingInvitation[]>([]);
  const [sharedData, setSharedData] = useState<GuardianSharedGrantData[]>([]);
  const [auditLogs, setAuditLogs] = useState<GuardianAuditLog[]>([]);

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [whatsappReadiness, setWhatsappReadiness] = useState<WhatsAppReadinessState>(
    createInitialWhatsAppReadiness,
  );

  const clearSignedInState = useCallback(() => {
    setProfile(null);
    setContacts([]);
    setSessions([]);
    setNotificationLogs([]);
    setEvidenceFiles([]);
    setRetentionHealth(null);
    setOutgoingInvitations([]);
    setOutgoingGrants([]);
    setIncomingInvitations([]);
    setSharedData([]);
    setAuditLogs([]);
    setWhatsappReadiness(createInitialWhatsAppReadiness());
  }, []);

  const handleAuthExpired = useCallback(() => {
    setSession(null);
    setUser(null);
    clearSignedInState();
    setError("Your sign-in session expired. Sign in again to continue.");
  }, [clearSignedInState]);

  const applyDashboardResults = useCallback(
    (results: Awaited<ReturnType<typeof fetchDashboardSnapshot>>) => {
      const [
        profileRes,
        contactsRes,
        sessionsRes,
        logsRes,
        evidenceRes,
        retentionRes,
        outInvRes,
        outGrantsRes,
        auditRes,
        pendingInvRes,
        sharedRes,
      ] = results;

      const firstAuthErr = [
        profileRes.error,
        contactsRes.error,
        sessionsRes.error,
        logsRes.error,
        evidenceRes.error,
        retentionRes.error,
        outInvRes.error,
        outGrantsRes.error,
        auditRes.error,
        pendingInvRes.error,
        sharedRes.error,
      ].find((err) => isAuthSessionError(err));

      if (firstAuthErr) {
        handleAuthExpired();
        return;
      }

      if (!profileRes.error && profileRes.data) setProfile(profileRes.data as ProfileData);
      if (contactsRes.error) setError(contactsRes.error.message);
      else setContacts((contactsRes.data ?? []) as Contact[]);

      if (sessionsRes.error) setError(sessionsRes.error.message);
      else setSessions((sessionsRes.data ?? []) as EmergencySession[]);

      if (!logsRes.error) setNotificationLogs((logsRes.data ?? []) as NotificationLog[]);
      if (!evidenceRes.error) setEvidenceFiles((evidenceRes.data ?? []) as EvidenceFile[]);
      if (!retentionRes.error && retentionRes.data) {
        setRetentionHealth(retentionRes.data as RetentionHealth);
      }
      if (!outInvRes.error) setOutgoingInvitations((outInvRes.data ?? []) as GuardianInvitation[]);
      if (!outGrantsRes.error) setOutgoingGrants((outGrantsRes.data ?? []) as GuardianGrant[]);
      if (!auditRes.error) setAuditLogs((auditRes.data ?? []) as GuardianAuditLog[]);
      if (!pendingInvRes.error) {
        setIncomingInvitations((pendingInvRes.data ?? []) as PendingIncomingInvitation[]);
      }
      if (!sharedRes.error && sharedRes.data?.grants) {
        setSharedData(sharedRes.data.grants as GuardianSharedGrantData[]);
      }
    },
    [handleAuthExpired],
  );

  const loadData = useCallback(async () => {
    if (!supabase) return;
    const { data: auth, error: sessionErr } = await supabase.auth.getSession();
    if (sessionErr) {
      setError(sessionErr.message);
      setAuthChecked(true);
      return;
    }

    setSession(auth.session);
    setUser(auth.session?.user ?? null);
    setAuthChecked(true);

    if (!auth.session?.user) {
      clearSignedInState();
      return;
    }

    const [results, readinessState] = await Promise.all([
      fetchDashboardSnapshot(supabase, auth.session.user.id),
      fetchEdgeWhatsAppReadiness(supabase),
    ]);
    setWhatsappReadiness(readinessState);
    applyDashboardResults(results);
  }, [applyDashboardResults, clearSignedInState, supabase]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;

    supabase.auth.getSession().then(async ({ data: auth, error: sessionErr }) => {
      if (!active) return;
      if (sessionErr) {
        setError(sessionErr.message);
        setAuthChecked(true);
        return;
      }

      if (!auth.session?.user) {
        const callbackErr = extractAuthCallbackError(window.location.href);
        if (callbackErr) {
          setAuthCallbackError(callbackErr);
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete("error");
          cleanUrl.searchParams.delete("error_description");
          cleanUrl.searchParams.delete("error_code");
          if (cleanUrl.hash.includes("error")) cleanUrl.hash = "";
          window.history.replaceState(window.history.state, "", cleanUrl.toString());
        }
        setSession(null);
        setUser(null);
        setAuthChecked(true);
        clearSignedInState();
        return;
      }

      setSession(auth.session);
      setUser(auth.session.user);
      setAuthChecked(true);
      setAuthCallbackError(null);

      const [results, readinessState] = await Promise.all([
        fetchDashboardSnapshot(supabase, auth.session.user.id),
        fetchEdgeWhatsAppReadiness(supabase),
      ]);
      if (active) {
        setWhatsappReadiness(readinessState);
        applyDashboardResults(results);
      }
    });

    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      setAuthChecked(true);
      if (!nextSession) {
        clearSignedInState();
      } else {
        setAuthCallbackError(null);
        window.setTimeout(() => void loadData(), 0);
      }
    });

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void supabase.auth.getSession();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      active = false;
      data.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [applyDashboardResults, clearSignedInState, loadData, supabase]);

  if (configError) {
    return (
      <main className="shell" style={{ maxWidth: 480, paddingTop: 70 }}>
        <div className="danger-box">{configError}</div>
      </main>
    );
  }

  if (!isClient || !authChecked || !supabase) {
    return (
      <main className="shell" style={{ maxWidth: 480, paddingTop: 70 }}>
        <div className="panel muted">Checking authentication session...</div>
      </main>
    );
  }

  if (!session || !user) {
    return (
      <AuthPanel
        supabase={supabase}
        pendingInviteToken={inviteToken}
        platform={platform}
        initialAuthError={authCallbackError}
      />
    );
  }

  const activeSession = sessions.find((s) => s.status === "active") ?? null;
  const activeTab: DashboardTab = tab ?? (inviteToken ? "guardians" : "sos");

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" />
              <circle cx="12" cy="11.5" r="2.2" fill="currentColor" />
            </svg>
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="brand">{APP_NAME}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {user.email ?? "Signed in"}
            </div>
          </div>
        </div>
        <div className="row">
          {platform.isStandalone && <span className="pill">PWA</span>}
          {isRecordingActive && (
            <span className="pill red">
              <span className="dot red" />
              REC LIVE
            </span>
          )}
          <button
            type="button"
            className="button secondary sm"
            onClick={() => void supabase.auth.signOut()}
          >
            Sign out
          </button>
        </div>
      </header>

      <div className="status-bar">
        <div className="row" style={{ gap: 7 }}>
          <span className="pill green">
            <span className="dot" />
            SOS Ready
          </span>
          {activeSession && (
            <span className="pill red">
              <span className="dot red" />
              {activeSession.is_test_mode ? "Test Active" : "SOS LIVE"}
            </span>
          )}
          <span className="pill amber">
            <span className={`dot ${whatsappReadiness.checked && whatsappReadiness.dispatchPermitted ? "" : "amber"}`} />
            {!whatsappReadiness.checked
              ? "Checking WhatsApp"
              : whatsappReadiness.dispatchPermitted
                ? "Edge dispatch on"
                : "WhatsApp off"}
          </span>
        </div>
        <button
          type="button"
          className="button secondary sm"
          onClick={() => setShowSystemDetails((prev) => !prev)}
          aria-expanded={showSystemDetails}
        >
          {showSystemDetails ? "Hide details" : "System status"}
        </button>
      </div>

      {showSystemDetails && (
        <div className="notice" role="status" style={{ marginBottom: 16 }}>
          <strong>{whatsappReadiness.note}</strong>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Edge switch: {whatsappReadiness.dispatchSwitchEnabled ? "Enabled" : "Disabled"} · Provider config:{" "}
            {whatsappReadiness.providerConfigPresent ? "Present" : "Missing"} · Meta approval: Unverified by env · Foreground GPS &amp; recording run only while open and unlocked.
          </div>
        </div>
      )}

      {message && (
        <div className="ok-box" role="status" aria-live="polite" style={{ marginBottom: 14 }}>
          {message}
        </div>
      )}
      {error && (
        <div className="danger-box" role="alert" aria-live="assertive" style={{ marginBottom: 14 }}>
          {error}
        </div>
      )}

      <nav className="nav-tabs" aria-label="Dashboard sections">
        <button
          type="button"
          className={`nav-tab ${activeTab === "sos" ? "active" : ""}`}
          onClick={() => setTab("sos")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="3" fill="currentColor" />
          </svg>
          <span className="nav-tab-label">SOS</span>
          {activeSession && <span className="dot red" aria-label="Active session" />}
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === "evidence" ? "active" : ""}`}
          onClick={() => setTab("evidence")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
            <rect x="3" y="6" width="13" height="12" rx="2.5" />
            <path d="M16 10l5-3v10l-5-3z" />
          </svg>
          <span className="nav-tab-label">Evidence</span>
          {evidenceFiles.length > 0 && <span className="badge-count">{evidenceFiles.length}</span>}
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === "guardians" ? "active" : ""}`}
          onClick={() => setTab("guardians")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
            <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" />
          </svg>
          <span className="nav-tab-label">Guardians</span>
          {incomingInvitations.length > 0 && (
            <span className="badge-count">{incomingInvitations.length}</span>
          )}
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === "account" ? "active" : ""}`}
          onClick={() => setTab("account")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
            <circle cx="12" cy="8" r="4" />
            <path d="M4 20c1.8-3.5 5-5 8-5s6.2 1.5 8 5" />
          </svg>
          <span className="nav-tab-label">Privacy</span>
        </button>
      </nav>

      {/* Keep SosPanel and EvidencePanel mounted while hidden so active GPS watchPosition & MediaRecorder never unmount on tab switches. */}
      <div className="tab-pane" hidden={activeTab !== "sos"} key={activeTab === "sos" ? "sos-active" : "sos-bg"}>
        <div className="grid">
          <SosPanel
            supabase={supabase}
            userId={user.id}
            activeSession={activeSession}
            contacts={contacts}
            notificationLogs={notificationLogs}
            whatsappReadiness={whatsappReadiness}
            platform={platform}
            onRefresh={loadData}
            onAuthExpired={handleAuthExpired}
            onStatusMessage={setMessage}
            onErrorMessage={setError}
          />
          <ContactsPanel
            supabase={supabase}
            userId={user.id}
            contacts={contacts}
            onRefresh={loadData}
            onAuthExpired={handleAuthExpired}
            onStatusMessage={setMessage}
            onErrorMessage={setError}
          />
        </div>

        <section className="panel stack" style={{ marginTop: 16 }}>
          <div className="row between">
            <div>
              <div className="eyebrow">Activity</div>
              <h2 style={{ margin: "4px 0 0", fontSize: 18 }}>Recent emergency sessions</h2>
            </div>
            <button type="button" className="button secondary sm" onClick={() => void loadData()}>
              Refresh
            </button>
          </div>
          {sessions.length === 0 ? (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              No emergency sessions recorded yet.
            </p>
          ) : (
            sessions.map((item) => {
              const freshness = classifyLocationFreshness(item.last_location_at);
              return (
                <div className="contact" key={item.id}>
                  <div>
                    <div className="row">
                      <strong>{item.status.toUpperCase()}</strong>
                      {item.is_test_mode && <span className="pill amber">TEST MODE</span>}
                      <span className="pill" style={{ padding: "2px 8px", fontSize: 11 }}>
                        {item.location_status.replace("_", " ")}
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                      Started {new Date(item.started_at).toLocaleString()}
                      {item.ended_at ? ` · Ended ${new Date(item.ended_at).toLocaleString()}` : ""}
                    </div>
                    {item.resolution_note && (
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        Note: {item.resolution_note}
                      </div>
                    )}
                    {item.last_latitude !== null && item.last_longitude !== null && (
                      <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                        {freshness.label} ·{" "}
                        <a
                          target="_blank"
                          rel="noreferrer"
                          href={buildMapCoordinatesUrl(item.last_latitude, item.last_longitude)}
                        >
                          Open location ↗
                        </a>
                      </div>
                    )}
                  </div>
                  <span className="pill mono">{item.id.slice(0, 8)}</span>
                </div>
              );
            })
          )}
        </section>
      </div>

      <div className="tab-pane" hidden={activeTab !== "evidence"}>
        <EvidencePanel
          supabase={supabase}
          userId={user.id}
          activeSession={activeSession}
          evidenceFiles={evidenceFiles}
          retentionHealth={retentionHealth}
          onRefresh={loadData}
          onAuthExpired={handleAuthExpired}
          onStatusMessage={setMessage}
          onErrorMessage={setError}
          onRecordingStateChange={setIsRecordingActive}
        />
      </div>

      <div className="tab-pane" hidden={activeTab !== "guardians"}>
        <GuardianAccessPanel
          supabase={supabase}
          userId={user.id}
          initialInviteToken={inviteToken}
          outgoingInvitations={outgoingInvitations}
          outgoingGrants={outgoingGrants}
          incomingInvitations={incomingInvitations}
          sharedData={sharedData}
          auditLogs={auditLogs}
          onRefresh={loadData}
          onAuthExpired={handleAuthExpired}
          onStatusMessage={setMessage}
          onErrorMessage={setError}
        />
      </div>

      <div className="tab-pane" hidden={activeTab !== "account"}>
        <AccountPanel
          supabase={supabase}
          userId={user.id}
          userEmail={user.email ?? ""}
          profile={profile}
          activeSession={activeSession}
          retentionHealth={retentionHealth}
          onRefresh={loadData}
          onAuthExpired={handleAuthExpired}
          onStatusMessage={setMessage}
          onErrorMessage={setError}
        />
      </div>

      {!platform.isStandalone && platform.isIOSSafari && (
        <div className="subpanel" style={{ fontSize: 12, marginTop: 16 }}>
          <strong>Install on iPhone:</strong> Tap <strong>Share</strong> → <strong>Add to Home Screen</strong>. Sign in again inside the Home Screen icon using your verification code or callback link.
        </div>
      )}

      <footer className="muted" style={{ fontSize: 12, marginTop: 22, lineHeight: 1.6 }}>
        Personal safety tool, not emergency dispatch. Foreground-only web GPS stops if locked or backgrounded.{" "}
        <Link href="/privacy" style={{ color: "#e2e8f0" }}>Privacy Draft</Link> ·{" "}
        <Link href="/terms" style={{ color: "#e2e8f0" }}>Terms Draft</Link>
      </footer>
    </main>
  );
}
