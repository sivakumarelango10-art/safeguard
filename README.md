# SAFEGUARD

Personal safety system for a user visiting patients: an iPhone app, a private Guardian web dashboard, and a Supabase backend.

## Development status

This repository is being initialized. The first implementation milestone is the authenticated Guardian web app, trusted contacts, and emergency-session/location data model.

## Safety and platform constraints

- This is not an emergency-response service and must not replace calling India's emergency number **112**.
- iOS background location depends on permissions, device settings, OS lifecycle, and battery/network conditions. It must be tested on the actual iPhone.
- iOS does not permit an app to silently record camera or microphone in the background. Recording must be user-initiated, permissioned, visible, and compliant with applicable law.
- Do not record patients, household members, or other people without appropriate informed consent and lawful authority.
- WhatsApp automation must use the official WhatsApp Business Platform, approved templates where required, and recipient opt-in. Costs may apply.
- Never expose Supabase secret/service-role keys in browser or mobile code.
- Never treat a queued or accepted message as delivered; preserve provider delivery status.

## Planned & Implemented Components

- `apps/guardian-web` — Next.js Guardian dashboard (auth, trusted contacts CRUD, Safe Test Mode SOS, visible evidence capture, guardian access, data export/deletion).
- `apps/ios` — Native SwiftUI iOS client source & XcodeGen project (requires macOS/Xcode and physical iPhone validation; see `apps/ios/README.md`).
- `supabase/migrations` — PostgreSQL schema, RLS policies, retention holds, guardian access RPCs, and `pg_cron` retention scheduling.
- `supabase/functions` — Edge Functions (`notify-whatsapp`, `whatsapp-webhook`, `purge-expired-evidence`, `delete-account`).
- `docs/` — [iOS roadmap](docs/ios-roadmap.md), [operations & recovery](docs/operations-and-recovery.md), and [security & privacy](docs/security-and-privacy.md).

## Local setup

See apps/guardian-web/README.md and supabase/README.md as those components are added.

## Release rule

No real-world safety use until authorization, notification delivery, offline behavior, recording consent, retention, and locked-screen behavior have been verified end-to-end on physical devices.