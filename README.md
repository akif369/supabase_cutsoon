# CutSoon Backend

Production-oriented Supabase backend for the CutSoon salon booking application.

## Stack

- Supabase Postgres
- Supabase Auth
- Supabase Storage
- Supabase Realtime
- Supabase Edge Functions
- Hono
- Resend

## Project Layout

- `supabase/config.toml`: local Supabase config
- `supabase/migrations/`: schema, RLS, triggers, and RPCs
- `supabase/functions/api/`: main Hono API
- `supabase/functions/send-booking-reminders/`: scheduled reminder worker
- `supabase/functions/_shared/`: shared helpers

## Environment Variables

Set these in Supabase project secrets for deployed functions:

```bash
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
RESEND_API_KEY=
RESEND_FROM_EMAIL=
APP_BASE_URL=
CRON_SECRET=
```

For local development, use:

```bash
supabase secrets set --env-file .env.local
```

## Local Development

1. Install Node.js, Docker Desktop, and project dependencies:

```bash
npm install
```

2. Start the local Supabase stack.

Fastest working path for API + Swagger UI:

```bash
npm run supabase:start:min
```

Full local stack:

```bash
npm run supabase:start
```

3. Apply migrations:

```bash
npm run db:reset
```

4. Start the API function in a separate terminal:

```bash
npm run dev:api
```

Optional reminder worker:

```bash
npm run dev:reminders
```

Swagger UI:

```text
http://127.0.0.1:54321/functions/v1/api/docs
```

OpenAPI JSON:

```text
http://127.0.0.1:54321/functions/v1/api/openapi.json
```

Health check:

```text
http://127.0.0.1:54321/functions/v1/api/health
```

Local Postgres:

```text
postgresql://postgres:postgres@127.0.0.1:55432/postgres
```

## Deploy

```bash
supabase db push
supabase functions deploy api --no-verify-jwt
supabase functions deploy send-booking-reminders --no-verify-jwt
```

Then configure a scheduled invocation for `send-booking-reminders` using `CRON_SECRET`.

Example scheduled request target:

```bash
POST https://<project-ref>.supabase.co/functions/v1/send-booking-reminders
X-Cron-Secret: <CRON_SECRET>
```

## Notes

- Payment methods other than `pay_on_cut` are intentionally marked as coming soon.
- Booking creation uses a Postgres RPC with overlap protection to avoid double-booking staff.
- Realtime is enabled on `bookings` and `notifications`.
- Storage is part of the architecture, but bucket provisioning and object policies should be finalized per deployment domain and media rules.
