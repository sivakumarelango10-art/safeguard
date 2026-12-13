export function parseAllowedOrigins(rawOriginConfig: string | undefined): string[] {
  const configured = (rawOriginConfig ?? "http://localhost:3000")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : ["http://localhost:3000"];
}

export function buildCorsHeaders(
  requestOrigin: string | null,
  rawOriginConfig: string | undefined,
  methods = "POST, OPTIONS",
): Record<string, string> {
  const allowedOrigins = parseAllowedOrigins(rawOriginConfig);
  const matchedOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin)
      ? requestOrigin
      : allowedOrigins[0];

  return {
    "Access-Control-Allow-Origin": matchedOrigin,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-request-id",
    "Access-Control-Allow-Methods": methods,
  };
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  return constantTimeEqualBytes(enc.encode(a), enc.encode(b));
}

export function resolveCorrelationId(headers: Headers): string {
  const incoming = headers.get("x-request-id")?.trim();
  if (incoming && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

const REDACTED_KEYS = new Set([
  "authorization",
  "token",
  "access_token",
  "secret",
  "password",
  "phone",
  "phone_number",
  "email",
  "invited_email",
  "latitude",
  "longitude",
  "invite_token",
]);

export function redactForLog(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redactForLog(item));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactForLog(v);
      }
    }
    return out;
  }
  return value;
}

export function logStructured(
  fnName: string,
  level: "info" | "warn" | "error",
  correlationId: string,
  event: string,
  details: Record<string, unknown> = {},
): void {
  const entry = JSON.stringify({
    ts: new Date().toISOString(),
    fn: fnName,
    level,
    correlationId,
    event,
    ...(redactForLog(details) as Record<string, unknown>),
  });
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.log(entry);
}
