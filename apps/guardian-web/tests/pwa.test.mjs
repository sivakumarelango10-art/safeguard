import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import manifest from "../app/manifest.ts";
import {
  buildMagicLinkRedirectUrl,
  detectClientPlatform,
  extractAuthCallbackError,
  parseStandaloneSignInInput,
} from "../lib/pwa.ts";

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = buf.subarray(0, 8);
  assert.deepEqual(
    Array.from(sig),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `${filePath} must start with PNG magic bytes`,
  );
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length,
  };
}

test("Next.js manifest configures standalone iPhone/PWA launch and valid SAFEGUARD icons", () => {
  const m = manifest();
  assert.equal(m.name, "SAFEGUARD Guardian");
  assert.equal(m.short_name, "SAFEGUARD");
  assert.equal(m.display, "standalone");
  assert.equal(m.start_url, "/");
  assert.equal(m.scope, "/");
  assert.equal(m.theme_color, "#101114");
  assert.equal(m.background_color, "#101114");
  assert.ok(Array.isArray(m.icons) && m.icons.length >= 4);

  const publicDir = path.resolve(import.meta.dirname, "../public");
  const expectedIcons = [
    { src: "/icon-192.png", sizes: "192x192", width: 192, height: 192 },
    { src: "/icon-512.png", sizes: "512x512", width: 512, height: 512 },
    { src: "/icon-maskable-512.png", sizes: "512x512", width: 512, height: 512, purpose: "maskable" },
    { src: "/apple-touch-icon.png", sizes: "180x180", width: 180, height: 180 },
  ];

  for (const expected of expectedIcons) {
    const entry = m.icons.find(
      (item) => item.src === expected.src && (!expected.purpose || item.purpose === expected.purpose),
    );
    assert.ok(entry, `Manifest missing icon ${expected.src}`);
    assert.equal(entry.sizes, expected.sizes);
    assert.equal(entry.type, "image/png");

    const diskPath = path.join(publicDir, expected.src.replace(/^\//, ""));
    assert.equal(fs.existsSync(diskPath), true, `Missing PNG asset at ${diskPath}`);
    const dims = readPngDimensions(diskPath);
    assert.equal(dims.width, expected.width);
    assert.equal(dims.height, expected.height);
    assert.ok(dims.bytes > 1000);
  }
});

test("Root layout declares Apple standalone Web App meta, viewport-fit cover, and touch icon", () => {
  const layoutSource = fs.readFileSync(
    path.resolve(import.meta.dirname, "../app/layout.tsx"),
    "utf8",
  );
  assert.match(layoutSource, /manifest:\s*"\/manifest\.webmanifest"/);
  assert.match(layoutSource, /appleWebApp:\s*\{/);
  assert.match(layoutSource, /"apple-mobile-web-app-capable":\s*"yes"/);
  assert.match(layoutSource, /capable:\s*true/);
  assert.match(layoutSource, /statusBarStyle:\s*"black-translucent"/);
  assert.match(layoutSource, /url:\s*"\/apple-touch-icon\.png"/);
  assert.match(layoutSource, /viewportFit:\s*"cover"/);
  assert.match(layoutSource, /themeColor:\s*"#101114"/);
});

test("detectClientPlatform accurately distinguishes iOS Safari, iOS standalone PWA, and other browsers", () => {
  const iphoneSafari = detectClientPlatform({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    standaloneNavigator: false,
    matchMediaStandalone: false,
    isSecureContext: true,
  });
  assert.equal(iphoneSafari.isIOS, true);
  assert.equal(iphoneSafari.isIOSSafari, true);
  assert.equal(iphoneSafari.isStandalone, false);

  const iphoneStandalone = detectClientPlatform({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    standaloneNavigator: true,
    matchMediaStandalone: true,
    isSecureContext: true,
  });
  assert.equal(iphoneStandalone.isIOS, true);
  assert.equal(iphoneStandalone.isStandalone, true);

  const iphoneChrome = detectClientPlatform({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
  });
  assert.equal(iphoneChrome.isIOS, true);
  assert.equal(iphoneChrome.isIOSSafari, false);
});

test("parseStandaloneSignInInput handles OTP codes, token hashes, PKCE codes, and session URLs cleanly", () => {
  assert.deepEqual(parseStandaloneSignInInput(" 482910 "), {
    ok: true,
    kind: "otp",
    token: "482910",
  });

  const sessionParsed = parseStandaloneSignInInput(
    "https://app.safeguard.in/#access_token=abc.jwt.123&refresh_token=ref_456&expires_in=3600&token_type=bearer",
  );
  assert.equal(sessionParsed.ok, true);
  if (sessionParsed.ok && sessionParsed.kind === "session") {
    assert.equal(sessionParsed.accessToken, "abc.jwt.123");
    assert.equal(sessionParsed.refreshToken, "ref_456");
  }

  const hashParsed = parseStandaloneSignInInput(
    "https://app.safeguard.in/?token_hash=th_999&type=magiclink",
  );
  assert.deepEqual(hashParsed, {
    ok: true,
    kind: "token_hash",
    tokenHash: "th_999",
    otpType: "magiclink",
  });

  const pkceParsed = parseStandaloneSignInInput("https://app.safeguard.in/?code=pkce_code_123");
  assert.deepEqual(pkceParsed, {
    ok: true,
    kind: "pkce_code",
    code: "pkce_code_123",
  });

  const rawVerify = parseStandaloneSignInInput(
    "https://udgdchfztvddmppilyer.supabase.co/auth/v1/verify?token=raw&type=magiclink",
  );
  assert.equal(rawVerify.ok, false);
  assert.equal(parseStandaloneSignInInput("").ok, false);
});

test("extractAuthCallbackError and buildMagicLinkRedirectUrl preserve invite context and callback errors", () => {
  assert.equal(
    extractAuthCallbackError("https://app.safeguard.in/?error=access_denied&error_description=Email+link+expired"),
    "Email link expired",
  );
  assert.equal(
    extractAuthCallbackError("https://app.safeguard.in/#error_description=Invalid%20token"),
    "Invalid token",
  );
  assert.equal(extractAuthCallbackError("https://app.safeguard.in/?invite=tok123"), null);

  assert.equal(buildMagicLinkRedirectUrl("https://app.safeguard.in/", null), "https://app.safeguard.in/");
  assert.equal(
    buildMagicLinkRedirectUrl("https://app.safeguard.in", "tok 123"),
    "https://app.safeguard.in/?invite=tok%20123",
  );
});
