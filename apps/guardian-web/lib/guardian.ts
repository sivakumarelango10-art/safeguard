const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface GuardianScopeSelection {
  viewSessions: boolean;
  viewLiveLocation: boolean;
  viewLocationHistory: boolean;
  viewEvidence: boolean;
}

export function validateGuardianInviteInput(params: {
  email: string;
  label: string;
  scopes: GuardianScopeSelection;
}):
  | { ok: true; email: string; label: string; scopes: GuardianScopeSelection }
  | { ok: false; error: string } {
  const email = params.email.trim().toLowerCase();
  const label = params.label.trim();

  if (!EMAIL_REGEX.test(email)) {
    return { ok: false, error: "Enter a valid guardian email address." };
  }
  if (label.length < 1 || label.length > 100) {
    return { ok: false, error: "Enter a guardian name or label (1-100 characters)." };
  }

  const normalizedScopes: GuardianScopeSelection = {
    viewSessions:
      params.scopes.viewSessions ||
      params.scopes.viewLiveLocation ||
      params.scopes.viewLocationHistory ||
      params.scopes.viewEvidence,
    viewLiveLocation: params.scopes.viewLiveLocation,
    viewLocationHistory: params.scopes.viewLocationHistory,
    viewEvidence: params.scopes.viewEvidence,
  };

  if (!normalizedScopes.viewSessions) {
    return { ok: false, error: "Enable at least emergency session status visibility." };
  }

  return { ok: true, email, label, scopes: normalizedScopes };
}

export function formatScopeBadges(scopes: GuardianScopeSelection): string[] {
  const list: string[] = [];
  if (scopes.viewSessions) list.push("Sessions");
  if (scopes.viewLiveLocation) list.push("Live location");
  if (scopes.viewLocationHistory) list.push("Location history");
  if (scopes.viewEvidence) list.push("Evidence");
  return list;
}

export function buildGuardianInviteLink(origin: string, token: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/?invite=${encodeURIComponent(token)}`;
}
