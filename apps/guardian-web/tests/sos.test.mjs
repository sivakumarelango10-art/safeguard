import test from "node:test";
import assert from "node:assert/strict";
import {
  WHATSAPP_UNAVAILABLE_SOS_MESSAGE,
  classifyLocationFreshness,
  createInitialWhatsAppReadiness,
  enqueuePendingLocationPoint,
  extractEdgeFunctionError,
  formatNotificationStatus,
  generateIdempotencyKey,
  isAuthSessionError,
  parseEdgeWhatsAppReadiness,
  runSosActivation,
  runSosCloseSession,
} from "../lib/sos.ts";
import { GET as getHealth } from "../app/api/health/route.ts";

test("classifyLocationFreshness distinguishes fresh, aging, stale, and missing", () => {
  const now = Date.parse("2026-12-13T10:00:00.000Z");
  assert.equal(classifyLocationFreshness(null, now).state, "none");
  assert.equal(classifyLocationFreshness("2026-12-13T09:59:50.000Z", now).state, "fresh");
  assert.equal(classifyLocationFreshness("2026-12-13T09:59:00.000Z", now).state, "aging");
  assert.equal(classifyLocationFreshness("2026-12-13T09:55:00.000Z", now).state, "stale");
});

test("enqueuePendingLocationPoint caps buffered points at 50", () => {
  let queue = [];
  for (let i = 0; i < 60; i++) {
    queue = enqueuePendingLocationPoint(queue, {
      session_id: "00000000-0000-4000-8000-000000000001",
      latitude: 12.9 + i * 0.001,
      longitude: 77.6,
      accuracy_m: 10,
      captured_at: new Date().toISOString(),
    });
  }
  assert.equal(queue.length, 50);
  assert.ok(queue[0].latitude > 12.909);
});

test("generateIdempotencyKey creates valid alphanumeric/underscore keys", () => {
  const key = generateIdempotencyKey("test");
  assert.match(key, /^[a-zA-Z0-9_-]{8,128}$/);
});

test("isAuthSessionError detects expired JWT, direct status, and FunctionsHttpError context status", () => {
  assert.equal(isAuthSessionError({ status: 401, message: "Unauthorized" }), true);
  assert.equal(isAuthSessionError({ context: { status: 401 }, message: "Edge error" }), true);
  assert.equal(isAuthSessionError({ context: { status: 403 }, message: "Forbidden" }), true);
  assert.equal(isAuthSessionError({ message: "JWT expired" }), true);
  assert.equal(isAuthSessionError({ status: 400, message: "duplicate key" }), false);
});

test("extractEdgeFunctionError extracts JSON error payload and HTTP status cleanly", async () => {
  const err = {
    message: "Edge Function returned a non-2xx status code",
    context: new Response(JSON.stringify({ error: "Dispatch blocked on Edge Function" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    }),
  };
  const parsed = await extractEdgeFunctionError(err);
  assert.equal(parsed.status, 503);
  assert.equal(parsed.message, "Dispatch blocked on Edge Function");
});

test("formatNotificationStatus preserves honest provider acceptance distinction", () => {
  assert.match(formatNotificationStatus("sent"), /delivery pending/i);
  assert.match(formatNotificationStatus("simulated"), /not sent/i);
  assert.match(formatNotificationStatus("delivered"), /confirmed via webhook/i);
});

test("/api/health reports web health without claiming authoritative WhatsApp readiness or leaking secrets", async () => {
  const prev = process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED;
  try {
    delete process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED;
    const resUnset = await getHealth(new Request("http://localhost/api/health"));
    assert.equal(resUnset.status, 200);
    const bodyUnset = await resUnset.json();
    assert.equal("liveAlertsEnabled" in bodyUnset, false);
    assert.equal(bodyUnset.webDispatchSwitchEnabled, false);
    assert.equal(bodyUnset.whatsappReadinessSource, "authenticated_edge_function");
    assert.equal(bodyUnset.ok, true);
    assert.equal(typeof bodyUnset.supabaseConfigured, "boolean");
    assert.equal("META_WHATSAPP_ACCESS_TOKEN" in bodyUnset, false);
    assert.equal("SAFEGUARD_LIVE_WHATSAPP_ENABLED" in bodyUnset, false);

    process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED = "true";
    const bodyTrue = await (await getHealth(new Request("http://localhost/api/health"))).json();
    assert.equal("liveAlertsEnabled" in bodyTrue, false);
    assert.equal(bodyTrue.webDispatchSwitchEnabled, true);
    assert.equal(bodyTrue.whatsappReadinessSource, "authenticated_edge_function");
  } finally {
    if (prev === undefined) delete process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED;
    else process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED = prev;
  }
});

test("parseEdgeWhatsAppReadiness fails closed on errors/inconsistent payloads and never assumes Meta approval", () => {
  const initial = createInitialWhatsAppReadiness();
  assert.equal(initial.checked, false);
  assert.equal(initial.dispatchPermitted, false);

  const failedInvoke = parseEdgeWhatsAppReadiness({
    data: null,
    error: { message: "Method not allowed", context: { status: 405 } },
  });
  assert.equal(failedInvoke.checked, true);
  assert.equal(failedInvoke.dispatchPermitted, false);
  assert.equal(failedInvoke.reason, "verification_unavailable");

  const inconsistentPayload = parseEdgeWhatsAppReadiness({
    data: { dispatchSwitchEnabled: false, providerConfigPresent: true, dispatchPermitted: true },
    error: null,
  });
  assert.equal(inconsistentPayload.dispatchPermitted, false);
  assert.equal(inconsistentPayload.reason, "dispatch_switch_disabled");

  const missingCreds = parseEdgeWhatsAppReadiness({
    data: { dispatchSwitchEnabled: true, providerConfigPresent: false, dispatchPermitted: false },
    error: null,
  });
  assert.equal(missingCreds.dispatchSwitchEnabled, true);
  assert.equal(missingCreds.providerConfigPresent, false);
  assert.equal(missingCreds.dispatchPermitted, false);
  assert.equal(missingCreds.reason, "provider_config_missing");

  const edgePermitted = parseEdgeWhatsAppReadiness({
    data: {
      dispatchSwitchEnabled: true,
      providerConfigPresent: true,
      dispatchPermitted: true,
      metaSenderAndTemplateApprovalVerified: true,
    },
    error: null,
  });
  assert.equal(edgePermitted.dispatchPermitted, true);
  assert.equal(edgePermitted.metaSenderAndTemplateApprovalVerified, false);
  assert.equal(edgePermitted.reason, "dispatch_permitted");
});

test("SOS activation stays available and starts GPS watch when Edge Function WhatsApp alerts are disabled", async () => {
  const prevVercelFlag = process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED;
  process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED = "true";
  const calls = [];
  let dispatchCalls = 0;

  try {
    const result = await runSosActivation({
      userId: "user-123",
      whatsappReadiness: { checked: true, dispatchPermitted: false },
      isOnline: true,
      verifyAuthUser: async () => ({ userId: "user-123", authError: null }),
      captureInitialPosition: async () => ({
        ok: true,
        latitude: 13.0827,
        longitude: 80.2707,
        accuracy: 12,
      }),
      createSessionRecord: async (input) => {
        calls.push({ type: "createSession", input });
        return { id: "session-abc", error: null };
      },
      recordInitialLocationAndEvent: async (params) => {
        calls.push({ type: "recordInitial", params });
      },
      startLocationWatch: (sessionId) => {
        calls.push({ type: "startWatch", sessionId });
      },
      invokeWhatsAppDispatch: async () => {
        dispatchCalls += 1;
        return { data: { acceptedByProvider: 1, requested: 1 }, error: null };
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.sessionId, "session-abc");
    assert.equal(result.locationStatus, "tracking");
    assert.equal(result.dispatchedWhatsApp, false);
    assert.equal(result.statusMessage, WHATSAPP_UNAVAILABLE_SOS_MESSAGE);
    assert.equal(result.statusMessage.toLowerCase().includes("notified"), false);
    assert.equal(dispatchCalls, 0);

    const createCall = calls.find((c) => c.type === "createSession");
    assert.ok(createCall);
    assert.equal(createCall.input.owner_id, "user-123");
    assert.equal(createCall.input.status, "active");
    assert.equal(createCall.input.is_test_mode, false);
    assert.equal(createCall.input.location_status, "tracking");

    const initialCall = calls.find((c) => c.type === "recordInitial");
    assert.ok(initialCall);
    assert.equal(initialCall.params.coords?.latitude, 13.0827);

    const watchCall = calls.find((c) => c.type === "startWatch");
    assert.ok(watchCall);
    assert.equal(watchCall.sessionId, "session-abc");
  } finally {
    if (prevVercelFlag === undefined) delete process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED;
    else process.env.SAFEGUARD_LIVE_WHATSAPP_ENABLED = prevVercelFlag;
  }
});

test("SOS activation still creates active session when Edge readiness unverified and GPS permission denied", async () => {
  let watchStarted = false;
  let dispatchCalls = 0;

  const result = await runSosActivation({
    userId: "user-123",
    whatsappReadiness: { checked: false, dispatchPermitted: false },
    isOnline: true,
    verifyAuthUser: async () => ({ userId: "user-123", authError: null }),
    captureInitialPosition: async () => ({ ok: false, status: "permission_denied" }),
    createSessionRecord: async (input) => {
      assert.equal(input.is_test_mode, false);
      assert.equal(input.location_status, "permission_denied");
      return { id: "session-denied-gps", error: null };
    },
    recordInitialLocationAndEvent: async () => {},
    startLocationWatch: () => {
      watchStarted = true;
    },
    invokeWhatsAppDispatch: async () => {
      dispatchCalls += 1;
      return { data: null, error: null };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.sessionId, "session-denied-gps");
  assert.equal(result.locationStatus, "permission_denied");
  assert.equal(result.dispatchedWhatsApp, false);
  assert.equal(result.statusMessage, WHATSAPP_UNAVAILABLE_SOS_MESSAGE);
  assert.ok(result.warningMessage);
  assert.equal(watchStarted, false);
  assert.equal(dispatchCalls, 0);
});

test("SOS activation dispatches when Edge permits and keeps session active if provider returns 503 or 401", async () => {
  let dispatchKey = "";
  let watchSession = "";

  const successResult = await runSosActivation({
    userId: "user-123",
    whatsappReadiness: { checked: true, dispatchPermitted: true },
    isOnline: true,
    verifyAuthUser: async () => ({ userId: "user-123", authError: null }),
    captureInitialPosition: async () => ({
      ok: true,
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy: 10,
    }),
    createSessionRecord: async () => ({ id: "session-live-ok", error: null }),
    recordInitialLocationAndEvent: async () => {},
    startLocationWatch: (sessionId) => {
      watchSession = sessionId;
    },
    invokeWhatsAppDispatch: async ({ idempotencyKey }) => {
      dispatchKey = idempotencyKey;
      return { data: { acceptedByProvider: 2, requested: 2 }, error: null };
    },
  });

  assert.equal(successResult.ok, true);
  assert.equal(successResult.dispatchedWhatsApp, true);
  assert.equal(watchSession, "session-live-ok");
  assert.ok(dispatchKey.startsWith("live_"));

  const rejectedResult = await runSosActivation({
    userId: "user-123",
    whatsappReadiness: { checked: true, dispatchPermitted: true },
    isOnline: true,
    verifyAuthUser: async () => ({ userId: "user-123", authError: null }),
    captureInitialPosition: async () => ({
      ok: true,
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy: 10,
    }),
    createSessionRecord: async () => ({ id: "session-live-503", error: null }),
    recordInitialLocationAndEvent: async () => {},
    startLocationWatch: () => {},
    invokeWhatsAppDispatch: async () => ({
      data: null,
      error: { message: "WhatsApp alerts disabled", status: 503 },
    }),
  });

  assert.equal(rejectedResult.ok, true);
  assert.equal(rejectedResult.sessionId, "session-live-503");
  assert.equal(rejectedResult.dispatchedWhatsApp, false);
  assert.ok(rejectedResult.warningMessage);

  const authFailureAfterCreate = await runSosActivation({
    userId: "user-123",
    whatsappReadiness: { checked: true, dispatchPermitted: true },
    isOnline: true,
    verifyAuthUser: async () => ({ userId: "user-123", authError: null }),
    captureInitialPosition: async () => ({
      ok: true,
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy: 10,
    }),
    createSessionRecord: async () => ({ id: "session-live-401", error: null }),
    recordInitialLocationAndEvent: async () => {},
    startLocationWatch: () => {},
    invokeWhatsAppDispatch: async () => ({
      data: null,
      error: { message: "Unauthorized", context: { status: 401 } },
    }),
  });

  assert.equal(authFailureAfterCreate.ok, true);
  assert.equal(authFailureAfterCreate.sessionId, "session-live-401");
  assert.equal(authFailureAfterCreate.dispatchedWhatsApp, false);
  assert.ok(authFailureAfterCreate.warningMessage);
});

test("SOS session resolve and cancel stop GPS watch and preserve closed state", async () => {
  let watchStopped = 0;
  let lastPatch = null;

  const resolved = await runSosCloseSession({
    sessionId: "session-close-1",
    ownerId: "user-123",
    targetStatus: "resolved",
    trackingState: "tracking",
    resolutionNote: "  Reached home safely  ",
    stopLocationWatch: () => {
      watchStopped += 1;
    },
    updateSessionRecord: async (patch) => {
      lastPatch = patch;
      return { error: null };
    },
  });

  assert.equal(resolved.ok, true);
  assert.equal(watchStopped, 1);
  assert.equal(lastPatch.status, "resolved");
  assert.equal(lastPatch.location_status, "stopped");
  assert.equal(lastPatch.resolution_note, "Reached home safely");
  assert.ok(lastPatch.ended_at);

  const cancelled = await runSosCloseSession({
    sessionId: "session-close-2",
    ownerId: "user-123",
    targetStatus: "cancelled",
    trackingState: "permission_denied",
    resolutionNote: "   ",
    stopLocationWatch: () => {
      watchStopped += 1;
    },
    updateSessionRecord: async (patch) => {
      lastPatch = patch;
      return { error: null };
    },
  });

  assert.equal(cancelled.ok, true);
  assert.equal(watchStopped, 2);
  assert.equal(lastPatch.status, "cancelled");
  assert.equal(lastPatch.location_status, "permission_denied");
  assert.equal(lastPatch.resolution_note, null);
  assert.ok(lastPatch.ended_at);
});
