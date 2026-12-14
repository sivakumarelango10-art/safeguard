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
  - Production-style SOS control available independently of WhatsApp dispatch readiness (Edge Function readiness verified dynamically via authenticated `GET notify-whatsapp`, never claiming Meta approval solely from environment variables)
  - Two-step confirmation to prevent accidental taps + in-flight duplicate lock
  - Resilient foreground GPS handling (pre-SOS permission test helper, creates SOS even when GPS is denied/unavailable, tracks permission/network state, buffers GPS points offline, displays fresh/aging/stale location badges)
  - Resolve ("I am safe") and Cancel ("False alarm") transitions with optional notes and live notification delivery status
  - Explicit user-initiated India `112` emergency call shortcut
- iPhone PWA installation (`Add to Home Screen`):
  - Web App Manifest (`/manifest.webmanifest` via `app/manifest.ts`) with `display: "standalone"`, `start_url: "/"`, dark `#101114` theme/background, and PNG icons (`192x192`, `512x512`, `512x512` maskable, and `180x180` Apple touch icon)
  - Apple standalone metadata (`apple-mobile-web-app-capable`, `black-translucent` status bar, `viewport-fit: cover`, safe-area padding)
  - Standalone auth support: on iOS, Home Screen PWAs keep isolated storage from Safari; configure Supabase Auth's Magic Link template to include `{{ .Token }}` alongside `{{ .ConfirmationURL }}` so users can sign in directly inside the Home Screen app via 6-digit email verification code (or paste a callback URL) without bouncing into Safari.
- Consent-first visible Audio/Video Evidence panel (`MediaRecorder` + explicit legal/permission acknowledgment, SHA-256 integrity hashing, private `emergency-evidence` bucket upload, 7/30/90-day retention controls, 60s signed URLs, permanent deletion)
- Invitation- and consent-based Guardian Access Control:
  - Email invitations with hashed one-time tokens, expiration enforcement, and granular permission scopes
  - Explicit guardian acceptance/decline, immediate revocation by owner or guardian, scoped Guardian View dashboard, and immutable `guardian_audit_logs`

## Known limits
Browser and Home Screen PWA `geolocation.watchPosition` and `MediaRecorder` run strictly in the foreground and stop when the tab/window is suspended, closed, switched away from, or when the iPhone screen locks. Continuous or best-effort background location requires the native iOS app. See [../../docs/ios-roadmap.md](../../docs/ios-roadmap.md) for the native iOS implementation.
