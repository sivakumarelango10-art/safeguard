import { createClient } from "npm:@supabase/supabase-js@2";
import { logStructured, resolveCorrelationId } from "../_shared/ops.ts";
import { authorizePurgeRequest, summarizeRunStatus, type PurgeBatchCandidate } from "./logic.ts";

const MAX_BATCH_SIZE = 25;
const MAX_RETRY_ATTEMPTS = 5;

function getProjectKey(legacyName: string, keyMapName: string, singleName: string): string | null {
  const legacy = Deno.env.get(legacyName);
  if (legacy) return legacy;
  const single = Deno.env.get(singleName);
  if (single) return single;
  try {
    const keyMap = JSON.parse(Deno.env.get(keyMapName) ?? "{}") as Record<string, string>;
    return keyMap.default ?? Object.values(keyMap)[0] ?? null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  const correlationId = resolveCorrelationId(req.headers);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", "x-request-id": correlationId },
    });

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = getProjectKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY");
  const cronSecret = Deno.env.get("CRON_PURGE_SECRET") ?? null;

  const authCheck = authorizePurgeRequest({
    cronHeader: req.headers.get("x-cron-secret"),
    authHeader: req.headers.get("Authorization"),
    expectedCronSecret: cronSecret,
    expectedServiceKey: serviceRoleKey,
  });
  if (!authCheck.ok) {
    logStructured("purge-expired-evidence", "warn", correlationId, "auth_rejected", {
      status: authCheck.status,
    });
    return json({ error: authCheck.error }, authCheck.status);
  }

  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "Supabase configuration incomplete" }, 500);
  }

  let body: { trigger_source?: string } = {};
  try {
    body = (await req.json()) as { trigger_source?: string };
  } catch {
    body = {};
  }

  const triggerSource =
    body.trigger_source === "pg_cron" || body.trigger_source === "test"
      ? body.trigger_source
      : "manual_service";

  const startedAt = new Date().toISOString();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const [{ data: dueFiles, error: dueErr }, { count: skippedHoldCount }] = await Promise.all([
    admin
      .from("evidence_files")
      .select("id,owner_id,session_id,storage_path,deletion_attempts,retention_hold")
      .is("deleted_at", null)
      .eq("retention_hold", false)
      .lt("deletion_attempts", MAX_RETRY_ATTEMPTS)
      .lte("retention_until", startedAt)
      .order("retention_until", { ascending: true })
      .limit(MAX_BATCH_SIZE),
    admin
      .from("evidence_files")
      .select("id", { count: "exact", head: true })
      .is("deleted_at", null)
      .eq("retention_hold", true)
      .lte("retention_until", startedAt),
  ]);

  if (dueErr) {
    logStructured("purge-expired-evidence", "error", correlationId, "query_failed", {
      error: dueErr.message,
    });
    await admin.from("evidence_retention_runs").insert({
      correlation_id: correlationId,
      trigger_source: triggerSource,
      status: "failed",
      error_message: dueErr.message.slice(0, 500),
      started_at: startedAt,
      completed_at: new Date().toISOString(),
    });
    return json({ error: "Failed to query expired evidence" }, 500);
  }

  const candidates = (dueFiles ?? []) as PurgeBatchCandidate[];
  let purgedCount = 0;
  let failedCount = 0;

  for (const file of candidates) {
    const attemptIso = new Date().toISOString();
    const { error: storageErr } = await admin.storage
      .from("emergency-evidence")
      .remove([file.storage_path]);

    if (!storageErr) {
      const { error: updateErr } = await admin
        .from("evidence_files")
        .update({
          deleted_at: attemptIso,
          deletion_status: "purged",
          deletion_attempts: file.deletion_attempts + 1,
          last_deletion_attempt_at: attemptIso,
          last_deletion_error: null,
        })
        .eq("id", file.id);

      if (!updateErr) {
        purgedCount += 1;
        await admin.from("guardian_audit_logs").insert({
          owner_id: file.owner_id,
          actor_user_id: null,
          session_id: file.session_id,
          event_type: "evidence_retention_purged",
          metadata: {
            evidence_id: file.id,
            correlation_id: correlationId,
            trigger_source: triggerSource,
          },
        });
        continue;
      }

      failedCount += 1;
      await admin
        .from("evidence_files")
        .update({
          deletion_status: "failed",
          deletion_attempts: file.deletion_attempts + 1,
          last_deletion_attempt_at: attemptIso,
          last_deletion_error: updateErr.message.slice(0, 500),
        })
        .eq("id", file.id);
    } else {
      failedCount += 1;
      const errMsg = storageErr.message.slice(0, 500);
      await admin
        .from("evidence_files")
        .update({
          deletion_status: "failed",
          deletion_attempts: file.deletion_attempts + 1,
          last_deletion_attempt_at: attemptIso,
          last_deletion_error: errMsg,
        })
        .eq("id", file.id);

      await admin.from("guardian_audit_logs").insert({
        owner_id: file.owner_id,
        actor_user_id: null,
        session_id: file.session_id,
        event_type: "evidence_retention_failed",
        metadata: {
          evidence_id: file.id,
          correlation_id: correlationId,
          attempts: file.deletion_attempts + 1,
        },
      });
    }
  }

  const runStatus = summarizeRunStatus(purgedCount, failedCount);
  const completedAt = new Date().toISOString();

  await admin.from("evidence_retention_runs").insert({
    correlation_id: correlationId,
    trigger_source: triggerSource,
    scanned_count: candidates.length,
    purged_count: purgedCount,
    failed_count: failedCount,
    skipped_hold_count: skippedHoldCount ?? 0,
    status: runStatus,
    started_at: startedAt,
    completed_at: completedAt,
  });

  logStructured("purge-expired-evidence", failedCount > 0 ? "warn" : "info", correlationId, "run_completed", {
    triggerSource,
    scannedCount: candidates.length,
    purgedCount,
    failedCount,
    skippedHoldCount: skippedHoldCount ?? 0,
    status: runStatus,
  });

  return json({
    correlationId,
    triggerSource,
    scannedCount: candidates.length,
    purgedCount,
    failedCount,
    skippedHoldCount: skippedHoldCount ?? 0,
    status: runStatus,
  });
});
