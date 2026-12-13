import test from "node:test";
import assert from "node:assert/strict";
import { normalizePhoneInput, validateContactInput, validateE164Phone } from "../lib/phone.ts";

test("normalizePhoneInput strips spaces, hyphens, parentheses, and dots", () => {
  assert.equal(normalizePhoneInput(" +91 (987) 654-3210 "), "+919876543210");
  assert.equal(normalizePhoneInput("+1.415.555.0123"), "+14155550123");
});

test("validateE164Phone accepts valid Indian and international numbers", () => {
  assert.deepEqual(validateE164Phone("+91 98765 43210"), { ok: true, normalized: "+919876543210" });
  assert.deepEqual(validateE164Phone("+1 (415) 555-0123"), { ok: true, normalized: "+14155550123" });
  assert.deepEqual(validateE164Phone("+44 20 7946 0958"), { ok: true, normalized: "+442079460958" });
});

test("validateE164Phone rejects missing +, leading +0, letters, and out-of-range lengths", () => {
  assert.equal(validateE164Phone("").ok, false);
  assert.equal(validateE164Phone("9876543210").ok, false);
  assert.equal(validateE164Phone("+0123456789").ok, false);
  assert.equal(validateE164Phone("+91abc").ok, false);
  assert.equal(validateE164Phone("+1234567").ok, false);
  assert.equal(validateE164Phone("+1234567890123456").ok, false);
});

test("validateContactInput enforces required name, E.164 phone, and relationship length", () => {
  const valid = validateContactInput({
    contactName: "  Asha  ",
    phone: "+91 98765-43210",
    relationship: "  ",
  });
  assert.deepEqual(valid, {
    ok: true,
    normalized: { contactName: "Asha", phone: "+919876543210", relationship: null },
  });

  const invalid = validateContactInput({
    contactName: " ",
    phone: "9876543210",
    relationship: "x".repeat(61),
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.ok(invalid.errors.contactName);
    assert.ok(invalid.errors.phone);
    assert.ok(invalid.errors.relationship);
  }
});
