export type FreshnessState = "fresh" | "aging" | "stale" | "none";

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

export function isAuthSessionError(error: { message?: string; status?: number } | null | undefined): boolean {
  if (!error) return false;
  if (error.status === 401 || error.status === 403) return true;
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("jwt expired") ||
    msg.includes("invalid jwt") ||
    msg.includes("invalid or expired user session") ||
    msg.includes("not authenticated") ||
    msg.includes("auth session missing")
  );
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
