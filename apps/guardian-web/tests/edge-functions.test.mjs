import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCorsHeaders,
  buildWhatsAppTemplatePayload,
  evaluateLiveDispatchGate,
  evaluateWhatsAppReadiness,
  hasRequiredMetaDispatchConfig,
  isLiveWhatsAppEnabled,
  isReadinessRequestBody,
  isRetryableHttpStatus,
  validateNotifyRequestBody,
} from "../../../supabase/functions/notify-whatsapp/logic.ts";
import {
  constantTimeEqualStrings,
  extractMetaWebhookStatuses,
  shouldTransitionDeliveryStatus,
  verifyMetaSignature,
} from "../../../supabase/functions/whatsapp-webhook/logic.ts";
import {
  authorizePurgeRequest,
  summarizeRunStatus,
} from "../../../supabase/functions/purge-expired-evidence/logic.ts";
import {
  DELETE_CONFIRMATION_PHRASE,
  validateDeleteConfirmation,
} from "../../../supabase/functions/delete-account/logic.ts";

test("buildCorsHeaders restricts origin to allowlist without wildcard", () => {
  const allowed = buildCorsHeaders("https://app.safeguard.in", "http://localhost:3000, https://app.safeguard.in");
  assert.equal(allowed["Access-Control-Allow-Origin"], "https://app.safeguard.in");

  const rejected = buildCorsHeaders("https://evil.example.com", "http://localhost:3000, https://app.safeguard.in");
  assert.equal(rejected["Access-Control-Allow-Origin"], "http://localhost:3000");
  assert.notEqual(rejected["Access-Control-Allow-Origin"], "*");
});

test("validateNotifyRequestBody validates sessionId UUID and idempotencyKey", () => {
  const valid = validateNotifyRequestBody({
    sessionId: "550e8400-e29b-41d4-a716-446655440000",
    idempotencyKey: "test_12345678",
    dryRun: true,
  });
  assert.equal(valid.ok, true);

  assert.equal(validateNotifyRequestBody({ sessionId: "not-a-uuid" }).ok, false);
  assert.equal(
    validateNotifyRequestBody({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      idempotencyKey: "bad key!",
    }).ok,
    false,
  );
});

test("isRetryableHttpStatus retries only 429 and 5xx", () => {
  assert.equal(isRetryableHttpStatus(429), true);
  assert.equal(isRetryableHttpStatus(503), true);
  assert.equal(isRetryableHttpStatus(400), false);
  assert.equal(isRetryableHttpStatus(401), false);
  assert.equal(isRetryableHttpStatus(404), false);
});

test("isLiveWhatsAppEnabled only returns true when exact string 'true' is set", () => {
  assert.equal(isLiveWhatsAppEnabled(undefined), false);
  assert.equal(isLiveWhatsAppEnabled(null), false);
  assert.equal(isLiveWhatsAppEnabled(""), false);
  assert.equal(isLiveWhatsAppEnabled("false"), false);
  assert.equal(isLiveWhatsAppEnabled("1"), false);
  assert.equal(isLiveWhatsAppEnabled("TRUE"), false);
  assert.equal(isLiveWhatsAppEnabled(" true "), false);
  assert.equal(isLiveWhatsAppEnabled("true"), true);
});

test("evaluateLiveDispatchGate blocks live dispatch with 503 when flag missing or false, preserves dry-run simulation", () => {
  assert.deepEqual(
    evaluateLiveDispatchGate({
      isTestSession: false,
      dryRun: false,
      liveFlag: undefined,
      hasMetaCredentials: true,
    }),
    {
      action: "reject",
      status: 503,
      error:
        "Live WhatsApp emergency alerts are disabled on the server. SOS remains active; call 112 or contact trusted people directly.",
    },
  );

  assert.equal(
    evaluateLiveDispatchGate({
      isTestSession: false,
      dryRun: false,
      liveFlag: "false",
      hasMetaCredentials: true,
    }).action,
    "reject",
  );

  assert.deepEqual(
    evaluateLiveDispatchGate({
      isTestSession: false,
      dryRun: false,
      liveFlag: "true",
      hasMetaCredentials: true,
    }),
    { action: "allow_live" },
  );

  assert.equal(
    evaluateLiveDispatchGate({
      isTestSession: false,
      dryRun: false,
      liveFlag: "true",
      hasMetaCredentials: false,
    }).action,
    "reject",
  );

  assert.deepEqual(
    evaluateLiveDispatchGate({
      isTestSession: true,
      dryRun: false,
      liveFlag: "true",
      hasMetaCredentials: true,
    }),
    { action: "simulate" },
  );

  assert.deepEqual(
    evaluateLiveDispatchGate({
      isTestSession: false,
      dryRun: true,
      liveFlag: undefined,
      hasMetaCredentials: true,
    }),
    { action: "simulate" },
  );
});

test("hasRequiredMetaDispatchConfig and isReadinessRequestBody enforce non-empty credentials and explicit action", () => {
  assert.equal(
    hasRequiredMetaDispatchConfig({
      metaToken: "token",
      phoneNumberId: "12345",
      graphVersion: "v21.0",
      templateName: "safeguard_alert",
    }),
    true,
  );
  assert.equal(
    hasRequiredMetaDispatchConfig({
      metaToken: "   ",
      phoneNumberId: "12345",
      graphVersion: "v21.0",
      templateName: "safeguard_alert",
    }),
    false,
  );
  assert.equal(isReadinessRequestBody({ action: "readiness" }), true);
  assert.equal(isReadinessRequestBody({ sessionId: "550e8400-e29b-41d4-a716-446655440000" }), false);
  assert.equal(isReadinessRequestBody(null), false);
});

test("evaluateWhatsAppReadiness reports switch, config, dispatch permission honestly without leaking secrets", () => {
  const disabled = evaluateWhatsAppReadiness({ liveFlag: "false", hasMetaCredentials: false });
  assert.equal(disabled.source, "supabase_edge_function");
  assert.equal(disabled.dispatchSwitchEnabled, false);
  assert.equal(disabled.providerConfigPresent, false);
  assert.equal(disabled.dispatchPermitted, false);
  assert.equal(disabled.metaSenderAndTemplateApprovalVerified, false);
  assert.equal(disabled.reason, "dispatch_switch_disabled");

  const missingCreds = evaluateWhatsAppReadiness({ liveFlag: "true", hasMetaCredentials: false });
  assert.equal(missingCreds.dispatchSwitchEnabled, true);
  assert.equal(missingCreds.providerConfigPresent, false);
  assert.equal(missingCreds.dispatchPermitted, false);
  assert.equal(missingCreds.metaSenderAndTemplateApprovalVerified, false);
  assert.equal(missingCreds.reason, "provider_config_missing");

  const permitted = evaluateWhatsAppReadiness({ liveFlag: "true", hasMetaCredentials: true });
  assert.equal(permitted.dispatchSwitchEnabled, true);
  assert.equal(permitted.providerConfigPresent, true);
  assert.equal(permitted.dispatchPermitted, true);
  assert.equal(permitted.metaSenderAndTemplateApprovalVerified, false);
  assert.equal(permitted.reason, "dispatch_permitted");

  const serialized = JSON.stringify({ disabled, missingCreds, permitted });
  assert.equal(serialized.includes("META_WHATSAPP_ACCESS_TOKEN"), false);
  assert.equal(serialized.includes("META_APP_SECRET"), false);
  assert.equal(serialized.includes("META_WEBHOOK_VERIFY_TOKEN"), false);
});

test("buildWhatsAppTemplatePayload strips + for Meta recipient format", () => {
  const payload = buildWhatsAppTemplatePayload({
    toPhone: "+919876543210",
    templateName: "safeguard_sos_alert",
    templateLanguage: "en",
    contactName: "Asha",
    startedAtIso: "2026-12-13T10:00:00.000Z",
    mapUrl: "https://maps.google.com/?q=12.9,77.6",
  });
  assert.equal(payload.to, "919876543210");
});

test("verifyMetaSignature validates HMAC-SHA256 signature and rejects tampering", async () => {
  const secret = "test_meta_app_secret";
  const body = new TextEncoder().encode(JSON.stringify({ entry: [] }));

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  const hex = Array.from(sig)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  assert.equal(await verifyMetaSignature(body, `sha256=${hex}`, secret), true);
  assert.equal(await verifyMetaSignature(body, `sha256=${hex}`, "wrong_secret"), false);
  assert.equal(await verifyMetaSignature(new TextEncoder().encode("{}"), `sha256=${hex}`, secret), false);
  assert.equal(await verifyMetaSignature(body, null, secret), false);
  assert.equal(constantTimeEqualStrings("abc", "abc"), true);
  assert.equal(constantTimeEqualStrings("abc", "abd"), false);
});

test("extractMetaWebhookStatuses and shouldTransitionDeliveryStatus enforce monotonic updates", () => {
  const statuses = extractMetaWebhookStatuses({
    entry: [
      {
        changes: [
          {
            value: {
              statuses: [
                { id: "wamid.123", status: "delivered", timestamp: "1797152955" },
                { id: "wamid.456", status: "failed", errors: [{ code: 131026, message: "Undeliverable" }] },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(statuses.length, 2);
  assert.equal(statuses[0].providerMessageId, "wamid.123");
  assert.equal(statuses[1].errorCode, "131026");

  assert.equal(shouldTransitionDeliveryStatus("sent", "delivered"), true);
  assert.equal(shouldTransitionDeliveryStatus("delivered", "sent"), false);
  assert.equal(shouldTransitionDeliveryStatus("delivered", "failed"), false);
  assert.equal(shouldTransitionDeliveryStatus("simulated", "delivered"), false);
});

test("authorizePurgeRequest enforces cron secret or service key fail-closed", () => {
  assert.equal(
    authorizePurgeRequest({
      cronHeader: null,
      authHeader: null,
      expectedCronSecret: null,
      expectedServiceKey: null,
    }).status,
    503,
  );
  assert.equal(
    authorizePurgeRequest({
      cronHeader: "wrong",
      authHeader: null,
      expectedCronSecret: "secret123",
      expectedServiceKey: "svc456",
    }).status,
    401,
  );
  assert.equal(
    authorizePurgeRequest({
      cronHeader: "secret123",
      authHeader: null,
      expectedCronSecret: "secret123",
      expectedServiceKey: "svc456",
    }).ok,
    true,
  );
  assert.equal(summarizeRunStatus(2, 0), "completed");
  assert.equal(summarizeRunStatus(1, 1), "completed_with_errors");
  assert.equal(summarizeRunStatus(0, 2), "failed");
});

test("validateDeleteConfirmation enforces exact confirmation phrase", () => {
  assert.equal(validateDeleteConfirmation({ confirmation: DELETE_CONFIRMATION_PHRASE }).ok, true);
  assert.equal(validateDeleteConfirmation({ confirmation: "delete" }).ok, false);
  assert.equal(validateDeleteConfirmation(null).ok, false);
});
