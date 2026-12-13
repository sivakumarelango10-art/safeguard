import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyLocationFreshness,
  enqueuePendingLocationPoint,
  formatNotificationStatus,
  generateIdempotencyKey,
  isAuthSessionError,
} from "../lib/sos.ts";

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

test("isAuthSessionError detects expired JWT and 401/403 status", () => {
  assert.equal(isAuthSessionError({ status: 401, message: "Unauthorized" }), true);
  assert.equal(isAuthSessionError({ message: "JWT expired" }), true);
  assert.equal(isAuthSessionError({ status: 400, message: "duplicate key" }), false);
});

test("formatNotificationStatus preserves honest provider acceptance distinction", () => {
  assert.match(formatNotificationStatus("sent"), /delivery pending/i);
  assert.match(formatNotificationStatus("simulated"), /not sent/i);
  assert.match(formatNotificationStatus("delivered"), /confirmed via webhook/i);
});
