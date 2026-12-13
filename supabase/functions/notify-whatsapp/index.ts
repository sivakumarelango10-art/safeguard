import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigin = Deno.env.get("APP_ORIGIN") ?? "http://localhost:3000";
const corsHeaders = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function getProjectKey(legacyName: string, keyMapName: string): string | null {
  const legacy = Deno.env.get(legacyName);
  if (legacy) return legacy;
  try {
    const keyMap = JSON.parse(Deno.env.get(keyMapName) ?? "{}") as Record<string, string>;
    return keyMap.default ?? Object.values(keyMap)[0] ?? null;
  } catch {
    return null;
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = getProjectKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
  const serviceRoleKey = getProjectKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
  const accessToken = authorization.slice("Bearer ".length);

  const metaToken = Deno.env.get("META_WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = Deno.env.get("META_WHATSAPP_PHONE_NUMBER_ID");
  const graphVersion = Deno.env.get("META_GRAPH_API_VERSION");
  const templateName = Deno.env.get("META_WHATSAPP_TEMPLATE_NAME");
  const templateLanguage = Deno.env.get("META_WHATSAPP_TEMPLATE_LANGUAGE") ?? "en";

  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: "Supabase server configuration is incomplete" }, 500);
  if (!metaToken || !phoneNumberId || !graphVersion || !templateName) {
    return json({ error: "WhatsApp provider is not configured. SOS remains active; use the phone/call fallback." }, 503);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(accessToken);
  if (authError || !authData.user) return json({ error: "Invalid user session" }, 401);

  let payload: { sessionId?: string };
  try { payload = await req.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
  if (!payload.sessionId) return json({ error: "sessionId is required" }, 400);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: emergency, error: sessionError } = await admin
    .from("emergency_sessions")
    .select("id,owner_id,status,started_at,last_latitude,last_longitude")
    .eq("id", payload.sessionId)
    .eq("owner_id", authData.user.id)
    .single();

  if (sessionError || !emergency) return json({ error: "Emergency session not found" }, 404);
  if (emergency.status !== "active") return json({ error: "Emergency session is not active" }, 409);

  const { data: contacts, error: contactsError } = await admin
    .from("trusted_contacts")
    .select("id,contact_name,phone_number")
    .eq("owner_id", authData.user.id)
    .eq("is_active", true)
    .eq("whatsapp_opt_in", true);

  if (contactsError) return json({ error: "Could not load opted-in contacts" }, 500);
  if (!contacts?.length) return json({ sent: 0, failed: 0, message: "No active WhatsApp-opted-in contacts." });

  const mapUrl = emergency.last_latitude !== null && emergency.last_longitude !== null
    ? `https://maps.google.com/?q=${emergency.last_latitude},${emergency.last_longitude}`
    : "Location not available yet";
  const endpoint = `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`;

  const outcomes = await Promise.all(contacts.map(async (contact) => {
    const normalizedPhone = contact.phone_number.replace(/[^0-9]/g, "");
    const message = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: normalizedPhone,
      type: "template",
      template: {
        name: templateName,
        language: { code: templateLanguage },
        components: [{
          type: "body",
          parameters: [
            { type: "text", text: contact.contact_name.slice(0, 60) },
            { type: "text", text: new Date(emergency.started_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) },
            { type: "text", text: mapUrl.slice(0, 500) },
          ],
        }],
      },
    };

    let status: "sent" | "failed" = "failed";
    let providerMessageId: string | null = null;
    let errorMessage: string | null = null;

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${metaToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(message),
      });
      const result = await response.json();
      if (!response.ok) {
        errorMessage = JSON.stringify(result).slice(0, 1000);
      } else {
        status = "sent";
        providerMessageId = result.messages?.[0]?.id ?? null;
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Unknown provider error";
    }

    await admin.from("notification_logs").insert({
      session_id: emergency.id,
      contact_id: contact.id,
      channel: "whatsapp",
      status,
      provider_message_id: providerMessageId,
      error_message: errorMessage,
      sent_at: status === "sent" ? new Date().toISOString() : null,
    });

    return { contactId: contact.id, status, error: errorMessage };
  }));

  const sent = outcomes.filter((item) => item.status === "sent").length;
  const failed = outcomes.length - sent;
  return json({
    requested: outcomes.length,
    acceptedByProvider: sent,
    failed,
    outcomes,
    note: "Provider acceptance is not delivery confirmation. Delivery webhooks must be configured for delivered/read status.",
  });
});
