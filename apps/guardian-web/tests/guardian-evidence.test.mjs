import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGuardianInviteLink,
  formatScopeBadges,
  validateGuardianInviteInput,
} from "../lib/guardian.ts";
import {
  buildEvidenceStoragePath,
  computeBlobSha256Hex,
  formatDurationSeconds,
  formatFileSize,
} from "../lib/evidence.ts";

test("validateGuardianInviteInput enforces email, label, and keeps viewSessions on when sub-scopes enabled", () => {
  const valid = validateGuardianInviteInput({
    email: " Guardian@Example.COM ",
    label: "  Sister  ",
    scopes: {
      viewSessions: false,
      viewLiveLocation: true,
      viewLocationHistory: false,
      viewEvidence: false,
    },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.email, "guardian@example.com");
    assert.equal(valid.label, "Sister");
    assert.equal(valid.scopes.viewSessions, true);
  }

  const badEmail = validateGuardianInviteInput({
    email: "not-an-email",
    label: "Sister",
    scopes: { viewSessions: true, viewLiveLocation: true, viewLocationHistory: false, viewEvidence: false },
  });
  assert.equal(badEmail.ok, false);
});

test("buildGuardianInviteLink URL-encodes invite token", () => {
  assert.equal(
    buildGuardianInviteLink("https://safeguard.example.com/", "abc+123"),
    "https://safeguard.example.com/?invite=abc%2B123",
  );
});

test("formatScopeBadges returns granted scope labels", () => {
  assert.deepEqual(
    formatScopeBadges({
      viewSessions: true,
      viewLiveLocation: true,
      viewLocationHistory: false,
      viewEvidence: true,
    }),
    ["Sessions", "Live location", "Evidence"],
  );
});

test("computeBlobSha256Hex computes accurate lowercase SHA-256 digest", async () => {
  const blob = new Blob(["safeguard-evidence"], { type: "text/plain" });
  const hash = await computeBlobSha256Hex(blob);
  assert.match(hash, /^[0-9a-f]{64}$/);
  const sameHash = await computeBlobSha256Hex(new Blob(["safeguard-evidence"]));
  assert.equal(hash, sameHash);
});

test("buildEvidenceStoragePath scopes paths under userId/sessionId/", () => {
  const path = buildEvidenceStoragePath("user-1", "session-2", "video/webm;codecs=vp8,opus");
  assert.ok(path.startsWith("user-1/session-2/"));
  assert.ok(path.endsWith(".webm"));
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatDurationSeconds(65), "1:05");
});
