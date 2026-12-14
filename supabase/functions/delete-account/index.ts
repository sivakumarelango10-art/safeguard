import { createClient } from "npm:@supabase/supabase-js@2";
import { buildCorsHeaders, logStructured, resolveCorrelationId } from "../_shared/ops.ts";
import { validateDeleteConfirmation } from "./logic.ts";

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
  const corsHeaders = buildCorsHeaders(req.headers.get("Origin"), Deno.env.get("APP_ORIGIN"));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "x-request-id": correlationId, "Content-Type": "application/json" },
    });

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = getProjectKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_PUBLISHABLE_KEY");
  const serviceRoleKey = getProjectKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY");
  const accessToken = authorization.slice("Bearer ".length).trim();

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: "Supabase server configuration is incomplete" }, 500);
  }
  if (!accessToken) return json({ error: "Unauthorized" }, 401);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(accessToken);
  if (authError || !authData.user) return json({ error: "Invalid or expired user session" }, 401);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const valid = validateDeleteConfirmation(rawBody);
  if (!valid.ok) return json({ error: valid.error }, 400);

  const userId = authData.user.id;
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Safety rule: refuse account deletion while an SOS session is active
  const { count: activeSessionCount, error: activeCheckErr } = await admin
    .from("emergency_sessions")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", userId)
    .eq("status", "active");

  if (activeCheckErr) return json({ error: "Could not verify active emergency sessions" }, 500);
  if ((activeSessionCount ?? 0) > 0) {
    return json(
      { error: "Resolve or cancel your active emergency session before deleting your account." },
      409,
    );
  }

  // Collect all storage objects owned by this user from evidence_files + bucket folder listing
  const storagePaths = new Set<string>();
  const { data: dbEvidence } = await admin
    .from("evidence_files")
    .select("storage_path")
    .eq("owner_id", userId);

  for (const row of dbEvidence ?? []) {
    if (typeof row.storage_path === "string" && row.storage_path.startsWith(`${userId}/`)) {
      storagePaths.add(row.storage_path);
    }
  }

  for (let dirPage = 0; dirPage < 20; dirPage++) {
    const { data: sessionDirs } = await admin.storage
      .from("emergency-evidence")
      .list(userId, { limit: 100, offset: dirPage * 100 });
    if (!sessionDirs?.length) break;

    for (const entry of sessionDirs) {
      if (!entry.name) continue;
      const prefix = `${userId}/${entry.name}`;
      for (let filePage = 0; filePage < 20; filePage++) {
        const { data: nested } = await admin.storage
          .from("emergency-evidence")
          .list(prefix, { limit: 100, offset: filePage * 100 });
        if (!nested?.length) break;
        for (const file of nested) {
          if (file.name) storagePaths.add(`${prefix}/${file.name}`);
        }
        if (nested.length < 100) break;
      }
    }
    if (sessionDirs.length < 100) break;
  }

  const pathsArray = Array.from(storagePaths);
  if (pathsArray.length > 0) {
    const { error: removeErr } = await admin.storage.from("emergency-evidence").remove(pathsArray);
    if (removeErr) {
      logStructured("delete-account", "error", correlationId, "storage_cleanup_failed", {
        error: removeErr.message,
      });
      return json({ error: "Failed to clean up private storage files before deleting account" }, 500);
    }
  }

  const { error: deleteErr } = await admin.auth.admin.deleteUser(userId);
  if (deleteErr) {
    logStructured("delete-account", "error", correlationId, "auth_delete_failed", {
      error: deleteErr.message,
    });
    return json({ error: deleteErr.message }, 500);
  }

  logStructured("delete-account", "info", correlationId, "account_deleted", {
    deletedStorageCount: pathsArray.length,
  });

  return json({ deleted: true, deletedStorageCount: pathsArray.length, correlationId });
});
