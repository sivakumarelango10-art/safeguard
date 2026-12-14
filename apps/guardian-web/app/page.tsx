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

    // iOS standalone PWAs suspend background timers; re-check auth session cleanly when returning to foreground.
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
      <main className="shell" style={{ maxWidth: 540, paddingTop: 70 }}>
        <div className="danger-box">{configError}</div>
      </main>
    );
  }

  if (!isClient || !authChecked || !supabase) {
    return (
      <main className="shell" style={{ maxWidth: 540, paddingTop: 70 }}>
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
        <div>
          <div className="brand">SAFEGUARD</div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            GUARDIAN CONSOLE · {user.email ?? "Signed in"}
          </div>
        </div>
        <div className="row">
          {platform.isStandalone && (
            <span className="pill">Home Screen mode</span>
          )}
          <span className="pill green">
            <span className="dot" />
            Authenticated
          </span>
          <button
            type="button"
            className="button secondary sm"
            onClick={() => void supabase.auth.signOut()}
          >
            Sign out
          </button>
        </div>
      </header>

      <section className="stack-sm" style={{ marginBottom: 20 }}>
        <div className="eyebrow">Personal safety network</div>
        <h1 style={{ fontSize: "clamp(28px, 5vw, 44px)", lineHeight: 1.08, margin: 0 }}>
          Your safety, connected.
        </h1>
        <p className="muted" style={{ margin: 0 }}>
          Manage trusted contacts, monitor emergency sessions, record consent-based evidence, and control guardian access.
        </p>
      </section>

      <div className="notice" role="status" style={{ marginBottom: 18 }}>
        <strong>
          Operational status:{" "}
          {!whatsappReadiness.checked
            ? "Checking Edge Function WhatsApp availability — Emergency SOS & GPS tracking remain available"
            : whatsappReadiness.dispatchPermitted
              ? "Limited rollout configured — Emergency SOS active; Edge WhatsApp dispatch permitted (Meta approval unverified)"
              : whatsappReadiness.reason === "provider_config_missing"
                ? "Emergency SOS & GPS tracking active — WhatsApp provider config missing on Edge Function"
                : whatsappReadiness.reason === "verification_unavailable"
                  ? "Emergency SOS & GPS tracking active — Edge Function WhatsApp readiness unverified"
                  : "Emergency SOS & GPS tracking active — WhatsApp alerts disabled on Edge Function"}
        </strong>
        <div style={{ fontSize: 12, marginTop: 4 }}>
          {whatsappReadiness.checked && whatsappReadiness.dispatchPermitted
            ? "Edge Function dispatch switch is enabled and provider credentials are present, but Meta sender status and WhatsApp template approval are not verified by environment variables. Browser GPS and MediaRecorder run only while this tab remains active and unlocked. For immediate danger in India, call 112 directly."
            : "SOS sessions record your location and remain visible to authorized Guardians, while trusted contacts will not receive automated WhatsApp messages. Browser GPS and MediaRecorder work only while this tab stays active. For immediate danger in India, call 112 directly."}
        </div>
      </div>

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

      <nav className="tabs" aria-label="Dashboard sections">
        <button
          type="button"
          className={`tab ${activeTab === "sos" ? "active" : ""}`}
          onClick={() => setTab("sos")}
        >
          SOS &amp; Contacts
          {activeSession ? (activeSession.is_test_mode ? " (Test Active)" : " (ACTIVE)") : ""}
        </button>
        <button
          type="button"
          className={`tab ${activeTab === "evidence" ? "active" : ""}`}
          onClick={() => setTab("evidence")}
        >
          Evidence ({evidenceFiles.length})
        </button>
        <button
          type="button"
          className={`tab ${activeTab === "guardians" ? "active" : ""}`}
          onClick={() => setTab("guardians")}
        >
          Guardian Access
          {incomingInvitations.length > 0 ? ` (${incomingInvitations.length} invite)` : ""}
        </button>
        <button
          type="button"
          className={`tab ${activeTab === "account" ? "active" : ""}`}
          onClick={() => setTab("account")}
        >
          Account &amp; Privacy
        </button>
      </nav>

      {activeTab === "sos" && (
        <>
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

          <section className="panel stack" style={{ marginTop: 18 }}>
            <div className="row between">
              <div>
                <div className="eyebrow">Activity</div>
                <h2 style={{ margin: "6px 0 0" }}>Recent emergency sessions</h2>
              </div>
              <button type="button" className="button secondary sm" onClick={() => void loadData()}>
                Refresh
              </button>
            </div>
            {sessions.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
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
                            href={`https://maps.google.com/?q=${item.last_latitude},${item.last_longitude}`}
                          >
                            Open last location ↗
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
        </>
      )}

      {activeTab === "evidence" && (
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
        />
      )}

      {activeTab === "guardians" && (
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
      )}

      {activeTab === "account" && (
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
      )}

      {!platform.isStandalone && platform.isIOSSafari && (
        <div className="subpanel" style={{ fontSize: 12, marginTop: 18 }}>
          <strong>Install on iPhone Home Screen:</strong> Tap <strong>Share</strong> in Safari and choose{" "}
          <strong>Add to Home Screen</strong>. Sign in again inside the Home Screen app using your verification code or callback link (Apple isolates Safari storage from Home Screen PWAs).
        </div>
      )}

      <footer className="muted" style={{ fontSize: 12, marginTop: 26, lineHeight: 1.6 }}>
        SAFEGUARD is a personal-safety aid, not a replacement for emergency services (dial 112 in India). Browser and Home Screen PWA geolocation runs strictly in the foreground while open and unlocked. Verify notification delivery independently, configure retention policies, and complete physical iPhone testing before relying on this system.{" "}
        <Link href="/privacy" style={{ color: "#d4d4d8" }}>Privacy Draft</Link> ·{" "}
        <Link href="/terms" style={{ color: "#d4d4d8" }}>Terms Draft</Link>
      </footer>
    </main>
  );
}
