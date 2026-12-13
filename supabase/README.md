# Supabase setup

## 1. Create a project

Create a Supabase project in the region closest to the primary user. Do not add real personal data until access policies and retention settings are reviewed.

## 2. Apply the migration

Apply `migrations/0001_guardian_foundation.sql` using the Supabase SQL Editor or the Supabase CLI. Review the SQL before applying it to a production project.

The migration creates:
- profiles (automatically created when an Auth user signs up)
- up to four trusted contacts, enforced with unique owner/slot pairs
- emergency sessions and GPS history
- evidence metadata and a private Storage bucket
- notification logs
- owner-scoped RLS policies

The private evidence bucket is not yet wired to a recording client. Guardian sharing is not enabled by this migration; only the account owner can read their records.

## 3. Configure Auth

Enable email OTP/magic links in Supabase Auth. Set the allowed redirect URLs to the local and deployed Guardian app URLs.

## 4. Configure Edge Function secrets

Set these secrets in Supabase Edge Function secrets (never in the web app):
- META_WHATSAPP_ACCESS_TOKEN
- META_WHATSAPP_PHONE_NUMBER_ID
- META_GRAPH_API_VERSION
- META_WHATSAPP_TEMPLATE_NAME
- META_WHATSAPP_TEMPLATE_LANGUAGE (optional, defaults to en)
- APP_ORIGIN (recommended, exact deployed Guardian origin)

The function also uses the Supabase-provided SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY environment values. Confirm the expected legacy key variables are present in your project's function runtime; if not, adapt to the current secret-key environment mapping before deployment.

## 5. WhatsApp template contract

Create and get approval for a utility template with three body placeholders:
1. Contact name (personalized greeting)
2. Emergency start time
3. Map link or location-unavailable text

The contact must explicitly opt in. Only active contacts with whatsapp_opt_in=true are messaged. Use the official Meta WhatsApp Business Platform; never automate a personal WhatsApp account.

## 6. Deploy

From repository root:
- supabase login
- supabase link --project-ref YOUR_PROJECT_REF
- supabase db push
- supabase secrets set --env-file PATH_TO_SECURE_ENV_FILE
- supabase functions deploy notify-whatsapp

Do not commit the secure env file. Run the dashboard locally from apps/guardian-web after setting its public Supabase URL/key.

## Security follow-up required before production

- Add Meta delivery-status webhook verification and update notification_logs when delivered/failed.
- Add a real guardian invitation and grant-acceptance workflow.
- Add rate limiting and duplicate-notification/idempotency protection.
- Implement a safe signed guardian link only after access grants exist.
- Add evidence retention, deletion, export, and audit procedures.
- Configure Storage policies and test object-path isolation.
- Review Supabase RLS and Storage advisors after migration.
