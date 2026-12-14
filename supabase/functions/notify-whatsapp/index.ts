import { createClient } from "npm:@supabase/supabase-js@2";
import { logStructured, resolveCorrelationId } from "../_shared/ops.ts";
import {
  buildCorsHeaders,
  buildWhatsAppTemplatePayload,
  evaluateLiveDispatchGate,
  evaluateWhatsAppReadiness,
  hasRequiredMetaDispatchConfig,
  isReadinessRequestBody,
  isRetryableHttpStatus,
  validateNotifyRequestBody,
} from "./logic.ts";

const RATE_LIMIT_WINDOW_SECONDS = Math.max(
  15,
  Number.parseInt(Deno.env.get("SAFEGUARD_DISPATCH_COOLDOWN_SECONDS") ?? "60", 10) || 60,
);
const HOURLY_DISPATCH_LIMIT = Math.max(
  1,
  Number.parseInt(Deno.env.get("SAFEGUARD_HOURLY_DISPATCH_LIMIT") ?? "10", 10) || 10,
);
const MAX_ATTEMPTS = 3;
const MAP_URL_TEMPLATE =
  Deno.env.get("MAP_URL_TEMPLATE")?.trim() || "https://maps.google.com/?q={lat},{lng}";

function getProjectKey(legacyName: string, keyMapName: string, singleName: string): string | null {
  const legacy = Deno.env.get(legacyName);
  if (legacy) return legacy;
  const single = Deno.env.get(singleName);
  if (single) return single;
  try {
    const keyMap = JSON.parse(Deno.env.get(keyMapName) ?? "{}") as Record<string, string>;
    return keyMap.default ?? Object.values(keyMap)[0] ?? null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.serve(async (req) => {
  const correlationId = resolveCorrelationId(req.headers);
  const corsHeaders = buildCorsHeaders(req.headers.get("Origin"), Deno.env.get("APP_ORIGIN"), "GET, POST, OPTIONS");
  const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        ...corsHeaders,
        ...extraHeaders,
        "x-request-id": correlationId,
        "Content-Type": "application/json",
      },
    });

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = getProjectKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_PUBLISHABLE_KEY");
  const serviceRoleKey = getProjectKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY");
  const accessToken = authorization.slice("Bearer ".length).trim();

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: "Supabase server configuration is incomplete" }, 500);
  }
  if (!accessToken) return json({ error: "Unauthorized" }, 401);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(accessToken);
  if (authError || !authData.user) return json({ error: "Invalid or expired user session" }, 401);

  const metaToken = Deno.env.get("META_WHATSAPP_ACCESS_TOKEN")?.trim() || null;
  const phoneNumberId = Deno.env.get("META_WHATSAPP_PHONE_NUMBER_ID")?.trim() || null;
  const graphVersion = Deno.env.get("META_GRAPH_API_VERSION")?.trim() || null;
  const templateName = Deno.env.get("META_WHATSAPP_TEMPLATE_NAME")?.trim() || null;
  const templateLanguage = Deno.env.get("META_WHATSAPP_TEMPLATE_LANGUAGE")?.trim() || "en";
  const hasMetaCredentials = hasRequiredMetaDispatchConfig({
    metaToken,
    phoneNumberId,
    graphVersion,
    templateName,
  });
  const liveFlag = Deno.env.get("SAFEGUARD_LIVE_WHATSAPP_ENABLED");
  const readiness = evaluateWhatsAppReadiness({ liveFlag, hasMetaCredentials });

  if (req.method === "GET") {
    return json({ correlationId, ...readiness }, 200, { "Cache-Control": "no-store" });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  if (isReadinessRequestBody(rawBody)) {
    return json({ correlationId, ...readiness }, 200, { "Cache-Control": "no-store" });
  }

  const parsed = validateNotifyRequestBody(rawBody);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: emergency, error: sessionError } = await admin
    .from("emergency_sessions")
    .select("id,owner_id,status,is_test_mode,started_at,last_latitude,last_longitude")
    .eq("id", parsed.sessionId)
    .eq("owner_id", authData.user.id)
    .single();

  if (sessionError || !emergency) return json({ error: "Emergency session not found" }, 404);
  if (emergency.status !== "active") return json({ error: "Emergency session is not active" }, 409);

  if (parsed.idempotencyKey) {
    const { data: existingLogs } = await admin
      .from("notification_logs")
      .select("contact_id,status,error_message,is_test_mode")
      .eq("session_id", emergency.id)
      .eq("idempotency_key", parsed.idempotencyKey);

    if (existingLogs && existingLogs.length > 0) {
      const sent = existingLogs.filter((row) => row.status === "sent" || row.status === "delivered" || row.status === "read").length;
      const failed = existingLogs.filter((row) => row.status === "failed").length;
      const simulated = existingLogs.some((row) => row.is_test_mode || row.status === "simulated");
      return json({
        deduplicated: true,
        simulated,
        mode: simulated ? "test" : "live",
        requested: existingLogs.length,
        acceptedByProvider: sent,
        failed,
        outcomes: existingLogs.map((row) => ({
          contactId: row.contact_id,
          status: row.status,
          error: row.error_message,
        })),
        note: "Duplicate request prevented by idempotency key.",
      });
    }
  }

  const gate = evaluateLiveDispatchGate({
    isTestSession: Boolean(emergency.is_test_mode),
    dryRun: parsed.dryRun,
    liveFlag,
    hasMetaCredentials,
  });

  if (gate.action === "reject") {
    logStructured("notify-whatsapp", "warn", correlationId, "live_dispatch_disabled", {
      sessionPrefix: emergency.id.slice(0, 8),
      status: gate.status,
    });
    return json({ error: gate.error }, gate.status);
  }

  const { data: contacts, error: contactsError } = await admin
    .from("trusted_contacts")
    .select("id,contact_name,phone_number")
    .eq("owner_id", authData.user.id)
    .eq("is_active", true)
    .eq("whatsapp_opt_in", true);

  if (contactsError) return json({ error: "Could not load opted-in contacts" }, 500);
  if (!contacts?.length) {
    return json({
      simulated: gate.action === "simulate",
      mode: gate.action === "simulate" ? "test" : "live",
      requested: 0,
      acceptedByProvider: 0,
      failed: 0,
      outcomes: [],
      message: "No active WhatsApp-opted-in contacts.",
    });
  }

  // Safe test/dry-run mode MUST NEVER dispatch live WhatsApp messages.
  if (gate.action === "simulate") {
    const rows = contacts.map((contact) => ({
      session_id: emergency.id,
      contact_id: contact.id,
      channel: "whatsapp",
      status: "simulated",
      is_test_mode: true,
      idempotency_key: parsed.idempotencyKey,
      attempt_count: 1,
      provider_status: "simulated_no_dispatch",
      error_message: null,
      sent_at: null,
    }));

    const { error: simLogErr } = await admin.from("notification_logs").insert(rows);
    if (simLogErr) {
      logStructured("notify-whatsapp", "error", correlationId, "sim_log_insert_failed", {
        error: simLogErr.message,
      });
      return json({ error: "Failed to record test notification logs" }, 500);
    }
    const { error: simEventErr } = await admin.from("emergency_session_events").insert({
      session_id: emergency.id,
      owner_id: authData.user.id,
      event_type: "test_dispatch",
      details: { contact_count: contacts.length, dry_run: parsed.dryRun },
    });
    if (simEventErr) {
      logStructured("notify-whatsapp", "warn", correlationId, "sim_event_insert_failed", {
        error: simEventErr.message,
      });
    }

    return json({
      simulated: true,
      mode: "test",
      requested: contacts.length,
      acceptedByProvider: 0,
      failed: 0,
      outcomes: contacts.map((contact) => ({
        contactId: contact.id,
        status: "simulated",
        error: null,
      })),
      note: "Safe test mode active. No WhatsApp messages were sent to Meta or contacts.",
    });
  }

  // Rate limit live dispatches: 60s per-session cooldown + hourly per-owner cap
  const cutoffIso = new Date(Date.now() - RATE_LIMIT_WINDOW_SECONDS * 1000).toISOString();
  const hourCutoffIso = new Date(Date.now() - 3600 * 1000).toISOString();
  const [{ data: recentLogs }, { count: hourlyDispatches }] = await Promise.all([
    admin
      .from("notification_logs")
      .select("id")
      .eq("session_id", emergency.id)
      .eq("is_test_mode", false)
      .gte("created_at", cutoffIso)
      .limit(1),
    admin
      .from("emergency_session_events")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", authData.user.id)
      .eq("event_type", "live_dispatch")
      .gte("created_at", hourCutoffIso),
  ]);

  if (recentLogs && recentLogs.length > 0) {
    return json(
      { error: "Rate limit exceeded. Wait 60 seconds before re-sending live alerts for this session." },
      429,
      { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) },
    );
  }

  if ((hourlyDispatches ?? 0) >= HOURLY_DISPATCH_LIMIT) {
    return json(
      { error: "Hourly live alert dispatch limit reached. Call emergency services or contact trusted people directly." },
      429,
      { "Retry-After": "300" },
    );
  }

  if (
    gate.action !== "allow_live" ||
    !metaToken ||
    !phoneNumberId ||
    !graphVersion ||
    !templateName
  ) {
    return json(
      {
        error:
          "WhatsApp provider is not configured. Live notifications remain disabled; SOS stays active — call 112 or contact trusted people directly.",
      },
      503,
    );
  }

  const mapUrl =
    emergency.last_latitude !== null && emergency.last_longitude !== null
      ? MAP_URL_TEMPLATE
          .replace("{lat}", String(emergency.last_latitude))
          .replace("{lng}", String(emergency.last_longitude))
      : "Location not available yet";
  const endpoint = `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`;

  const outcomes = await Promise.all(
    contacts.map(async (contact) => {
      const payload = buildWhatsAppTemplatePayload({
        toPhone: contact.phone_number,
        templateName,
        templateLanguage,
        contactName: contact.contact_name,
        startedAtIso: emergency.started_at,
        mapUrl,
      });

      let status: "sent" | "failed" = "failed";
      let providerMessageId: string | null = null;
      let providerErrorCode: string | null = null;
      let errorMessage: string | null = null;
      let attempts = 0;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        attempts = attempt;
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${metaToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(8000),
          });
          const result = (await response.json().catch(() => ({}))) as {
            messages?: Array<{ id?: string }>;
            error?: { code?: number | string; message?: string };
          };

          if (response.ok) {
            status = "sent";
            providerMessageId = result.messages?.[0]?.id ?? null;
            errorMessage = null;
            providerErrorCode = null;
            break;
          }

          providerErrorCode = result.error?.code !== undefined ? String(result.error.code) : String(response.status);
          errorMessage = (result.error?.message ?? JSON.stringify(result)).slice(0, 1000);

          if (!isRetryableHttpStatus(response.status) || attempt === MAX_ATTEMPTS) {
            break;
          }
        } catch (err) {
          errorMessage = (err instanceof Error ? err.message : "Unknown provider network error").slice(0, 1000);
          if (attempt === MAX_ATTEMPTS) break;
        }

        await sleep(attempt === 1 ? 250 : 750);
      }

      const { error: logInsertErr } = await admin.from("notification_logs").insert({
        session_id: emergency.id,
        contact_id: contact.id,
        channel: "whatsapp",
        status,
        is_test_mode: false,
        idempotency_key: parsed.idempotencyKey,
        attempt_count: attempts,
        provider_message_id: providerMessageId,
        provider_status: status === "sent" ? "accepted" : "failed",
        provider_error_code: providerErrorCode,
        error_message: errorMessage,
        sent_at: status === "sent" ? new Date().toISOString() : null,
      });
      if (logInsertErr) {
        logStructured("notify-whatsapp", "error", correlationId, "live_log_insert_failed", {
          sessionPrefix: emergency.id.slice(0, 8),
          error: logInsertErr.message,
        });
      }

      return { contactId: contact.id, status, error: errorMessage };
    }),
  );

  const sent = outcomes.filter((item) => item.status === "sent").length;
  const failed = outcomes.length - sent;

  await admin.from("emergency_session_events").insert({
    session_id: emergency.id,
    owner_id: authData.user.id,
    event_type: "live_dispatch",
    details: { requested: outcomes.length, accepted: sent, failed, correlation_id: correlationId },
  });

  logStructured("notify-whatsapp", failed > 0 ? "warn" : "info", correlationId, "live_dispatch_complete", {
    sessionPrefix: emergency.id.slice(0, 8),
    requested: outcomes.length,
    acceptedByProvider: sent,
    failed,
  });

  return json({
    correlationId,
    simulated: false,
    mode: "live",
    requested: outcomes.length,
    acceptedByProvider: sent,
    failed,
    outcomes,
    note: "Provider acceptance is not delivery confirmation. Delivery webhooks update status when Meta confirms delivery.",
  });
});
