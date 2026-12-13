export type WebhookStatus = "sent" | "delivered" | "read" | "failed";

export interface ParsedWebhookStatus {
  providerMessageId: string;
  status: WebhookStatus;
  timestampIso: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const STATUS_RANK: Record<string, number> = {
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  return constantTimeEqual(enc.encode(a), enc.encode(b));
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function verifyMetaSignature(
  rawBody: Uint8Array,
  signatureHeader: string | null,
  appSecret: string,
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const providedHex = signatureHeader.slice("sha256=".length).trim().toLowerCase();
  const providedBytes = hexToBytes(providedHex);
  if (!providedBytes || providedBytes.length !== 32) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bodyCopy = new Uint8Array(rawBody);
  const expectedSig = new Uint8Array(await crypto.subtle.sign("HMAC", key, bodyCopy));
  return constantTimeEqual(expectedSig, providedBytes);
}

export function shouldTransitionDeliveryStatus(currentStatus: string, nextStatus: WebhookStatus): boolean {
  if (currentStatus === "simulated" || currentStatus === "skipped") return false;
  if (currentStatus === "delivered" && nextStatus === "sent") return false;
  if (currentStatus === "read" && (nextStatus === "sent" || nextStatus === "delivered")) return false;
  if ((currentStatus === "delivered" || currentStatus === "read") && nextStatus === "failed") return false;
  return (STATUS_RANK[nextStatus] ?? 0) >= (STATUS_RANK[currentStatus] ?? 0);
}

export function extractMetaWebhookStatuses(payload: unknown): ParsedWebhookStatus[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as { entry?: Array<{ changes?: Array<{ value?: { statuses?: unknown[] } }> }> };
  if (!Array.isArray(root.entry)) return [];

  const parsed: ParsedWebhookStatus[] = [];
  for (const entry of root.entry) {
    if (!Array.isArray(entry?.changes)) continue;
    for (const change of entry.changes) {
      const statuses = change?.value?.statuses;
      if (!Array.isArray(statuses)) continue;
      for (const item of statuses) {
        if (!item || typeof item !== "object") continue;
        const s = item as {
          id?: unknown;
          status?: unknown;
          timestamp?: unknown;
          errors?: Array<{ code?: unknown; title?: unknown; message?: unknown }>;
        };
        if (typeof s.id !== "string" || !s.id.trim()) continue;
        if (s.status !== "sent" && s.status !== "delivered" && s.status !== "read" && s.status !== "failed") {
          continue;
        }
        let timestampIso: string | null = null;
        if (typeof s.timestamp === "string" && /^\d+$/.test(s.timestamp)) {
          timestampIso = new Date(Number(s.timestamp) * 1000).toISOString();
        }
        const firstErr = Array.isArray(s.errors) ? s.errors[0] : undefined;
        const errorCode = firstErr?.code !== undefined ? String(firstErr.code) : null;
        const errorMessage =
          typeof firstErr?.message === "string"
            ? firstErr.message.slice(0, 1000)
            : typeof firstErr?.title === "string"
              ? firstErr.title.slice(0, 1000)
              : null;

        parsed.push({
          providerMessageId: s.id.trim(),
          status: s.status,
          timestampIso,
          errorCode,
          errorMessage,
        });
      }
    }
  }
  return parsed;
}
