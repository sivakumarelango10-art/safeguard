# Supabase Edge Functions

This directory contains a set of Supabase Edge Functions used by the application. Each function is self‑contained and can be deployed with `supabase functions deploy <function-name>`.

## Functions

| Function | Purpose | Required env vars | Request / Response |
|----------|---------|-------------------|--------------------|
| `notify-whatsapp` | Sends a WhatsApp message via Twilio when a new evidence item is created. | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `WHATSAPP_FROM_NUMBER` | **POST** `/notify-whatsapp` with JSON `{ "to": "<whatsapp-number>", "body": "<message>" }`. Returns `{ "status": "sent" }` on success. |
| `whatsapp-webhook` | Receives inbound WhatsApp messages from Twilio and forwards them to the internal API. | `TWILIO_AUTH_TOKEN` | **POST** endpoint called by Twilio. Expects Twilio form‑encoded payload. Returns `200 OK` after processing. |
| `purge-expired-evidence` | Deletes evidence records that have passed their expiration date. | `DATABASE_URL` | Triggered via a scheduled cron (e.g., `0 0 * * *`). No external request/response. |
| `delete-account` | Removes a user’s account and all associated data. | `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | **POST** `/delete-account` with JSON `{ "user_id": "<uuid>" }`. Returns `{ "deleted": true }` on success. |

## Deployment

```bash
# Deploy a single function
supabase functions deploy <function-name>

# Deploy all functions in this directory
for fn in $(ls -d */); do supabase functions deploy ${fn%/}; done
```

## Environment Variables

All functions rely on environment variables defined in the Supabase project settings under **Functions > Environment Variables**. Ensure the variables listed in the table above are set before deploying.

## Testing Locally

You can invoke a function locally with the Supabase CLI:

```bash
supabase functions serve <function-name>
# Then call the endpoint, e.g.:
curl -X POST http://localhost:54321/notify-whatsapp -H "Content-Type: application/json" -d '{"to":"+1234567890","body":"Test"}'
```
