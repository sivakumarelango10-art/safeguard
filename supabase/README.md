# Supabase setup

## 1. Create a project

Create a Supabase project in the region closest to the primary user (`ap-northeast-1` for this deployment). Do not add real personal data until access policies and retention settings are reviewed.

## 2. Migrations

Never edit previously applied migrations. Current migrations in `supabase/migrations/`:

1. `0001_guardian_foundation.sql` — core tables (`profiles`, `trusted_contacts`, `emergency_sessions`, `location_points`, `evidence_files`, `notification_logs`), `handle_new_user()` trigger, private `emergency-evidence` bucket, and initial owner RLS policies.
2. `20261213074533_backfill_existing_profiles.sql` — idempotent backfill creating `public.profiles` rows for Auth users registered prior to `0001`.
3. `20261213084718_guardian_hardening_and_access.sql` —
   - Revokes direct `EXECUTE` on internal trigger functions (`handle_new_user`, `rls_auto_enable`).
   - Adds contact timestamp/consent tracking (`updated_at`, `whatsapp_opt_in_at`), SOS `is_test_mode`, `location_status`, `last_location_at`, `resolution_note`, and `emergency_session_events` lifecycle transition table.
   - Extends `notification_logs` with `simulated` / `read` / `skipped` statuses, `idempotency_key`, `attempt_count`, `provider_status`, `provider_error_code`, and `delivered_at` / `read_at`.
   - Hardens `evidence_files` with `owner_id`, `consent_confirmed_at`, `retention_days` (`7|30|90`), `retention_until`, and owner `INSERT`/`UPDATE`/`DELETE` RLS policies with prefix enforcement.
   - Adds consent-based Guardian Access tables (`guardian_invitations`, `guardian_grants`, `guardian_audit_logs`), column-level restriction hiding `token_hash`, scoped RLS, and `SECURITY DEFINER` RPCs (`create_guardian_invitation`, `get_pending_guardian_invitations`, `accept_guardian_invitation`, `decline_guardian_invitation`, `revoke_guardian_invitation`, `update_guardian_grant_scopes`, `revoke_guardian_grant`, `get_guardian_shared_data`, `record_guardian_evidence_view`, `expire_overdue_guardian_invitations`).
4. `20261213085952_polish_rls_policies.sql` — consolidates owner/guardian `SELECT` policies and wraps `auth.jwt()` in `(select auth.jwt())` for RLS query performance.
5. `20261213093457_production_hardening_retention_and_export.sql` — enforces 50 MiB upload limit and audio/video MIME allowlist on `emergency-evidence`, adds retention holds and retry metadata on `evidence_files`, creates `evidence_retention_runs` + `get_retention_health()`, rate-limits `create_guardian_invitation` (10/hour), adds `export_my_safeguard_data()`, and schedules hourly `pg_cron` + `pg_net` calls via `private.invoke_evidence_retention_purge()`.
6. `20261213095532_move_pg_net_to_extensions.sql` — registers `pg_net` in the `extensions` schema cleanly (pausing and restoring the retention cron job without `CASCADE`).

> **CLI v3.6.0 note:** Always include `--remote` when targeting the hosted Supabase project (`npx supabase migration list --remote`, `npx supabase db push --dry-run --remote`, `npx supabase db push --remote`).

## 3. Configure Auth

Enable email OTP/magic links in Supabase Auth. Set the **Site URL** and **Redirect URLs** to your local (`http://localhost:3000/**`) and deployed Guardian app origins so magic links (including `/?invite=...` links) return to the app. Enable **Leaked Password Protection** in Auth security settings if password authentication is ever enabled.

## 4. Configure Edge Function secrets

Set these secrets in Supabase Edge Function secrets (never in the web app or `NEXT_PUBLIC_*` variables):

- `META_WHATSAPP_ACCESS_TOKEN`
- `META_WHATSAPP_PHONE_NUMBER_ID`
- `META_GRAPH_API_VERSION`
- `META_WHATSAPP_TEMPLATE_NAME`
- `META_WHATSAPP_TEMPLATE_LANGUAGE` (optional, defaults to `en`)
- `APP_ORIGIN` (comma-separated allowed origins, e.g. `http://localhost:3000,https://your-guardian-domain`)
- `META_WEBHOOK_VERIFY_TOKEN` (for `whatsapp-webhook` `GET` subscription challenge)
- `META_APP_SECRET` (for `whatsapp-webhook` `POST` `X-Hub-Signature-256` HMAC-SHA256 verification)
- `CRON_PURGE_SECRET` (shared secret matching Vault secret `safeguard_cron_purge_secret` for `purge-expired-evidence`)

Without Meta credentials configured, `notify-whatsapp` keeps live WhatsApp dispatch disabled (`503`) while **Safe Test Mode** (`is_test_mode = true` or `dryRun = true`) simulates alerts cleanly without calling Meta.

## 5. WhatsApp template & webhook contract

Create and get approval for a utility template with three body placeholders:
1. Contact name (personalized greeting)
2. Emergency start time
3. Map link or location-unavailable text

Configure Meta's WhatsApp Business webhook callback URL to point to:
`https://<PROJECT_REF>.supabase.co/functions/v1/whatsapp-webhook`
and subscribe to `messages` status updates (`sent`, `delivered`, `read`, `failed`).

## 6. Deploy functions

From repository root (using `--use-api` if Docker is not running locally):
- `npx supabase db push --remote`
- `npx supabase secrets set --env-file PATH_TO_SECURE_ENV_FILE`
- `npx supabase functions deploy notify-whatsapp --use-api --remote=udgdchfztvddmppilyer`
- `npx supabase functions deploy whatsapp-webhook --no-verify-jwt --use-api --remote=udgdchfztvddmppilyer`
- `npx supabase functions deploy purge-expired-evidence --no-verify-jwt --use-api --remote=udgdchfztvddmppilyer`
- `npx supabase functions deploy delete-account --use-api --remote=udgdchfztvddmppilyer`

`whatsapp-webhook` and `purge-expired-evidence` set `verify_jwt = false` in `supabase/config.toml` because Meta webhook calls verify `X-Hub-Signature-256` HMAC-SHA256 and scheduled retention calls verify `x-cron-secret` / service-role Bearer credentials in constant time.

## 7. Security follow-up required before production

- Configure and verify Meta Business credentials, approved template, and live `whatsapp-webhook` signature verification against a controlled test number.
- Schedule or automate cleanup of expired `evidence_files` rows and storage objects past `retention_until`.
- Complete native iOS development and end-to-end physical-device testing (see [docs/ios-roadmap.md](../docs/ios-roadmap.md)).
