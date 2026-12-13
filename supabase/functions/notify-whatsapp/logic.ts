export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

export function parseAllowedOrigins(rawOriginConfig: string | undefined): string[] {
  const configured = (rawOriginConfig ?? "http://localhost:3000")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : ["http://localhost:3000"];
}

export function buildCorsHeaders(requestOrigin: string | null, rawOriginConfig: string | undefined): Record<string, string> {
  const allowedOrigins = parseAllowedOrigins(rawOriginConfig);
  const matchedOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin)
      ? requestOrigin
      : allowedOrigins[0];

  return {
    "Access-Control-Allow-Origin": matchedOrigin,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

export function validateNotifyRequestBody(payload: unknown):
  | { ok: true; sessionId: string; idempotencyKey: string | null; dryRun: boolean }
  | { ok: false; error: string } {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = payload as Record<string, unknown>;
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  if (!UUID_PATTERN.test(sessionId)) {
    return { ok: false, error: "Valid sessionId UUID is required" };
  }

  let idempotencyKey: string | null = null;
  if (record.idempotencyKey !== undefined && record.idempotencyKey !== null) {
    if (typeof record.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(record.idempotencyKey.trim())) {
      return {
        ok: false,
        error: "idempotencyKey must be 8-128 alphanumeric, underscore, or hyphen characters",
      };
    }
    idempotencyKey = record.idempotencyKey.trim();
  }

  const dryRun = record.dryRun === true;
  return { ok: true, sessionId, idempotencyKey, dryRun };
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export function normalizePhoneForWhatsApp(e164Phone: string): string {
  return e164Phone.replace(/[^0-9]/g, "");
}

export function buildWhatsAppTemplatePayload(params: {
  toPhone: string;
  templateName: string;
  templateLanguage: string;
  contactName: string;
  startedAtIso: string;
  mapUrl: string;
}): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: normalizePhoneForWhatsApp(params.toPhone),
    type: "template",
    template: {
      name: params.templateName,
      language: { code: params.templateLanguage },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: params.contactName.slice(0, 60) },
            {
              type: "text",
              text: new Date(params.startedAtIso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
            },
            { type: "text", text: params.mapUrl.slice(0, 500) },
          ],
        },
      ],
    },
  };
}
