# SAFEGUARD Operations, Region Evaluation, Recovery & Cost Report

## 1. Supabase Hosting Region Evaluation: Tokyo (`ap-northeast-1`) vs Mumbai (`ap-south-1`)

Current hosted project `udgdchfztvddmppilyer` is deployed in **`ap-northeast-1` (Tokyo)**. Because primary users are located in India:

- **Latency impact**: Round-trip HTTPS/PostgREST/Auth latency from India to Tokyo is typically ~110–170 ms vs ~20–50 ms to Mumbai (`ap-south-1`). During active SOS initialization and multi-step Guardian RPC calls, Mumbai reduces perceived latency and improves reliability over weak cellular connections.
- **Data residency & legal context**: Under India's Digital Personal Data Protection Act, 2023 (DPDP Act), cross-border transfers are permitted unless specifically restricted by future central government notifications, though storing sensitive health-adjacent visit locations and audio/video evidence in-country (`ap-south-1`) simplifies compliance posture and user trust.
- **Safe Migration Plan (Do NOT mutate region in place; do NOT provision paid infrastructure without approval)**:
  1. Keep current Tokyo project untouched during development testing.
  2. When ready for production cutover, create a fresh Supabase project in `ap-south-1` (Mumbai) with `npx supabase db push --remote` to replay all migrations cleanly.
  3. Configure Auth URLs, Edge Function secrets, and Vault entries (`safeguard_project_url`, `safeguard_cron_purge_secret`) on the Mumbai project.
  4. Enable **Maintenance Mode** on the web/iOS clients, export `auth.users` + `public.*` data (`pg_dump`) and `emergency-evidence` objects, verify row counts & SHA-256 checksums on Mumbai, test all 10 RLS adversarial scenarios, and swap client `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` / iOS `xcconfig`.
  5. Rollback plan: retain Tokyo read-only for 14 days so DNS/env revert restores the prior environment immediately if cutover verification fails.
  6. Cost: One active free-tier project stays within $0/month; running two active paid Pro projects simultaneously would incur $25/month per Pro project.

## 2. Backup Verification & Restore Procedure

- **Supabase Free Tier Reality**: Automated daily PITR/backups are restricted on the Supabase Free tier (daily backups require Pro, PITR is an add-on).
- **Zero-budget logical backup verification**:
  - Export schema + data snapshot before major migrations using `npx supabase db dump --remote --file backup-schema.sql` and `npx supabase db dump --remote --data-only --file backup-data.sql` (store encrypted offline, NEVER commit to Git).
  - Test restore against a local Docker Supabase/Postgres instance (`npx supabase db reset` + `psql -f backup-data.sql`) and verify row counts across `profiles`, `trusted_contacts`, `emergency_sessions`, `evidence_files`, `guardian_grants`, and `guardian_audit_logs`.
- **Mandatory pre-release gate**: Complete at least one documented dump-and-restore drill against an isolated test database before any real-world safety reliance.

## 3. Deployment Rollback Procedures

- **Web (`apps/guardian-web`)**: Revert the commit on `main` (or re-deploy the prior verified build artifact) and verify `GET /api/health` returns `200 OK`.
- **Edge Functions (`notify-whatsapp`, `whatsapp-webhook`, `purge-expired-evidence`, `delete-account`)**: Re-checkout the prior Git commit and re-run `npx supabase functions deploy <slug> --use-api --remote=udgdchfztvddmppilyer`.
- **Database Migrations**: Never delete or edit applied migrations on remote. Author a forward compensating migration (`npx supabase migration new ...`), preview with `--dry-run --remote`, and apply cleanly.
- **Emergency Kill Switch for Live WhatsApp**: Clear or rotate `META_WHATSAPP_ACCESS_TOKEN` via `npx supabase secrets unset META_WHATSAPP_ACCESS_TOKEN --remote=udgdchfztvddmppilyer` to immediately disable live Meta dispatches while keeping SOS logging & Safe Test Mode functional.

## 4. Cost & Third-Party Operational Dependencies

| Provider / Service | Free-Tier / Current Scope | Potential Production Cost Drivers | Approval Required Before Enabling |
|---|---|---|---|
| **Supabase** (`udgdchfztvddmppilyer`) | Free tier (500 MB DB, 1 GB Storage, 500K Edge Function invocations/mo, `pg_cron` + `pg_net` included) | Exceeding 500 MB DB / 1 GB Storage (video evidence grows fast); upgrading to Pro ($25/mo) for daily backups, 7-day log retention, higher quotas | Yes — user approval before upgrading plan |
| **Meta WhatsApp Business Platform** | Not yet configured (`503` disabled) | Meta per-conversation/utility template charges (India utility rates apply per recipient per 24h conversation) | Yes — user must configure Meta WABA, billing, and approved template |
| **Apple Developer Program** | Not purchased here | $99/year membership required to deploy to TestFlight / App Store and use Associated Domains / APNs production push | Yes — user must enroll/renew |
| **Web Hosting (Vercel / Cloudflare / VPS)** | Local only right now | Hosting bandwidth / custom domain DNS if beyond hobby/free limits | Yes — user selects host & domain |
| **Error Monitoring** | Structured redacted console logs + `/api/health` + `evidence_retention_runs` | Paid Sentry/Datadog tiers if enabled later | Yes — zero paid monitoring added |
