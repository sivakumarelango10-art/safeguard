export { buildCorsHeaders, parseAllowedOrigins } from "../_shared/ops.ts";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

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

export function isLiveWhatsAppEnabled(flagValue: string | null | undefined): boolean {
  return flagValue === "true";
}

export function hasRequiredMetaDispatchConfig(config: {
  metaToken?: string | null;
  phoneNumberId?: string | null;
  graphVersion?: string | null;
  templateName?: string | null;
}): boolean {
  return Boolean(
    config.metaToken?.trim() &&
      config.phoneNumberId?.trim() &&
      config.graphVersion?.trim() &&
      config.templateName?.trim(),
  );
}

export function isReadinessRequestBody(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  return (payload as Record<string, unknown>).action === "readiness";
}

export type WhatsAppReadinessReason =
  | "dispatch_switch_disabled"
  | "provider_config_missing"
  | "dispatch_permitted";

export interface WhatsAppReadinessResponse {
  source: "supabase_edge_function";
  dispatchSwitchEnabled: boolean;
  providerConfigPresent: boolean;
  dispatchPermitted: boolean;
  metaSenderAndTemplateApprovalVerified: false;
  reason: WhatsAppReadinessReason;
  note: string;
}

export function evaluateWhatsAppReadiness(params: {
  liveFlag: string | null | undefined;
  hasMetaCredentials: boolean;
}): WhatsAppReadinessResponse {
  const dispatchSwitchEnabled = isLiveWhatsAppEnabled(params.liveFlag);
  const providerConfigPresent = params.hasMetaCredentials === true;
  const dispatchPermitted = dispatchSwitchEnabled && providerConfigPresent;

  if (!dispatchSwitchEnabled) {
    return {
      source: "supabase_edge_function",
      dispatchSwitchEnabled: false,
      providerConfigPresent,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "dispatch_switch_disabled",
      note: "Live WhatsApp dispatch switch is disabled on the Edge Function. Emergency SOS and GPS remain active without WhatsApp alerts.",
    };
  }

  if (!providerConfigPresent) {
    return {
      source: "supabase_edge_function",
      dispatchSwitchEnabled: true,
      providerConfigPresent: false,
      dispatchPermitted: false,
      metaSenderAndTemplateApprovalVerified: false,
      reason: "provider_config_missing",
      note: "Live dispatch switch is enabled, but required Meta provider configuration is missing on the Edge Function. Dispatch remains blocked.",
    };
  }

  return {
    source: "supabase_edge_function",
    dispatchSwitchEnabled: true,
    providerConfigPresent: true,
    dispatchPermitted: true,
    metaSenderAndTemplateApprovalVerified: false,
    reason: "dispatch_permitted",
    note: "Edge Function dispatch switch is enabled and provider credentials are present, permitting dispatch attempts. Meta sender status and template approval are not verified by environment variables.",
  };
}

export function evaluateLiveDispatchGate(params: {
  isTestSession: boolean;
  dryRun: boolean;
  liveFlag: string | null | undefined;
  hasMetaCredentials: boolean;
}): { action: "simulate" } | { action: "reject"; status: 503; error: string } | { action: "allow_live" } {
  if (params.isTestSession || params.dryRun) {
    return { action: "simulate" };
  }
  if (!isLiveWhatsAppEnabled(params.liveFlag)) {
    return {
      action: "reject",
      status: 503,
      error:
        "Live WhatsApp emergency alerts are disabled on the server. SOS remains active; call 112 or contact trusted people directly.",
    };
  }
  if (!params.hasMetaCredentials) {
    return {
      action: "reject",
      status: 503,
      error:
        "WhatsApp provider is not configured. Live notifications remain disabled; SOS stays active — call 112 or contact trusted people directly.",
    };
  }
  return { action: "allow_live" };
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
