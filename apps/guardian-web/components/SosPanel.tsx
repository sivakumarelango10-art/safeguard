"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EMERGENCY_CALL_HREF,
  EMERGENCY_CALL_LABEL,
  LOCATION_POLL_TICK_MS,
  buildMapCoordinatesUrl,
} from "../lib/config";
import {
  classifyLocationFreshness,
  enqueuePendingLocationPoint,
  extractEdgeFunctionError,
  formatNotificationStatus,
  generateIdempotencyKey,
  isAuthSessionError,
  runSosActivation,
  runSosCloseSession,
  type PendingLocationPoint,
  type WhatsAppReadinessState,
} from "../lib/sos";
import type { ClientPlatformInfo } from "../lib/pwa";
import type { Contact, EmergencySession, NotificationLog, SessionLocationStatus } from "../lib/types";

interface SosPanelProps {
  supabase: SupabaseClient;
  userId: string;
  activeSession: EmergencySession | null;
  contacts: Contact[];
  notificationLogs: NotificationLog[];
  whatsappReadiness: WhatsAppReadinessState;
  platform: ClientPlatformInfo;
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
  whatsappReadiness,
  platform,
  onRefresh,
  onAuthExpired,
  onStatusMessage,
  onErrorMessage,
}: SosPanelProps) {
  const [confirmingStart, setConfirmingStart] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState<"resolved" | "cancelled" | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkingGeo, setCheckingGeo] = useState(false);
  const [resolutionNote, setResolutionNote] = useState("");
  const [geoPermission, setGeoPermission] = useState<string>(() =>
    typeof navigator !== "undefined" && !navigator.geolocation ? "unavailable" : "prompt",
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

  useEffect(() => {
    if (!activeSession) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), LOCATION_POLL_TICK_MS);
    return () => window.clearInterval(timer);
  }, [activeSession]);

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
        .catch(() => setGeoPermission(navigator.geolocation ? "prompt" : "unavailable"));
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
    if (!activeSession || activeSession.status !== "active" || !isOnline || queueRef.current.length === 0) {
      return;
    }
    const batch = queueRef.current.filter((pt) => pt.session_id === activeSession.id);
    if (batch.length === 0) {
      setQueuedPoints([]);
      return;
    }

    const { error } = await supabase.from("location_points").insert(batch);
    if (error) {
      if (isAuthSessionError(error)) {
        stopLocationWatch();
        onAuthExpired();
      }
      return;
    }

    const latest = batch[batch.length - 1];
    const { error: updateErr } = await supabase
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

    if (updateErr && isAuthSessionError(updateErr)) {
      stopLocationWatch();
      onAuthExpired();
      return;
    }

    setQueuedPoints([]);
    onStatusMessage(`Synced ${batch.length} buffered GPS point(s) after reconnect.`);
    await onRefresh();
  }, [activeSession, isOnline, onAuthExpired, onRefresh, onStatusMessage, stopLocationWatch, supabase, userId]);

  useEffect(() => {
    if (isOnline && queuedPoints.length > 0 && activeSession?.status === "active") {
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
          if (mapped === "permission_denied") {
            setGeoPermission("denied");
            stopLocationWatch();
          }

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

  const liveWhatsAppReady = whatsappReadiness.checked && whatsappReadiness.dispatchPermitted;

  async function retryWhatsAppDispatch(sessionId: string) {
    if (!liveWhatsAppReady || busy) return;

    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const idempotencyKey = generateIdempotencyKey("live");
    const { data, error } = await supabase.functions.invoke("notify-whatsapp", {
      body: { sessionId, idempotencyKey },
    });

    if (error) {
      const parsedError = await extractEdgeFunctionError(error);
      if (isAuthSessionError(parsedError)) {
        onAuthExpired();
        setBusy(false);
        return;
      }
      onErrorMessage(
        `SOS session remains active, but WhatsApp dispatch was not completed: ${parsedError.message}. Call emergency services or contact trusted people directly.`,
      );
    } else {
      onStatusMessage(
        `Meta API accepted ${data?.acceptedByProvider ?? 0} of ${data?.requested ?? 0} request(s). Acceptance does not confirm delivery.`,
      );
      await onRefresh();
    }
    setBusy(false);
  }

  async function activateSOS() {
    if (activatingLockRef.current || busy || activeSession) return;

    activatingLockRef.current = true;
    setBusy(true);
    setConfirmingStart(false);
    onErrorMessage("");
    onStatusMessage("");

    try {
      const outcome = await runSosActivation({
        userId,
        whatsappReadiness,
        isOnline: typeof navigator === "undefined" ? true : navigator.onLine,
        verifyAuthUser: async () => {
          const { data, error } = await supabase.auth.getUser();
          return { userId: data.user?.id ?? null, authError: error };
        },
        captureInitialPosition: async () => {
          if (typeof navigator === "undefined" || !navigator.geolocation) {
            return { ok: false, status: "unavailable" };
          }
          try {
            const position = await new Promise<GeolocationPosition>((resolve, reject) => {
              navigator.geolocation.getCurrentPosition(resolve, reject, {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 0,
              });
            });
            setGeoPermission("granted");
            return {
              ok: true,
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracy: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
            };
          } catch (geoErr) {
            const code = (geoErr as GeolocationPositionError | undefined)?.code;
            if (code === 1) {
              setGeoPermission("denied");
              return { ok: false, status: "permission_denied" };
            }
            return { ok: false, status: code === 2 ? "unavailable" : "error" };
          }
        },
        createSessionRecord: async (input) => {
          const { data, error } = await supabase
            .from("emergency_sessions")
            .insert(input)
            .select("id")
            .single();
          return { id: data?.id ?? null, error };
        },
        recordInitialLocationAndEvent: async ({ sessionId, ownerId, coords, locationStatus }) => {
          if (coords) {
            await supabase.from("location_points").insert({
              session_id: sessionId,
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy_m: coords.accuracy,
            });
            await supabase.from("emergency_session_events").insert({
              session_id: sessionId,
              owner_id: ownerId,
              event_type: "location_acquired",
              details: { accuracy_m: coords.accuracy },
            });
          } else {
            await supabase.from("emergency_session_events").insert({
              session_id: sessionId,
              owner_id: ownerId,
              event_type:
                locationStatus === "permission_denied"
                  ? "location_denied"
                  : locationStatus === "unavailable"
                    ? "location_unavailable"
                    : "location_error",
              details: { status: locationStatus },
            });
          }
        },
        startLocationWatch: (sessionId) => {
          activeIdRef.current = sessionId;
          setTrackingStateForSession(sessionId, "tracking");
          startLocationWatch(sessionId);
        },
        invokeWhatsAppDispatch: async ({ sessionId, idempotencyKey }) => {
          const { data, error } = await supabase.functions.invoke("notify-whatsapp", {
            body: { sessionId, idempotencyKey },
          });
          if (!error) return { data, error: null };
          const parsedError = await extractEdgeFunctionError(error);
          return { data: null, error: parsedError };
        },
      });

      if (!outcome.ok) {
        if (outcome.authExpired) {
          onAuthExpired();
          return;
        }
        onErrorMessage(outcome.errorMessage);
        if (outcome.duplicateSession) {
          await onRefresh();
        }
        return;
      }

      activeIdRef.current = outcome.sessionId;
      setTrackingStateForSession(outcome.sessionId, outcome.locationStatus);
      onStatusMessage(outcome.statusMessage);
      if (outcome.warningMessage) {
        onErrorMessage(outcome.warningMessage);
      }
      await onRefresh();
    } finally {
      activatingLockRef.current = false;
      setBusy(false);
    }
  }

  async function testLocationPermission() {
    if (checkingGeo || busy) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoPermission("unavailable");
      onErrorMessage("Geolocation is not supported on this browser.");
      return;
    }

    setCheckingGeo(true);
    onErrorMessage("");
    onStatusMessage("");

    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0,
        });
      });
      setGeoPermission("granted");
      const acc = Number.isFinite(position.coords.accuracy)
        ? `±${Math.round(position.coords.accuracy)}m`
        : "accuracy unknown";
      onStatusMessage(
        `Foreground location permission granted (${acc}). No SOS session started; updates stop when locked or backgrounded.`,
      );
    } catch (geoErr) {
      const errObj = geoErr as GeolocationPositionError | undefined;
      if (errObj?.code === 1) {
        setGeoPermission("denied");
        onErrorMessage(
          platform.isIOS
            ? "Location permission denied. Enable in iPhone Settings → Privacy & Security → Location Services → Safari Websites. SOS still works without GPS."
            : "Location permission denied in browser settings. SOS still works without GPS.",
        );
      } else if (errObj?.code === 2) {
        onErrorMessage("Location currently unavailable from device GPS. SOS remains available.");
      } else {
        onErrorMessage("Location request timed out. Retry near open sky or start SOS directly.");
      }
    } finally {
      setCheckingGeo(false);
    }
  }

  async function confirmCloseSession(targetStatus: "resolved" | "cancelled") {
    if (!activeSession || busy) return;

    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const result = await runSosCloseSession({
      sessionId: activeSession.id,
      ownerId: userId,
      targetStatus,
      trackingState,
      resolutionNote,
      stopLocationWatch,
      updateSessionRecord: async (patch) => {
        const { error } = await supabase
          .from("emergency_sessions")
          .update(patch)
          .eq("id", activeSession.id)
          .eq("owner_id", userId)
          .eq("status", "active");
        return { error };
      },
    });

    if (!result.ok) {
      if (result.authExpired) onAuthExpired();
      else onErrorMessage(result.errorMessage);
    } else {
      activeIdRef.current = null;
      setConfirmingClose(null);
      setResolutionNote("");
      setQueuedPoints([]);
      onStatusMessage(result.statusMessage);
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
          <h2 id="sos-heading" style={{ margin: "4px 0 0", fontSize: 20 }}>
            {activeSession ? "Active SOS session" : "Emergency SOS"}
          </h2>
        </div>
        <span className={`pill ${liveWhatsAppReady ? "amber" : "amber"}`}>
          <span className={`dot ${liveWhatsAppReady ? "" : "amber"}`} />
          {!whatsappReadiness.checked
            ? "Checking WhatsApp"
            : liveWhatsAppReady
              ? "Edge dispatch on"
              : "WhatsApp off"}
        </span>
      </div>

      {!activeSession ? (
        <div className="stack" style={{ alignItems: "center", textAlign: "center", paddingTop: 4 }}>
          <div className="sos-stage">
            <span className="sos-ring-pulse" aria-hidden="true" />
            <button
              type="button"
              className="sos"
              disabled={busy}
              onClick={() => setConfirmingStart(true)}
              aria-label="Activate emergency SOS"
            >
              {busy ? "..." : "SOS"}
            </button>
          </div>

          {confirmingStart ? (
            <div className="danger-box confirm-drawer">
              <strong>Confirm Emergency SOS Activation?</strong>
              <p style={{ margin: "6px 0 8px", fontSize: 13 }}>
                {liveWhatsAppReady
                  ? `Starts an active emergency session, captures foreground GPS, and attempts WhatsApp dispatch to ${optedInCount} opted-in contact(s) (Meta approval & delivery unverified).`
                  : "Starts an active emergency session and captures foreground GPS. Trusted contacts will NOT receive automated WhatsApp alerts — call emergency services or contact them directly."}
              </p>
              <p className="muted" style={{ fontSize: 11, margin: "0 0 10px" }}>
                Foreground limit: keep app open and unlocked for ongoing GPS.
              </p>
              <div className="row">
                <button
                  type="button"
                  className="button danger full"
                  disabled={busy}
                  onClick={() => void activateSOS()}
                >
                  {busy ? "Activating SOS..." : "Confirm Emergency SOS"}
                </button>
                <button
                  type="button"
                  className="button secondary full"
                  disabled={busy}
                  onClick={() => setConfirmingStart(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="stack-sm" style={{ alignItems: "center", width: "100%" }}>
              <div className="row" style={{ justifyContent: "center" }}>
                <span className={`pill ${geoPermission === "granted" ? "green" : geoPermission === "denied" ? "red" : ""}`}>
                  GPS: {geoPermission}
                </span>
                {geoPermission !== "granted" && geoPermission !== "unavailable" && (
                  <button
                    type="button"
                    className="button secondary sm"
                    disabled={busy || checkingGeo}
                    onClick={() => void testLocationPermission()}
                  >
                    {checkingGeo ? "Requesting..." : "Allow GPS"}
                  </button>
                )}
              </div>
              {geoPermission === "denied" && (
                <p className="error" style={{ fontSize: 12, margin: 0 }}>
                  GPS denied. SOS still works without location; enable Location Services in iPhone Settings to share coordinates.
                </p>
              )}
              {!platform.isSecureContext && (
                <p className="error" style={{ fontSize: 12, margin: 0 }}>
                  HTTPS is required on iPhone for location and recording permissions.
                </p>
              )}
              <p className="muted" style={{ fontSize: 12, margin: 0, maxWidth: 340 }}>
                {liveWhatsAppReady
                  ? `Edge dispatch permitted (Meta approval unverified) · Foreground GPS only.`
                  : "WhatsApp alerts off · Foreground GPS & Guardian sharing stay active."}
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="stack">
          <div className={activeSession.is_test_mode ? "notice" : "danger-box"}>
            <div className="row between">
              <strong>
                {activeSession.is_test_mode
                  ? "HISTORICAL TEST SESSION ACTIVE"
                  : "● EMERGENCY SESSION LIVE"}
              </strong>
              <span className="mono">{activeSession.id.slice(0, 8)}</span>
            </div>
            <div style={{ fontSize: 12, marginTop: 4 }}>
              Started {new Date(activeSession.started_at).toLocaleString()}
            </div>
          </div>

          <div className="status-grid">
            <div className="subpanel stack-sm">
              <span className="label" style={{ margin: 0 }}>GPS freshness</span>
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
              <span className="label" style={{ margin: 0 }}>Coordinates &amp; sync</span>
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
                    href={buildMapCoordinatesUrl(activeSession.last_latitude, activeSession.last_longitude)}
                  >
                    Open in Maps ↗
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

          <div className="notice" style={{ fontSize: 12 }}>
            Keep this window open and unlocked for foreground GPS updates. Closing, switching apps, or locking iPhone suspends web tracking.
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
              disabled={busy || !liveWhatsAppReady || activeSession.is_test_mode}
              onClick={() => void retryWhatsAppDispatch(activeSession.id)}
            >
              {liveWhatsAppReady ? "Retry WhatsApp" : "WhatsApp off"}
            </button>
          </div>

          <div className="subpanel stack-sm">
            <strong style={{ fontSize: 13 }}>Notification status ({activeLogs.length})</strong>
            {activeLogs.length === 0 ? (
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                {liveWhatsAppReady
                  ? "No notification logs recorded for this session yet."
                  : "No WhatsApp alerts dispatched (WhatsApp alerts are currently unavailable)."}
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
              placeholder="Reached safe location"
              maxLength={500}
            />

            {confirmingClose ? (
              <div className="danger-box confirm-drawer stack-sm">
                <strong>
                  {confirmingClose === "resolved"
                    ? "Confirm resolving session (I am safe)?"
                    : "Confirm cancelling false alarm?"}
                </strong>
                <div className="row">
                  <button
                    type="button"
                    className={`button sm ${confirmingClose === "cancelled" ? "danger" : ""}`}
                    disabled={busy}
                    onClick={() => void confirmCloseSession(confirmingClose)}
                  >
                    {busy ? "Closing..." : confirmingClose === "resolved" ? "Yes, I am safe" : "Yes, cancel alarm"}
                  </button>
                  <button
                    type="button"
                    className="button secondary sm"
                    disabled={busy}
                    onClick={() => setConfirmingClose(null)}
                  >
                    Keep active
                  </button>
                </div>
              </div>
            ) : (
              <div className="row">
                <button
                  type="button"
                  className="button sm"
                  disabled={busy}
                  onClick={() => setConfirmingClose("resolved")}
                >
                  I am safe — Resolve
                </button>
                <button
                  type="button"
                  className="button danger sm"
                  disabled={busy}
                  onClick={() => setConfirmingClose("cancelled")}
                >
                  Cancel false alarm
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <a
        href={EMERGENCY_CALL_HREF}
        className="button secondary full"
        style={{ textDecoration: "none" }}
      >
        {EMERGENCY_CALL_LABEL}
      </a>
    </section>
  );
}
