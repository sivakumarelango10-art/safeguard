"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  classifyLocationFreshness,
  enqueuePendingLocationPoint,
  formatNotificationStatus,
  generateIdempotencyKey,
  isAuthSessionError,
  type PendingLocationPoint,
} from "../lib/sos";
import type { Contact, EmergencySession, NotificationLog, SessionLocationStatus } from "../lib/types";

interface SosPanelProps {
  supabase: SupabaseClient;
  userId: string;
  activeSession: EmergencySession | null;
  contacts: Contact[];
  notificationLogs: NotificationLog[];
  onRefresh: () => Promise<void>;
  onAuthExpired: () => void;
  onStatusMessage: (msg: string) => void;
  onErrorMessage: (err: string) => void;
}

export function SosPanel({
  supabase,
  userId,
  activeSession,
  contacts,
  notificationLogs,
  onRefresh,
  onAuthExpired,
  onStatusMessage,
  onErrorMessage,
}: SosPanelProps) {
  const [safeTestMode, setSafeTestMode] = useState(true);
  const [confirmingStart, setConfirmingStart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resolutionNote, setResolutionNote] = useState("");
  const [geoPermission, setGeoPermission] = useState<string>(() =>
    typeof navigator !== "undefined" && !navigator.geolocation ? "unavailable" : "unknown",
  );
  const [trackingOverride, setTrackingOverride] = useState<{
    sessionId: string;
    status: SessionLocationStatus;
  } | null>(null);
  const trackingState: SessionLocationStatus =
    activeSession && trackingOverride?.sessionId === activeSession.id
      ? trackingOverride.status
      : (activeSession?.location_status ?? "pending");
  const setTrackingStateForSession = useCallback(
    (sessionId: string, status: SessionLocationStatus) => {
      setTrackingOverride({ sessionId, status });
    },
    [],
  );
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [queuedPoints, setQueuedPoints] = useState<PendingLocationPoint[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const watchIdRef = useRef<number | null>(null);
  const activatingLockRef = useRef(false);
  const activeIdRef = useRef<string | null>(activeSession?.id ?? null);
  const queueRef = useRef<PendingLocationPoint[]>([]);

  useEffect(() => {
    activeIdRef.current = activeSession?.id ?? null;
  }, [activeSession]);

  useEffect(() => {
    queueRef.current = queuedPoints;
  }, [queuedPoints]);

  // Refresh location freshness clock every 5 seconds while a session is active
  useEffect(() => {
    if (!activeSession) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [activeSession]);

  // Track browser online/offline state and geolocation permission
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    let permStatus: PermissionStatus | null = null;
    const onPermChange = () => {
      if (permStatus) setGeoPermission(permStatus.state);
    };

    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: "geolocation" })
        .then((status) => {
          permStatus = status;
          setGeoPermission(status.state);
          status.addEventListener("change", onPermChange);
        })
        .catch(() => setGeoPermission("unavailable"));
    }

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (permStatus) permStatus.removeEventListener("change", onPermChange);
    };
  }, []);

  const stopLocationWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopLocationWatch();
  }, [stopLocationWatch]);

  const flushQueuedPoints = useCallback(async () => {
    if (!isOnline || queueRef.current.length === 0) return;
    const batch = [...queueRef.current];
    const { error } = await supabase.from("location_points").insert(batch);
    if (!error) {
      const latest = batch[batch.length - 1];
      await supabase
        .from("emergency_sessions")
        .update({
          last_latitude: latest.latitude,
          last_longitude: latest.longitude,
          last_accuracy_m: latest.accuracy_m,
          location_status: "tracking",
        })
        .eq("id", latest.session_id)
        .eq("owner_id", userId)
        .eq("status", "active");
      setQueuedPoints([]);
      onStatusMessage(`Synced ${batch.length} buffered GPS point(s) after reconnect.`);
      await onRefresh();
    }
  }, [isOnline, onRefresh, onStatusMessage, supabase, userId]);

  useEffect(() => {
    if (isOnline && queuedPoints.length > 0 && activeSession) {
      void flushQueuedPoints();
    }
  }, [activeSession, flushQueuedPoints, isOnline, queuedPoints.length]);

  const saveLocationFix = useCallback(
    async (sessionId: string, coords: GeolocationCoordinates) => {
      const point: PendingLocationPoint = {
        session_id: sessionId,
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy_m: Number.isFinite(coords.accuracy) ? coords.accuracy : null,
        captured_at: new Date().toISOString(),
      };

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setQueuedPoints((prev) => enqueuePendingLocationPoint(prev, point));
        return;
      }

      const [{ error: pointError }, { error: sessionError }] = await Promise.all([
        supabase.from("location_points").insert(point),
        supabase
          .from("emergency_sessions")
          .update({
            last_latitude: point.latitude,
            last_longitude: point.longitude,
            last_accuracy_m: point.accuracy_m,
            location_status: "tracking",
          })
          .eq("id", sessionId)
          .eq("owner_id", userId)
          .eq("status", "active"),
      ]);

      if (pointError || sessionError) {
        if (isAuthSessionError(pointError) || isAuthSessionError(sessionError)) {
          stopLocationWatch();
          onAuthExpired();
          return;
        }
        setQueuedPoints((prev) => enqueuePendingLocationPoint(prev, point));
        setTrackingStateForSession(sessionId, "error");
      } else {
        setTrackingStateForSession(sessionId, "tracking");
      }
    },
    [onAuthExpired, setTrackingStateForSession, stopLocationWatch, supabase, userId],
  );

  const startLocationWatch = useCallback(
    (sessionId: string) => {
      if (typeof navigator === "undefined" || !navigator.geolocation) {
        setTrackingStateForSession(sessionId, "unavailable");
        return;
      }
      stopLocationWatch();

      watchIdRef.current = navigator.geolocation.watchPosition(
        (position) => {
          if (activeIdRef.current !== sessionId) return;
          void saveLocationFix(sessionId, position.coords);
        },
        async (geoError) => {
          const mapped: SessionLocationStatus =
            geoError.code === geoError.PERMISSION_DENIED
              ? "permission_denied"
              : geoError.code === geoError.POSITION_UNAVAILABLE
                ? "unavailable"
                : "error";
          setTrackingStateForSession(sessionId, mapped);
          if (mapped === "permission_denied") setGeoPermission("denied");

          await supabase
            .from("emergency_sessions")
            .update({ location_status: mapped })
            .eq("id", sessionId)
            .eq("owner_id", userId)
            .eq("status", "active");

          onErrorMessage(
            `GPS updates unavailable (${geoError.message}). Emergency session stays active without live coordinates.`,
          );
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
      );
    },
    [onErrorMessage, saveLocationFix, setTrackingStateForSession, stopLocationWatch, supabase, userId],
  );

  async function dispatchNotifications(sessionId: string, isTest: boolean) {
    const idempotencyKey = generateIdempotencyKey(isTest ? "test" : "live");
    const { data, error } = await supabase.functions.invoke("notify-whatsapp", {
      body: {
        sessionId,
        idempotencyKey,
        dryRun: isTest,
      },
    });

    if (error) {
      if (isAuthSessionError(error)) {
        onAuthExpired();
        return;
      }
      onErrorMessage(
        `SOS session is active, but WhatsApp dispatch was not completed: ${error.message}. Call 112 or contact people directly.`,
      );
      return;
    }

    if (data?.simulated) {
      onStatusMessage(
        `Safe test mode: simulated alert check for ${data.requested ?? 0} opted-in contact(s). Zero live WhatsApp messages sent.`,
      );
    } else {
      onStatusMessage(
        `Meta WhatsApp API accepted ${data?.acceptedByProvider ?? 0} of ${data?.requested ?? 0} request(s). Acceptance is not delivery confirmation.`,
      );
    }
    await onRefresh();
  }

  async function activateSOS() {
    if (activatingLockRef.current || busy || activeSession) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      onErrorMessage("You appear to be offline. Reconnect to start an online SOS session, or call 112 immediately.");
      return;
    }

    activatingLockRef.current = true;
    setBusy(true);
    setConfirmingStart(false);
    onErrorMessage("");
    onStatusMessage("");

    try {
      // Verify auth session is genuinely active before starting SOS
      const { data: userData, error: userErr } = await supabase.auth.getUser();
      if (userErr || !userData.user) {
        onAuthExpired();
        return;
      }

      // Attempt immediate GPS fix, but NEVER abort SOS creation if GPS fails or is denied
      let initialCoords: GeolocationCoordinates | null = null;
      let initialLocStatus: SessionLocationStatus = "pending";

      if (typeof navigator === "undefined" || !navigator.geolocation) {
        initialLocStatus = "unavailable";
      } else {
        try {
          const position = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, {
              enableHighAccuracy: true,
              timeout: 10000,
              maximumAge: 0,
            });
          });
          initialCoords = position.coords;
          initialLocStatus = "tracking";
        } catch (geoErr) {
          const code = (geoErr as GeolocationPositionError | undefined)?.code;
          initialLocStatus = code === 1 ? "permission_denied" : code === 2 ? "unavailable" : "error";
          if (code === 1) setGeoPermission("denied");
        }
      }

      const { data: created, error: createError } = await supabase
        .from("emergency_sessions")
        .insert({
          owner_id: userId,
          status: "active",
          is_test_mode: safeTestMode,
          location_status: initialLocStatus,
          last_latitude: initialCoords?.latitude ?? null,
          last_longitude: initialCoords?.longitude ?? null,
          last_accuracy_m: initialCoords?.accuracy ?? null,
        })
        .select("id")
        .single();

      if (createError) {
        if (isAuthSessionError(createError)) {
          onAuthExpired();
          return;
        }
        if (createError.code === "23505") {
          onErrorMessage("An active emergency session already exists. Loaded your active session.");
          await onRefresh();
          return;
        }
        onErrorMessage(createError.message);
        return;
      }

      if (!created) {
        onErrorMessage("Could not confirm SOS session creation.");
        return;
      }

      activeIdRef.current = created.id;
      setTrackingStateForSession(created.id, initialLocStatus);

      if (initialCoords) {
        await supabase.from("location_points").insert({
          session_id: created.id,
          latitude: initialCoords.latitude,
          longitude: initialCoords.longitude,
          accuracy_m: initialCoords.accuracy,
        });
        await supabase.from("emergency_session_events").insert({
          session_id: created.id,
          owner_id: userId,
          event_type: "location_acquired",
          details: { accuracy_m: initialCoords.accuracy },
        });
      } else {
        await supabase.from("emergency_session_events").insert({
          session_id: created.id,
          owner_id: userId,
          event_type:
            initialLocStatus === "permission_denied"
              ? "location_denied"
              : initialLocStatus === "unavailable"
                ? "location_unavailable"
                : "location_error",
          details: { status: initialLocStatus },
        });
        onErrorMessage(
          `SOS session created without GPS coordinates (${initialLocStatus.replace("_", " ")}).`,
        );
      }

      if (initialLocStatus !== "permission_denied" && initialLocStatus !== "unavailable") {
        startLocationWatch(created.id);
      }

      await dispatchNotifications(created.id, safeTestMode);
      await onRefresh();
    } finally {
      activatingLockRef.current = false;
      setBusy(false);
    }
  }

  async function closeSession(targetStatus: "resolved" | "cancelled") {
    if (!activeSession || busy) return;
    const promptText =
      targetStatus === "resolved"
        ? "Mark this emergency session as resolved (I am safe)?"
        : "Cancel this emergency session as a false alarm / drill?";
    if (!window.confirm(promptText)) return;

    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");
    stopLocationWatch();

    const { error } = await supabase
      .from("emergency_sessions")
      .update({
        status: targetStatus,
        ended_at: new Date().toISOString(),
        location_status: trackingState === "tracking" ? "stopped" : trackingState,
        resolution_note: resolutionNote.trim() || null,
      })
      .eq("id", activeSession.id)
      .eq("owner_id", userId)
      .eq("status", "active");

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      activeIdRef.current = null;
      setResolutionNote("");
      setQueuedPoints([]);
      onStatusMessage(
        targetStatus === "resolved"
          ? "Emergency session marked resolved. Confirm separately with your contacts that you are safe."
          : "Emergency session cancelled.",
      );
      await onRefresh();
    }
    setBusy(false);
  }

  const optedInCount = contacts.filter((c) => c.is_active && c.whatsapp_opt_in).length;
  const activeLogs = activeSession
    ? notificationLogs.filter((l) => l.session_id === activeSession.id)
    : [];
  const freshness = classifyLocationFreshness(activeSession?.last_location_at ?? null, nowMs);

  return (
    <section className="panel stack" aria-labelledby="sos-heading">
      <div className="row between">
        <div>
          <div className="eyebrow">Emergency control</div>
          <h2 id="sos-heading" style={{ margin: "6px 0 0" }}>
            {activeSession ? "Active SOS session" : "SOS trigger"}
          </h2>
        </div>
        <div className="row">
          <span className={`pill ${isOnline ? "green" : "red"}`}>
            <span className={`dot ${isOnline ? "" : "red"}`} />
            {isOnline ? "Online" : "Offline"}
          </span>
        </div>
      </div>

      {!activeSession ? (
        <div className="stack" style={{ alignItems: "center", textAlign: "center" }}>
          <div className="subpanel stack-sm" style={{ width: "100%", textAlign: "left" }}>
            <div className="row between">
              <strong style={{ fontSize: 13 }}>Activation mode</strong>
              <span className={`pill ${safeTestMode ? "amber" : "red"}`}>
                {safeTestMode ? "Safe Test Mode" : "Live Emergency Mode"}
              </span>
            </div>
            <div className="row">
              <button
                type="button"
                className={`button sm ${safeTestMode ? "" : "secondary"}`}
                onClick={() => {
                  setSafeTestMode(true);
                  setConfirmingStart(false);
                }}
              >
                Safe Test Mode (Simulated)
              </button>
              <button
                type="button"
                className={`button sm ${!safeTestMode ? "danger" : "secondary"}`}
                onClick={() => {
                  setSafeTestMode(false);
                  setConfirmingStart(false);
                }}
              >
                Live Emergency Mode
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              {safeTestMode
                ? "Safe Test Mode tests session creation and GPS capture without sending real WhatsApp alerts."
                : `Live Mode creates an active session and requests Meta WhatsApp alerts for ${optedInCount} opted-in contact(s) if configured.`}
            </p>
          </div>

          <button
            type="button"
            className={`sos ${safeTestMode ? "test" : ""}`}
            disabled={busy}
            onClick={() => setConfirmingStart(true)}
            aria-label={safeTestMode ? "Start safe test SOS" : "Start live emergency SOS"}
          >
            {busy ? "..." : safeTestMode ? "TEST" : "SOS"}
          </button>

          {confirmingStart ? (
            <div className={safeTestMode ? "notice" : "danger-box"} style={{ width: "100%", textAlign: "left" }}>
              <strong>
                {safeTestMode
                  ? "Confirm Safe Test SOS?"
                  : "Confirm LIVE Emergency SOS?"}
              </strong>
              <p style={{ margin: "6px 0 10px" }}>
                {safeTestMode
                  ? "This starts a simulated test session and logs simulated notifications without messaging anyone."
                  : `This starts a real emergency session and attempts WhatsApp dispatch to ${optedInCount} opted-in contact(s).`}
              </p>
              <div className="row">
                <button
                  type="button"
                  className={`button sm ${safeTestMode ? "" : "danger"}`}
                  disabled={busy}
                  onClick={() => void activateSOS()}
                >
                  {busy ? "Activating..." : safeTestMode ? "Confirm Test SOS" : "Confirm Live SOS"}
                </button>
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={busy}
                  onClick={() => setConfirmingStart(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <p className="muted" style={{ fontSize: 13, maxWidth: 340, margin: 0 }}>
              Two-step confirmation protects against accidental taps. Tap {safeTestMode ? "TEST" : "SOS"} to confirm.
            </p>
          )}
        </div>
      ) : (
        <div className="stack">
          <div className={activeSession.is_test_mode ? "notice" : "danger-box"}>
            <div className="row between">
              <strong>
                {activeSession.is_test_mode
                  ? "SAFE TEST SESSION ACTIVE (NO LIVE ALERTS)"
                  : "● LIVE EMERGENCY SESSION ACTIVE"}
              </strong>
              <span className="mono">{activeSession.id.slice(0, 8)}</span>
            </div>
            <div style={{ fontSize: 12, marginTop: 4 }}>
              Started: {new Date(activeSession.started_at).toLocaleString()}
            </div>
          </div>

          <div className="status-grid">
            <div className="subpanel stack-sm">
              <span className="label" style={{ margin: 0 }}>Location freshness</span>
              <span
                className={`pill ${
                  freshness.state === "fresh"
                    ? "green"
                    : freshness.state === "aging"
                      ? "amber"
                      : "red"
                }`}
              >
                {freshness.label}
              </span>
              <span className="muted" style={{ fontSize: 11 }}>
                Permission: {geoPermission} · Watch: {trackingState.replace("_", " ")}
              </span>
            </div>

            <div className="subpanel stack-sm">
              <span className="label" style={{ margin: 0 }}>Coordinates &amp; network</span>
              {activeSession.last_latitude !== null && activeSession.last_longitude !== null ? (
                <>
                  <span className="mono">
                    {activeSession.last_latitude.toFixed(5)}, {activeSession.last_longitude.toFixed(5)}
                    {activeSession.last_accuracy_m !== null
                      ? ` (±${Math.round(activeSession.last_accuracy_m)}m)`
                      : ""}
                  </span>
                  <a
                    target="_blank"
                    rel="noreferrer"
                    className="muted"
                    style={{ fontSize: 12 }}
                    href={`https://maps.google.com/?q=${activeSession.last_latitude},${activeSession.last_longitude}`}
                  >
                    Open last coordinates in Maps ↗
                  </a>
                </>
              ) : (
                <span className="muted" style={{ fontSize: 12 }}>
                  No coordinates captured yet.
                </span>
              )}
              {queuedPoints.length > 0 && (
                <span className="pill amber">{queuedPoints.length} point(s) queued offline</span>
              )}
            </div>
          </div>

          <div className="row">
            <button
              type="button"
              className="button secondary sm"
              disabled={busy}
              onClick={() => startLocationWatch(activeSession.id)}
            >
              Retry GPS watch
            </button>
            <button
              type="button"
              className="button secondary sm"
              disabled={busy}
              onClick={() => void dispatchNotifications(activeSession.id, activeSession.is_test_mode)}
            >
              {activeSession.is_test_mode ? "Re-run simulated alert" : "Retry WhatsApp dispatch"}
            </button>
          </div>

          <div className="subpanel stack-sm">
            <strong style={{ fontSize: 13 }}>Notification status ({activeLogs.length})</strong>
            {activeLogs.length === 0 ? (
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                No notification log entries recorded for this session yet.
              </p>
            ) : (
              activeLogs.map((log) => {
                const contact = contacts.find((c) => c.id === log.contact_id);
                return (
                  <div key={log.id} className="row between" style={{ fontSize: 12, borderTop: "1px solid var(--line)", paddingTop: 6 }}>
                    <span>{contact?.contact_name ?? "Contact"}</span>
                    <span className="muted">
                      {formatNotificationStatus(log.status)}
                      {log.error_message ? ` — ${log.error_message}` : ""}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          <div className="subpanel stack-sm">
            <label className="label" htmlFor="resolution-note" style={{ marginBottom: 0 }}>
              Session resolution note (optional)
            </label>
            <input
              id="resolution-note"
              className="field"
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              placeholder="Reached safe place / Drill completed"
              maxLength={500}
            />
            <div className="row">
              <button
                type="button"
                className="button sm"
                disabled={busy}
                onClick={() => void closeSession("resolved")}
              >
                I am safe — Resolve
              </button>
              <button
                type="button"
                className="button danger sm"
                disabled={busy}
                onClick={() => void closeSession("cancelled")}
              >
                Cancel false alarm
              </button>
            </div>
          </div>
        </div>
      )}

      <a
        href="tel:112"
        className="button secondary full"
        style={{ textDecoration: "none", textAlign: "center" }}
      >
        Call India&apos;s emergency number 112
      </a>
    </section>
  );
}
