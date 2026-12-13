# Guardian web app

## Requirements
- Node.js 22+ (or a currently supported LTS)
- A Supabase project with the repository migration applied

## Setup
1. Copy `.env.example` to `.env.local`.
2. Set `NEXT_PUBLIC_SUPABASE_URL`.
3. Set `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or the legacy anon key).
4. From this directory run `npm install`, then `npm run dev`.
5. Open http://localhost:3000 and request a magic link.

## Current functionality
- Email magic-link sign-in
- Up to four trusted contacts
- Per-contact WhatsApp opt-in record
- Start/end an emergency session
- Foreground browser GPS capture and watch updates
- Request server-side WhatsApp template dispatch
- Recent session history

## Known limits
This web client is a development dashboard, not the native iPhone safety client. Safari/PWA cannot guarantee location updates after the app is suspended, closed, or the device is locked. It does not record audio/video. Those capabilities belong in the native iOS milestone and must obey visible permission/consent requirements.
