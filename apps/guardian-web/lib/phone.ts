export const E164_PHONE_REGEX = /^\+[1-9][0-9]{7,14}$/;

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

export const RELATIONSHIP_OTHER_VALUE = "__other__";

export function resolveRelationshipSelection(existing?: string | null): {
  preset: string;
  custom: string;
} {
  const trimmed = (existing ?? "").trim();
  if (!trimmed) {
    return { preset: "", custom: "" };
  }
  const matchedPreset = CONTACT_RELATIONSHIP_PRESETS.find(
    (option) => option.toLowerCase() === trimmed.toLowerCase(),
  );
  if (matchedPreset) {
    return { preset: matchedPreset, custom: "" };
  }
  return { preset: RELATIONSHIP_OTHER_VALUE, custom: trimmed };
}

export function resolveSubmittedRelationship(preset: string, custom: string): string {
  if (preset === RELATIONSHIP_OTHER_VALUE) {
    return custom.trim();
  }
  return preset.trim();
}

export interface ContactFormInput {
  contactName: string;
  phone: string;
  relationship: string;
}

export interface ContactFieldErrors {
  contactName?: string;
  phone?: string;
  relationship?: string;
}

/**
 * Normalizes a phone number by trimming and stripping spaces, dashes,
 * parentheses, and dots while preserving a leading `+`.
 */
export function normalizePhoneInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const stripped = trimmed.replace(/[\s\-().]/g, "");
  return stripped;
}

export function validateE164Phone(raw: string): { ok: true; normalized: string } | { ok: false; error: string } {
  const normalized = normalizePhoneInput(raw);
  if (!normalized) {
    return { ok: false, error: "Phone number is required." };
  }
  if (!normalized.startsWith("+")) {
    return {
      ok: false,
      error: "Include country code starting with + (for example, +919876543210 or +14155550123).",
    };
  }
  const rest = normalized.slice(1);
  if (!/^[0-9]+$/.test(rest)) {
    return {
      ok: false,
      error: "Use only + and digits (spaces, dashes, and parentheses are removed automatically).",
    };
  }
  if (rest.startsWith("0")) {
    return { ok: false, error: "Country code after + cannot start with 0." };
  }
  if (rest.length < 8 || rest.length > 15) {
    return {
      ok: false,
      error: "Enter 8 to 15 digits after + in E.164 format (for example, +919876543210).",
    };
  }
  if (!E164_PHONE_REGEX.test(normalized)) {
    return { ok: false, error: "Enter a valid E.164 phone number." };
  }
  return { ok: true, normalized };
}

export function validateContactInput(input: ContactFormInput):
  | {
      ok: true;
      normalized: { contactName: string; phone: string; relationship: string | null };
    }
  | { ok: false; errors: ContactFieldErrors } {
  const errors: ContactFieldErrors = {};
  const contactName = input.contactName.trim();
  const relationship = input.relationship.trim();

  if (contactName.length === 0) {
    errors.contactName = "Contact name is required.";
  } else if (contactName.length > 100) {
    errors.contactName = "Contact name must be 100 characters or fewer.";
  }

  const phoneResult = validateE164Phone(input.phone);
  if (!phoneResult.ok) {
    errors.phone = phoneResult.error;
  }

  if (relationship.length > 60) {
    errors.relationship = "Relationship must be 60 characters or fewer.";
  }

  if (errors.contactName || errors.phone || errors.relationship || !phoneResult.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    normalized: {
      contactName,
      phone: phoneResult.normalized,
      relationship: relationship || null,
    },
  };
}
