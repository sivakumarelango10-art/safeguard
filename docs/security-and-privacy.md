# SAFEGUARD Security Audit & Privacy/Legal Review Status

## 1. Security Control Matrix (Verified Controls)

| Threat / Attack Class | Mitigation Implemented | Verification Status |
|---|---|---|
| **SQL Injection** | Parameterized PostgREST queries, typed RPC parameters (`uuid`, `text`, `boolean`), `SET search_path = ''` in all functions | Verified via code audit & SQL tests |
| **XSS** | React JSX escaping (`app/page.tsx` + components), zero `dangerouslySetInnerHTML`, `poweredByHeader: false` in `next.config.ts` | Verified via code review & ESLint |
| **IDOR / BOLA / Cross-Tenant Leak** | Owner-scoped RLS on all 10 `public` tables; `guardian_grants` scopes enforced in RLS & `get_guardian_shared_data()`; `emergency_sessions` direct `SELECT` requires `can_view_live_location = true` | Verified via adversarial multi-account RLS test |
| **Privilege Escalation** | Direct `INSERT`/`UPDATE`/`DELETE` revoked on `guardian_grants`, `guardian_audit_logs`, `notification_logs`, `evidence_retention_runs`; `sync_evidence_file_fields()` blocks client tampering with `deletion_*` / `retention_until > 90d` | Verified via SQL trigger & grant inspection |
| **Invitation Token Leakage / Hijack** | Raw tokens hashed via SHA-256 (`extensions.digest`); column-level `SELECT` on `token_hash` revoked from `anon`/`authenticated`; acceptance enforces `auth.uid()`, `email_confirmed_at IS NOT NULL`, `lower(email) = lower(invited_email)`, expiry, and single-use `status = 'pending'` | Verified via privilege query & multi-account test |
| **Phone-Number Guardian Enumeration** | `trusted_contacts` is strictly owner-only; phone matching never grants Guardian access | Verified via RLS audit |
| **Webhook Forgery / Replay** | `whatsapp-webhook` fails closed (`503`) without `META_APP_SECRET`, verifies `X-Hub-Signature-256` HMAC-SHA256 in constant time, and ignores duplicate/downgrade status transitions (`shouldTransitionDeliveryStatus`) | Verified via unit tests + live `503` probe |
| **Unauthorized Edge Function Invocation** | `notify-whatsapp` & `delete-account` require valid Supabase JWT (`verify_jwt: true` + `getUser`); `purge-expired-evidence` enforces `x-cron-secret` / service key in constant time | Verified via live `401`/`503` probes & unit tests |
| **CORS Misconfiguration** | Strict origin allowlist (`APP_ORIGIN`), `Vary: Origin`, never wildcard `*` | Verified via `edge-functions.test.mjs` |
| **Unsafe File Uploads / Oversized Storage DoS** | Private `emergency-evidence` bucket capped at 50 MiB (`52428800` bytes), restricted to audio/video MIME types, object path prefix checked in `evidence_files` `INSERT` RLS (`starts_with`) | Verified via `storage.buckets` query & policies |
| **Exposed Secrets / Key Misuse** | Browser/iOS use publishable key only; `.env.local` and `*.xcconfig` gitignored; redacted structured Edge Function logger (`redactForLog`) | Verified via GitGuardian CI check & audit |
| **Supabase Advisors** | `anon` table privileges empty; internal triggers (`handle_new_user`, `rls_auto_enable`) revoked from `PUBLIC`/`anon`/`authenticated`; `auth_rls_initplan` and `multiple_permissive_policies` resolved | Verified via `npx supabase db advisors --remote` |

## 2. Unresolved Legal & Compliance Obligations (Pending Professional Counsel)

> **Not Legal Advice:** Do not claim compliance with Indian or international law until reviewed by qualified counsel.

1. **India Digital Personal Data Protection Act, 2023 (DPDP Act)**:
   - Review whether SAFEGUARD qualifies as a Data Fiduciary processing sensitive personal data (precise GPS location, emergency audio/video recordings of third parties/patients), notice language under Section 5, consent manager / withdrawal workflows, and retention limits.
2. **Audio/Video Recording Consent & Workplace / Patient Privacy**:
   - Recording patients, household members, or caregivers without informed consent may violate privacy rights, medical confidentiality norms, or local laws depending on jurisdiction and context. The UI enforces explicit pre-recording acknowledgment, but legal sign-off on wording and permissible scenarios is required.
3. **Emergency Services Disclaimer**:
   - Ensure India 112 non-replacement disclosures in web (`/terms`, `/privacy`) and iOS (`AuthView`, `SOSDashboardView`) satisfy consumer-protection counsel review.
4. **Auth Password Protection Advisor**:
   - Enable **HaveIBeenPwned Leaked Password Protection** in Supabase Auth Dashboard (`auth_leaked_password_protection`) before enabling password-based auth (currently magic-link OTP only).
