# Guardian web app

## Requirements
- Node.js 22+ (tested on Node 24 LTS)
- A Supabase project with all `supabase/migrations/` applied and Edge Functions deployed

## Setup
1. Copy `.env.example` to `.env.local`.
2. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (never put `SUPABASE_SECRET_KEY` or `service_role` in `.env.local` or `NEXT_PUBLIC_*`).
3. From `apps/guardian-web`:
   - `npm install`
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
   - `npm run dev`
4. Open `http://localhost:3000` and sign in via email magic link.

## Current functionality
- Email magic-link authentication (preserving `?invite=` token redirects)
- Trusted contacts CRUD (up to 4 active slots, E.164 normalization & field-level validation, duplicate detection, edit, deactivate, reactivate, permanent delete, per-contact WhatsApp consent timestamp)
- SOS emergency console:
  - Safe Test Mode (default, simulates notifications without dispatching live WhatsApp alerts) vs Live Emergency Mode
  - Two-step confirmation to prevent accidental taps + in-flight duplicate lock
  - Resilient GPS handling (creates SOS even when GPS is denied/unavailable, tracks permission/network state, buffers GPS points offline, displays fresh/aging/stale location badges)
  - Resolve ("I am safe") and Cancel ("False alarm") transitions with optional notes and live notification delivery status
  - Explicit user-initiated India `112` emergency call shortcut
- Consent-first visible Audio/Video Evidence panel (`MediaRecorder` + explicit legal/permission acknowledgment, SHA-256 integrity hashing, private `emergency-evidence` bucket upload, 7/30/90-day retention controls, 60s signed URLs, permanent deletion)
- Invitation- and consent-based Guardian Access Control:
  - Email invitations with hashed one-time tokens, expiration enforcement, and granular permission scopes
  - Explicit guardian acceptance/decline, immediate revocation by owner or guardian, scoped Guardian View dashboard, and immutable `guardian_audit_logs`

## Known limits
This web client is a development dashboard, not the native iPhone safety client. Browser `geolocation.watchPosition` and `MediaRecorder` stop when the tab is suspended, closed, or the device locks. See [../../docs/ios-roadmap.md](../../docs/ios-roadmap.md) for the native iOS plan.
