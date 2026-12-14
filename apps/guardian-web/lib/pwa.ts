export interface ClientPlatformInfo {
  isIOS: boolean;
  isStandalone: boolean;
  isIOSSafari: boolean;
  isSecureContext: boolean;
}

export function detectClientPlatform(input: {
  userAgent: string;
  maxTouchPoints?: number;
  standaloneNavigator?: boolean;
  matchMediaStandalone?: boolean;
  isSecureContext?: boolean;
}): ClientPlatformInfo {
  const ua = input.userAgent || "";
  const isIOS =
    /iphone|ipad|ipod/i.test(ua) ||
    (/macintosh/i.test(ua) && (input.maxTouchPoints ?? 0) > 1);
  const isStandalone = Boolean(input.standaloneNavigator || input.matchMediaStandalone);
  const isIOSSafari =
    isIOS &&
    /safari/i.test(ua) &&
    !/crios|fxios|edgios|opios|duckduckgo/i.test(ua);

  return {
    isIOS,
    isStandalone,
    isIOSSafari,
    isSecureContext: input.isSecureContext !== false,
  };
}

export function readBrowserPlatformInfo(): ClientPlatformInfo {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      isIOS: false,
      isStandalone: false,
      isIOSSafari: false,
      isSecureContext: true,
    };
  }
  const nav = navigator as Navigator & { standalone?: boolean };
  const matchStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;

  return detectClientPlatform({
    userAgent: nav.userAgent ?? "",
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standaloneNavigator: nav.standalone === true,
    matchMediaStandalone: matchStandalone,
    isSecureContext: window.isSecureContext !== false,
  });
}

export function extractAuthCallbackError(href: string): string | null {
  try {
    const url = new URL(href);
    const searchErr =
      url.searchParams.get("error_description") ?? url.searchParams.get("error");
    if (searchErr?.trim()) return searchErr.trim();

    if (url.hash && url.hash.length > 1) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      const hashErr =
        hashParams.get("error_description") ?? hashParams.get("error");
      if (hashErr?.trim()) return hashErr.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export type StandaloneSignInPayload =
  | { ok: true; kind: "otp"; token: string }
  | { ok: true; kind: "session"; accessToken: string; refreshToken: string }
  | { ok: true; kind: "pkce_code"; code: string }
  | { ok: true; kind: "token_hash"; tokenHash: string; otpType: "magiclink" | "email" | "recovery" | "invite" | "signup" }
  | { ok: false; error: string };

export function parseStandaloneSignInInput(rawInput: string): StandaloneSignInPayload {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "Enter the 6-digit verification code or paste a sign-in callback URL.",
    };
  }

  if (/^\d{6,8}$/.test(trimmed)) {
    return { ok: true, kind: "otp", token: trimmed };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error:
        "Invalid code or link. Enter the 6-8 digit email code or paste the full https:// sign-in callback URL.",
    };
  }

  const hashParams =
    parsedUrl.hash && parsedUrl.hash.length > 1
      ? new URLSearchParams(parsedUrl.hash.slice(1))
      : new URLSearchParams();

  const accessToken =
    hashParams.get("access_token") ?? parsedUrl.searchParams.get("access_token");
  const refreshToken =
    hashParams.get("refresh_token") ?? parsedUrl.searchParams.get("refresh_token");
  if (accessToken && refreshToken) {
    return { ok: true, kind: "session", accessToken, refreshToken };
  }

  const tokenHash =
    parsedUrl.searchParams.get("token_hash") ?? hashParams.get("token_hash");
  if (tokenHash) {
    const rawType = parsedUrl.searchParams.get("type") ?? hashParams.get("type");
    const otpType =
      rawType === "email" ||
      rawType === "recovery" ||
      rawType === "invite" ||
      rawType === "signup"
        ? rawType
        : "magiclink";
    return { ok: true, kind: "token_hash", tokenHash, otpType };
  }

  const code = parsedUrl.searchParams.get("code");
  if (code) {
    return { ok: true, kind: "pkce_code", code };
  }

  if (parsedUrl.pathname.endsWith("/auth/v1/verify")) {
    return {
      ok: false,
      error:
        "That raw email verify link cannot be consumed directly in JavaScript on iOS. Open it in Safari or enter the verification code from your email inside the Home Screen app.",
    };
  }

  return {
    ok: false,
    error:
      "No verification code, session tokens, token_hash, or PKCE code was found in the pasted input.",
  };
}

export function buildMagicLinkRedirectUrl(origin: string, inviteToken: string | null): string {
  const base = origin.replace(/\/+$/, "");
  if (inviteToken) {
    return `${base}/?invite=${encodeURIComponent(inviteToken)}`;
  }
  return `${base}/`;
}
