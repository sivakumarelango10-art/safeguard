import { constantTimeEqualStrings } from "../_shared/ops.ts";

export interface PurgeBatchCandidate {
  id: string;
  owner_id: string;
  session_id: string;
  storage_path: string;
  deletion_attempts: number;
  retention_hold: boolean;
}

export function authorizePurgeRequest(params: {
  cronHeader: string | null;
  authHeader: string | null;
  expectedCronSecret: string | null;
  expectedServiceKey: string | null;
}): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  if (!params.expectedCronSecret && !params.expectedServiceKey) {
    return { ok: false, status: 503, error: "Retention worker credentials are not configured" };
  }

  const cronHeader = params.cronHeader?.trim() ?? "";
  const bearer = params.authHeader?.startsWith("Bearer ")
    ? params.authHeader.slice("Bearer ".length).trim()
    : "";

  if (
    params.expectedCronSecret &&
    ((cronHeader && constantTimeEqualStrings(cronHeader, params.expectedCronSecret)) ||
      (bearer && constantTimeEqualStrings(bearer, params.expectedCronSecret)))
  ) {
    return { ok: true };
  }

  if (params.expectedServiceKey && bearer && constantTimeEqualStrings(bearer, params.expectedServiceKey)) {
    return { ok: true };
  }

  return { ok: false, status: 401, error: "Unauthorized retention purge request" };
}

export function summarizeRunStatus(purgedCount: number, failedCount: number): "completed" | "completed_with_errors" | "failed" {
  if (failedCount === 0) return "completed";
  if (purgedCount > 0) return "completed_with_errors";
  return "failed";
}
