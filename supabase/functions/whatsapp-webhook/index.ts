import { createClient } from "npm:@supabase/supabase-js@2";
import { logStructured, resolveCorrelationId } from "../_shared/ops.ts";
import {
  constantTimeEqualStrings,
  extractMetaWebhookStatuses,
  shouldTransitionDeliveryStatus,
  verifyMetaSignature,
} from "./logic.ts";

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

Deno.serve(async (req) => {
  const correlationId = resolveCorrelationId(req.headers);
  if (req.method === "GET") {
    const verifyToken = Deno.env.get("META_WEBHOOK_VERIFY_TOKEN");
    if (!verifyToken) {
      return new Response("Webhook verify token not configured", { status: 503 });
    }
    const url = new URL(req.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token") ?? "";
    const challenge = url.searchParams.get("hub.challenge") ?? "";

    if (mode === "subscribe" && constantTimeEqualStrings(token, verifyToken)) {
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return new Response("Forbidden", { status: 403 });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  const appSecret = Deno.env.get("META_APP_SECRET");
  if (!appSecret) {
    return new Response(JSON.stringify({ error: "META_APP_SECRET is not configured" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }

  const rawBytes = new Uint8Array(await req.arrayBuffer());
  const sigHeader = req.headers.get("X-Hub-Signature-256");
  const validSig = await verifyMetaSignature(rawBytes, sigHeader, appSecret);
  if (!validSig) {
    return new Response(JSON.stringify({ error: "Invalid webhook signature" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = getProjectKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ error: "Supabase configuration incomplete" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const statuses = extractMetaWebhookStatuses(payload);
  if (statuses.length === 0) {
    return new Response(JSON.stringify({ processed: 0, updated: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let updated = 0;
  let deduped = 0;
  for (const item of statuses) {
    const { data: existing } = await admin
      .from("notification_logs")
      .select("id,status,delivered_at")
      .eq("provider_message_id", item.providerMessageId)
      .maybeSingle();

    if (!existing || !shouldTransitionDeliveryStatus(existing.status, item.status)) {
      if (existing && existing.status === item.status) deduped += 1;
      continue;
    }

    const patch: Record<string, unknown> = {
      status: item.status,
      provider_status: item.status,
      updated_at: new Date().toISOString(),
    };
    if (item.status === "delivered") {
      patch.delivered_at = item.timestampIso ?? new Date().toISOString();
    } else if (item.status === "read") {
      if (!existing.delivered_at) {
        patch.delivered_at = item.timestampIso ?? new Date().toISOString();
      }
      patch.read_at = item.timestampIso ?? new Date().toISOString();
    } else if (item.status === "failed") {
      patch.provider_error_code = item.errorCode;
      patch.error_message = item.errorMessage ?? "Delivery failed at Meta provider";
    }

    const { error } = await admin
      .from("notification_logs")
      .update(patch)
      .eq("id", existing.id);
    if (!error) updated += 1;
  }

  logStructured("whatsapp-webhook", "info", correlationId, "statuses_processed", {
    processed: statuses.length,
    updated,
    deduped,
  });

  return new Response(JSON.stringify({ processed: statuses.length, updated, deduped, correlationId }), {
    status: 200,
    headers: { "Content-Type": "application/json", "x-request-id": correlationId },
  });
});
