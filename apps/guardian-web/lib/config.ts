export const APP_NAME =
  process.env.NEXT_PUBLIC_APP_NAME?.trim() || "SAFEGUARD";

export const EMERGENCY_CALL_NUMBER =
  process.env.NEXT_PUBLIC_EMERGENCY_NUMBER?.trim() || "112";

export const EMERGENCY_CALL_LABEL =
  process.env.NEXT_PUBLIC_EMERGENCY_LABEL?.trim() ||
  `Call India's emergency number ${EMERGENCY_CALL_NUMBER}`;

export const EMERGENCY_CALL_HREF = `tel:${EMERGENCY_CALL_NUMBER}`;

export const MAP_URL_TEMPLATE =
  process.env.NEXT_PUBLIC_MAP_URL_TEMPLATE?.trim() ||
  "https://maps.google.com/?q={lat},{lng}";

export function buildMapCoordinatesUrl(latitude: number, longitude: number): string {
  return MAP_URL_TEMPLATE
    .replace("{lat}", String(latitude))
    .replace("{lng}", String(longitude));
}

export const CONTACT_SLOTS = [1, 2, 3, 4] as const;
export const MAX_ACTIVE_CONTACTS = CONTACT_SLOTS.length;

export const CONTACT_RELATIONSHIP_PRESETS = [
  "Brother",
  "Sister",
  "Mother",
  "Father",
  "Spouse / Partner",
  "Friend",
  "Colleague",
  "Neighbour",
] as const;

export const RELATIONSHIP_OTHER_OPTION = "__other__";

export const MAX_BUFFERED_LOCATION_POINTS = 50;
export const LOCATION_POLL_TICK_MS = 5000;
export const LOCATION_FRESH_MAX_SECONDS = 30;
export const LOCATION_AGING_MAX_SECONDS = 120;

export const EVIDENCE_RETENTION_DAYS = [7, 30, 90] as const;
export const MAX_EVIDENCE_BYTES = 50 * 1024 * 1024;
export const SIGNED_EVIDENCE_TTL_SECONDS = 60;

export const GUARDIAN_INVITE_EXPIRY_OPTIONS = [
  { hours: 24, label: "24 hours" },
  { hours: 168, label: "7 days" },
  { hours: 720, label: "30 days" },
] as const;

export const ACCOUNT_DELETE_PHRASE = "DELETE MY SAFEGUARD ACCOUNT";

export const EMAIL_ADDRESS_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
