export type FreshnessState = "fresh" | "aging" | "stale" | "none";
export type SessionLocationStatus =
  | "pending"
  | "tracking"
  | "permission_denied"
  | "unavailable"
  | "error"
  | "stopped";

export interface LocationFreshness {
  state: FreshnessState;
  label: string;
  ageSeconds: number | null;
}

export interface PendingLocationPoint {
  session_id: string;
  latitude: number;
  longitude: number;
  accuracy_m: number | null;
  captured_at: string;
}

export const WHATSAPP_UNAVAILABLE_SOS_MESSAGE =
  "Emergency session activated. WhatsApp alerts are currently unavailable. Call 112 or contact your trusted people directly.";

const MAX_BUFFERED_POINTS = 50;

export function classifyLocationFreshness(
  lastLocationAtIso: string | null,
  nowMs: number = Date.now(),
): LocationFreshness {
  if (!lastLocationAtIso) {
    return { state: "none", label: "No GPS fix captured yet", ageSeconds: null };
  }
  const parsedMs = Date.parse(lastLocationAtIso);
  if (Number.isNaN(parsedMs)) {
    return { state: "none", label: "Timestamp unavailable", ageSeconds: null };
  }
  const ageSeconds = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  if (ageSeconds < 30) {
    return { state: "fresh", label: `Fresh (${ageSeconds}s ago)`, ageSeconds };
  }
  if (ageSeconds <= 120) {
    return { state: "aging", label: `Aging (${ageSeconds}s ago)`, ageSeconds };
  }
  const mins = Math.floor(ageSeconds / 60);
  return { state: "stale", label: `Stale (${mins}m ${ageSeconds % 60}s ago)`, ageSeconds };
}

export function enqueuePendingLocationPoint(
  queue: PendingLocationPoint[],
  point: PendingLocationPoint,
): PendingLocationPoint[] {
  const next = [...queue, point];
  if (next.length <= MAX_BUFFERED_POINTS) return next;
  return next.slice(next.length - MAX_BUFFERED_POINTS);
}

export function generateIdempotencyKey(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "sos";
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${cleanPrefix}_${randomPart}`.slice(0, 120);
}

export interface AuthErrorLike {
  message?: string;
  status?: number;
  context?: { status?: number };
}

export function isAuthSessionError(error: AuthErrorLike | null | undefined): boolean {
  if (!error) return false;
  const status = error.status ?? error.context?.status;
  if (status === 401 || status === 403) return true;
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("jwt expired") ||
    msg.includes("invalid jwt") ||
    msg.includes("invalid or expired user session") ||
    msg.includes("not authenticated") ||
    msg.includes("auth session missing")
  );
}

export async function extractEdgeFunctionError(
  error: unknown,
): Promise<{ status?: number; message: string }> {
  if (!error || typeof error !== "object") {
    return { message: "Edge Function invocation failed." };
  }
  const errObj = error as {
    message?: unknown;
    status?: unknown;
    context?: unknown;
  };
  let status = typeof errObj.status === "number" ? errObj.status : undefined;
  let message =
    typeof errObj.message === "string" && errObj.message.trim()
      ? errObj.message
      : "Edge Function invocation failed.";

  if (errObj.context && typeof errObj.context === "object") {
    const ctx = errObj.context as {
      status?: unknown;
      clone?: () => { json?: () => Promise<unknown> };
      json?: () => Promise<unknown>;
    };
    if (status === undefined && typeof ctx.status === "number") {
      status = ctx.status;
    }
    try {
      const target = typeof ctx.clone === "function" ? ctx.clone() : ctx;
      if (typeof target.json === "function") {
        const body = (await target.json()) as { error?: unknown; message?: unknown } | null;
        if (typeof body?.error === "string" && body.error.trim()) {
          message = body.error;
        } else if (typeof body?.message === "string" && body.message.trim()) {
          message = body.message;
        }
      }
    } catch {
      // Fall back cleanly when error response body is not JSON.
    }
  }

  return { status, message };
}

export type WhatsAppReadinessReason =
  | "checking"
  | "dispatch_switch_disabled"
  | "provider_config_missing"
  | "dispatch_permitted"
  | "verification_unavailable";

export interface WhatsAppReadinessState {
  checked: boolean;
  dispatchSwitchEnabled: boolean;
  providerConfigPresent: boolean;
  dispatchPermitted: boolean;
  metaSenderAndTemplateApprovalVerified: false;
  reason: WhatsAppReadinessReason;
  note: string;
}

export function createInitialWhatsAppReadiness(): WhatsAppReadinessState {
  return {
    checked: false,
    dispatchSwitchEnabled: false,
    providerConfigPresent: false,
    dispatchPermitted: false,
    metaSenderAndTemplateApprovalVerified: false,
    reason: "checking",
    note: "Checking Edge Function dispatch configuration...",
  };
}

export function parseEdgeWhatsAppReadiness(response: {
  data: unknown;
  error?: AuthErrorLike | null;
}): WhatsAppReadinessState {
  if (response.error || !response.data || typeof response.data !== "object" || Array.isArray(response.data)) {
    return {
      checked: true,
      dispatchSwitchEnabled: false,
      providerConfigPresent: false,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "verification_unavailable",
      note: "Could not verify Edge Function WhatsApp readiness; failing closed with WhatsApp dispatch disabled while SOS & GPS remain active.",
    };
  }

  const record = response.data as Record<string, unknown>;
  if (
    typeof record.dispatchSwitchEnabled !== "boolean" ||
    typeof record.providerConfigPresent !== "boolean" ||
    typeof record.dispatchPermitted !== "boolean"
  ) {
    return {
      checked: true,
      dispatchSwitchEnabled: false,
      providerConfigPresent: false,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "verification_unavailable",
      note: "Edge Function returned an incomplete readiness response; failing closed with WhatsApp dispatch disabled while SOS & GPS remain active.",
    };
  }

  const dispatchSwitchEnabled = record.dispatchSwitchEnabled === true;
  const providerConfigPresent = record.providerConfigPresent === true;
  const dispatchPermitted = dispatchSwitchEnabled && providerConfigPresent && record.dispatchPermitted === true;

  if (!dispatchSwitchEnabled) {
    return {
      checked: true,
      dispatchSwitchEnabled: false,
      providerConfigPresent,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "dispatch_switch_disabled",
      note: "Edge Function WhatsApp dispatch switch is disabled. SOS sessions & GPS tracking remain active without automated WhatsApp alerts.",
    };
  }

  if (!providerConfigPresent) {
    return {
      checked: true,
      dispatchSwitchEnabled: true,
      providerConfigPresent: false,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "provider_config_missing",
      note: "Edge Function dispatch switch is enabled, but required Meta provider credentials are missing. Dispatch stays blocked while SOS & GPS remain active.",
    };
  }

  if (!dispatchPermitted) {
    return {
      checked: true,
      dispatchSwitchEnabled: true,
      providerConfigPresent: true,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "verification_unavailable",
      note: "Edge Function denied live dispatch permission; failing closed while SOS & GPS remain active.",
    };
  }

  return {
    checked: true,
    dispatchSwitchEnabled: true,
    providerConfigPresent: true,
    dispatchPermitted: true,
    metaSenderAndTemplateApprovalVerified: false,
    reason: "dispatch_permitted",
    note: "Edge Function switch is enabled and provider credentials are present. Meta sender status and template approval are not verified by environment variables alone.",
  };
}

export function formatNotificationStatus(status: string): string {
  switch (status) {
    case "simulated":
      return "Simulated (safe test mode — not sent)";
    case "queued":
      return "Queued";
    case "sent":
      return "Accepted by Meta (delivery pending)";
    case "delivered":
      return "Delivered (confirmed via webhook)";
    case "read":
      return "Read by recipient";
    case "failed":
      return "Failed";
    case "skipped":
      return "Skipped";
    default:
      return status;
  }
}

export interface SosActivationDeps {
  userId: string;
  whatsappReadiness: Pick<WhatsAppReadinessState, "checked" | "dispatchPermitted">;
  isOnline: boolean;
  verifyAuthUser: () => Promise<{
    userId: string | null;
    authError?: AuthErrorLike | null;
  }>;
  captureInitialPosition: () => Promise<
    | { ok: true; latitude: number; longitude: number; accuracy: number | null }
    | { ok: false; status: "permission_denied" | "unavailable" | "error" }
  >;
  createSessionRecord: (input: {
    owner_id: string;
    status: "active";
    is_test_mode: false;
    location_status: SessionLocationStatus;
    last_latitude: number | null;
    last_longitude: number | null;
    last_accuracy_m: number | null;
  }) => Promise<{
    id: string | null;
    error?: (AuthErrorLike & { code?: string }) | null;
  }>;
  recordInitialLocationAndEvent: (params: {
    sessionId: string;
    ownerId: string;
    coords: { latitude: number; longitude: number; accuracy: number | null } | null;
    locationStatus: SessionLocationStatus;
  }) => Promise<void>;
  startLocationWatch: (sessionId: string) => void;
  invokeWhatsAppDispatch: (params: { sessionId: string; idempotencyKey: string }) => Promise<{
    data?: { acceptedByProvider?: number; requested?: number } | null;
    error?: AuthErrorLike | null;
  }>;
}

export type SosActivationOutcome =
  | {
      ok: true;
      sessionId: string;
      locationStatus: SessionLocationStatus;
      dispatchedWhatsApp: boolean;
      statusMessage: string;
      warningMessage: string | null;
    }
  | {
      ok: false;
      authExpired?: boolean;
      duplicateSession?: boolean;
      errorMessage: string;
    };

export async function runSosActivation(deps: SosActivationDeps): Promise<SosActivationOutcome> {
  if (!deps.isOnline) {
    return {
      ok: false,
      errorMessage: "You appear to be offline. Reconnect to start an online SOS session, or call 112 immediately.",
    };
  }

  const authCheck = await deps.verifyAuthUser();
  if (authCheck.authError || !authCheck.userId) {
    return {
      ok: false,
      authExpired: true,
      errorMessage: "Your sign-in session expired. Sign in again to continue.",
    };
  }

  const verifiedOwnerId = authCheck.userId;

  const posResult = await deps.captureInitialPosition();
  const initialCoords = posResult.ok
    ? { latitude: posResult.latitude, longitude: posResult.longitude, accuracy: posResult.accuracy }
    : null;
  const initialLocStatus: SessionLocationStatus = posResult.ok ? "tracking" : posResult.status;

  const created = await deps.createSessionRecord({
    owner_id: verifiedOwnerId,
    status: "active",
    is_test_mode: false,
    location_status: initialLocStatus,
    last_latitude: initialCoords?.latitude ?? null,
    last_longitude: initialCoords?.longitude ?? null,
    last_accuracy_m: initialCoords?.accuracy ?? null,
  });

  if (created.error) {
    if (isAuthSessionError(created.error)) {
      return {
        ok: false,
        authExpired: true,
        errorMessage: "Your sign-in session expired. Sign in again to continue.",
      };
    }
    if (created.error.code === "23505") {
      return {
        ok: false,
        duplicateSession: true,
        errorMessage: "An active emergency session already exists. Loaded your active session.",
      };
    }
    return {
      ok: false,
      errorMessage: created.error.message ?? "Could not create emergency session.",
    };
  }

  if (!created.id) {
    return { ok: false, errorMessage: "Could not confirm SOS session creation." };
  }

  await deps.recordInitialLocationAndEvent({
    sessionId: created.id,
    ownerId: verifiedOwnerId,
    coords: initialCoords,
    locationStatus: initialLocStatus,
  });

  if (initialLocStatus !== "permission_denied" && initialLocStatus !== "unavailable") {
    deps.startLocationWatch(created.id);
  }

  const gpsWarning = initialCoords
    ? null
    : `SOS session created without GPS coordinates (${initialLocStatus.replace("_", " ")}).`;

  // Edge Function WhatsApp readiness NEVER blocks SOS session creation; skip dispatch when unavailable/unverified.
  if (!deps.whatsappReadiness.checked || !deps.whatsappReadiness.dispatchPermitted) {
    return {
      ok: true,
      sessionId: created.id,
      locationStatus: initialLocStatus,
      dispatchedWhatsApp: false,
      statusMessage: WHATSAPP_UNAVAILABLE_SOS_MESSAGE,
      warningMessage: gpsWarning,
    };
  }

  const dispatchResult = await deps.invokeWhatsAppDispatch({
    sessionId: created.id,
    idempotencyKey: generateIdempotencyKey("live"),
  });

  if (dispatchResult.error) {
    if (isAuthSessionError(dispatchResult.error)) {
      return {
        ok: true,
        sessionId: created.id,
        locationStatus: initialLocStatus,
        dispatchedWhatsApp: false,
        statusMessage: WHATSAPP_UNAVAILABLE_SOS_MESSAGE,
        warningMessage:
          gpsWarning ??
          "SOS session was created and stays active, but WhatsApp alert authentication expired. Refresh sign-in or call 112 directly.",
      };
    }
    return {
      ok: true,
      sessionId: created.id,
      locationStatus: initialLocStatus,
      dispatchedWhatsApp: false,
      statusMessage: "Emergency session activated. Call 112 or contact trusted people directly.",
      warningMessage:
        gpsWarning ??
        `SOS session is active, but WhatsApp dispatch could not be completed: ${dispatchResult.error.message ?? "Unknown error"}. Call 112 or contact people directly.`,
    };
  }

  return {
    ok: true,
    sessionId: created.id,
    locationStatus: initialLocStatus,
    dispatchedWhatsApp: true,
    statusMessage: `Emergency session activated. Meta API accepted ${dispatchResult.data?.acceptedByProvider ?? 0} of ${dispatchResult.data?.requested ?? 0} request(s); acceptance does not confirm WhatsApp delivery.`,
    warningMessage: gpsWarning,
  };
}

export async function runSosCloseSession(params: {
  sessionId: string;
  ownerId: string;
  targetStatus: "resolved" | "cancelled";
  trackingState: SessionLocationStatus;
  resolutionNote: string;
  stopLocationWatch: () => void;
  updateSessionRecord: (patch: {
    status: "resolved" | "cancelled";
    ended_at: string;
    location_status: SessionLocationStatus;
    resolution_note: string | null;
  }) => Promise<{ error?: { message?: string; status?: number } | null }>;
}): Promise<{ ok: true; statusMessage: string } | { ok: false; authExpired?: boolean; errorMessage: string }> {
  params.stopLocationWatch();

  const { error } = await params.updateSessionRecord({
    status: params.targetStatus,
    ended_at: new Date().toISOString(),
    location_status: params.trackingState === "tracking" ? "stopped" : params.trackingState,
    resolution_note: params.resolutionNote.trim() || null,
  });

  if (error) {
    if (isAuthSessionError(error)) {
      return {
        ok: false,
        authExpired: true,
        errorMessage: "Your sign-in session expired. Sign in again to continue.",
      };
    }
    return { ok: false, errorMessage: error.message ?? "Could not close emergency session." };
  }

  return {
    ok: true,
    statusMessage:
      params.targetStatus === "resolved"
        ? "Emergency session marked resolved. Confirm separately with your contacts that you are safe."
        : "Emergency session cancelled.",
  };
}
