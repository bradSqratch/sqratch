# Environment Variables

Use separate Vercel values for Development, Preview, and Production. Never place server credentials in `NEXT_PUBLIC_*`. `.env.example` in the repository root is the copy-and-fill template; this document explains what each variable does, where it's read, and how it's classified.

This inventory was produced by searching the repository for every `process.env.*` reference (`rg -o 'process\.env\.[A-Z_0-9]+' src prisma prisma.config.ts next.config.ts`), not by re-transcribing an earlier version of this document.

## Database

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `DATABASE_URL` | Required locally, production-supplied | `src/lib/prisma.ts`, `prisma.config.ts` | Pooled PostgreSQL connection string used by the application at runtime. |
| `DIRECT_URL` | Required locally, production-supplied | `prisma.config.ts` | Direct (non-pooled) connection used by Prisma CLI workflows (`migrate`, `db push`). Falls back to `DATABASE_URL` if unset. |
| `PG_POOL_MAX` | Optional locally | `src/lib/prisma.ts` | Pool size. Defaults to `1` on Vercel, `5` otherwise. |
| `PG_IDLE_TIMEOUT_MS` | Optional locally | `src/lib/prisma.ts` | Defaults to `30000`. |
| `PG_CONNECT_TIMEOUT_MS` | Optional locally | `src/lib/prisma.ts` | Defaults to `10000`. |
| `PG_SSL_REJECT_UNAUTHORIZED` | Optional locally | `src/lib/prisma.ts` | Set to `false` to accept a self-signed cert (e.g. a disposable local Postgres with SSL enabled). Defaults to `true` (reject unauthorized). |

## Authentication

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `NEXTAUTH_SECRET` | Required locally, production-supplied | `src/app/api/auth/[...nextauth]/options.ts`, `src/lib/auth/auth-security.ts` | Signs NextAuth JWT sessions. Rotating it invalidates active sessions; it does not affect Shopify credential decryption. |
| `NEXTAUTH_URL` | Required locally, production-supplied | `src/lib/shopify.ts` (URL fallback chain) | Canonical app origin for NextAuth callbacks. |
| `EMAIL_VERIFICATION_CODE_PEPPER` | Required locally, production-supplied | `src/lib/auth/email-verification-crypto.ts` | Server-only HMAC pepper for six-digit email verification codes and for password-reset token hashes (separate HMAC prefix). Use a randomly generated 32-byte-or-longer value; production must not issue verification codes without it. |
| `COMMERCE_CLICK_TOKEN_PEPPER` | Required for commerce click attribution, production-supplied | `src/lib/commerce/click-token.ts` | Server-only HMAC pepper for the Phase 6 commerce click-attribution token (`CommerceClickAttribution.tokenHash`) and the peppered IP hash (`ipHash`). Use a randomly generated 32-byte-or-longer value, independent from `EMAIL_VERIFICATION_CODE_PEPPER`. The token module fails closed (throws) when this is unset; the click-redirect route catches that and still redirects the visitor, but mints no attribution row — see `docs/commerce/phase-6-commerce-click-attribution-summary.md`. |
| `DOMAIN` | Required locally, production-supplied | `src/helpers/mailer.ts`, QR export/batch routes | Canonical application origin used to build links in emails and exported QR content. |
| `NEXT_PUBLIC_APP_URL` | Optional locally | `src/lib/shopify.ts`, QR export/batch routes | Fallback origin, used if `SHOPIFY_APP_URL`/`DOMAIN`/`NEXTAUTH_URL` aren't authoritative for a given call site. |

## Encryption

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `APP_ENCRYPTION_KEY` | Required for Shopify features, production-supplied | `src/lib/crypto.ts` | Stable, server-only secret used to encrypt Shopify access and refresh tokens at rest (AES-256-GCM). Must be generated and managed independently from `NEXTAUTH_SECRET`. Rotating it makes existing encrypted credentials unreadable and requires a credential migration or store reconnection. |

## Shopify

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `SHOPIFY_APP_DISTRIBUTION` | Required for Shopify features | `src/app/shopify/route.ts`, `src/app/api/shopify/embedded/session/route.ts`, brand Shopify page | `public` for the reviewed app (`shopify.app.toml`) or `custom` for the test app (`shopify.app.custom.toml`). Controls App Bridge token exchange vs. legacy OAuth. |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` | Required for Shopify features, production-supplied | `src/lib/shopify.ts`, `src/lib/shopify-webhooks.ts`, `src/lib/shopify-session-token.ts`, `src/lib/shopify-token-manager.ts`, OAuth/embedded routes | Client ID/secret for the selected Shopify app. `SHOPIFY_API_SECRET` also verifies inbound webhook and session-token HMACs. Do not mix client IDs between public and custom apps. |
| `SHOPIFY_APP_URL` | Required for Shopify features, production-supplied | `src/lib/shopify.ts` | Canonical HTTPS origin, e.g. `https://www.sqratch.com` in production. |
| `SHOPIFY_REDIRECT_URI` | **Stale — unused** | — | Not referenced anywhere in the codebase (confirmed by repository-wide search). The OAuth redirect URL is derived from `SHOPIFY_APP_URL` plus a hardcoded path. Removed from `.env.example`. |

**Scopes are not configured through a generic `SHOPIFY_SCOPES`-named environment variable.** There is no such variable read anywhere in the codebase — confirmed by repository-wide search — so it has been removed from `.env.example`. Scopes are instead hardcoded/configured independently in FOUR places; the runtime minimum intentionally omits `read_orders` because order access is an additive capability:

- `src/lib/shopify.ts` — the `SHOPIFY_SCOPES` constant (`"read_products,read_orders,read_themes,read_discounts,write_discounts"`), what the OAuth/embedded-install flow actually requests at runtime.
- `shopify.app.toml` — the `[access_scopes]` block for the public (reviewed) app, same five requested scopes.
- `shopify.app.custom.toml` — the `[access_scopes]` block for the custom test app, same five requested scopes.
- `src/lib/shopify-token-manager.ts` — `REQUIRED_SCOPES` (`read_products,read_themes,read_discounts,write_discounts`), the minimum scope set `hasSufficientScopes()` gates core catalog, theme verification, and discount functionality on. `read_orders` is checked separately via `hasOrderAttributionScope()` and gates order conversion readiness.

The first three must be kept aligned by hand whenever they change — deploy TOML config explicitly with `shopify app deploy --config shopify.app.toml` or `shopify app deploy --config shopify.app.custom.toml`. If they drift out of alignment, the app can request or be granted a different scope set than `src/lib/shopify.ts` expects. `REQUIRED_SCOPES` should only ever be a subset of the other three, never a superset — widening it without widening the TOML/runtime request first would make `hasSufficientScopes()` unsatisfiable.

An already-installed merchant's granted scopes can also change WITHOUT a full re-OAuth, via Shopify's managed-installation scope approval flow; SQRATCH synchronizes canonical `CommerceConnection.grantedScopes` (and a temporary legacy Brand mirror) through the `app/scopes_update` webhook (`src/app/api/shopify/webhooks/app/scopes_update/route.ts`) — see the Webhooks subsection below.

### Theme app extension / storefront conversion tracking

`extensions/sqratch-attribution/` is a Shopify theme app extension (an app-embed block, handle `sqratch-attribution-embed`, filename-derived — there is no `handle` key in its `shopify.extension.toml`). It ships with the app but is **inactive on a merchant's storefront until the merchant manually enables it in the Theme Editor and presses Save**. The Shopify-specific readiness module uses `read_themes` to inspect only the current main theme's `config/settings_data.json`; it returns a neutral state and never persists or logs theme contents. The Brand Shopify status page keeps the deep-link call to action and refreshes live state after the merchant returns from Theme Editor.

The extension writes exactly one Shopify cart attribute, `_sqratch_ref` (single leading underscore — hidden from normal checkout presentation, readable via the Ajax Cart API and order webhooks), containing only the opaque click token. It never writes a creator/campaign/experience/lesson/user/brand/connection id.

## Supabase / storage

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `SUPABASE_STORAGE_URL` | Required for uploads | `src/lib/storage-upload.ts`, `next.config.ts` | Supabase project URL for storage. `NEXT_PUBLIC_SUPABASE_URL` is an accepted fallback. |
| `SUPABASE_STORAGE_SERVICE_ROLE_KEY` | Required for uploads, production-supplied | `src/lib/storage-upload.ts` | Server-only service-role key for storage writes. `SUPABASE_SERVICE_ROLE_KEY` is an accepted fallback. Never expose to the client. |
| `SUPABASE_EXPERIENCE_COVER_BUCKET`, `SUPABASE_LESSON_VIDEO_BUCKET`, `SUPABASE_CAMPAIGN_VIDEO_BUCKET`, `SUPABASE_USER_AVATAR_BUCKET`, `SUPABASE_BRAND_ASSET_BUCKET` | Optional locally (each has a code default) | `src/lib/storage-upload.ts` and per-purpose upload routes | Bucket names; override only if your Supabase project uses different bucket names than the defaults shown in `.env.example`. |
| `MAX_UPLOAD_MB` | Optional locally | `src/lib/storage-upload.ts` | General upload size cap in MB. Defaults to `5`. |
| `MAX_VIDEO_UPLOAD_MB` | Optional locally | `src/lib/storage-upload.ts` | Video upload size cap in MB. Defaults to `250`. |
| `LESSON_VIDEO_SIGNED_URL_TTL_SECONDS` | Optional locally (feature tuning) | `src/lib/lesson-video-playback.ts` | How long a signed lesson-video playback URL stays valid. Falls back to a code default and is bounded to a maximum if set too high. |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Optional (only used by QR-batch image generation/deletion routes) | `src/app/api/qr/*`, `src/app/api/brand/qr-batches/*`, `src/app/api/brand/qr-codes/*` | Legacy asset-hosting credentials for QR code images. |

## Email

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `MAILTRAP_HOST`, `MAILTRAP_PORT`, `MAILTRAP_USER`, `MAILTRAP_PASSWORD` | Required for email, production-supplied | `src/helpers/mailer.ts` | Current SMTP delivery configuration (Mailtrap-compatible). |
| `ADMIN_EMAIL` | Required for email, production-supplied | `src/helpers/mailer.ts` | From-address for transactional/admin emails. |

## Internal cron / workers

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `CRON_SECRET` | Required for scheduled jobs, production-supplied | `src/app/api/internal/email-worker/route.ts`, `src/app/api/internal/reconcile-redemptions/route.ts`, `src/app/api/internal/commerce7-reconciliation-worker/route.ts` | Required in the `x-cron-secret` header for internal workers. The Commerce7 worker is code-only and requires separate migration/deployment/scheduling; see `docs/commerce/production-stabilization-2026-10.md`. |

Supabase Cron is manually managed outside this repository. It calls `POST /api/internal/email-worker` every five minutes and `POST /api/internal/reconcile-redemptions` every ten minutes, each with `x-cron-secret: <CRON_SECRET>`. Do not add Vercel Cron configuration for either worker — the absence of a `vercel.json` `crons` entry does not mean these workers are unscheduled; it means the scheduler lives in Supabase (`pg_cron` + `pg_net`), not in this repository. A reviewer who concludes "unscheduled" from a missing `vercel.json` alone has not checked the actual production scheduler.

To verify the scheduler's state directly, an operator with Supabase SQL access can run (read-only — these `SELECT`s never alter a job):

```sql
-- Confirm both jobs exist and are active. `command` will reference the
-- worker route path and `app.get_secret('cron_secret')` — never a literal
-- secret value.
SELECT jobid, jobname, schedule, active, command
FROM cron.job
ORDER BY jobid;

-- Recent run history for one job (replace :jobid). "succeeded"/"failed" in
-- `status`, with `return_message` for the latter.
SELECT start_time, end_time, status, return_message
FROM cron.job_run_details
WHERE jobid = :jobid
ORDER BY start_time DESC
LIMIT 20;
```

Do not use `cron.schedule`/`cron.unschedule`/`cron.alter_job` outside a deliberate, reviewed change to the schedule itself — these `SELECT`-only queries are for confirming the jobs are configured and running, not for modifying them.

The welcome-email worker retries transient delivery failures after 5 minutes, 15 minutes, 1 hour, and 6 hours. Its fifth actual send attempt is terminal `FAILED`; stale `SENDING` claims are recovered after 15 minutes using the same schedule. To inspect terminal jobs, filter `EmailQueue` by `template = 'WELCOME'` and `status = 'FAILED'`. After correcting the underlying delivery issue, an operator may intentionally requeue one reviewed job (never a broad set) with this controlled update; the worker revalidates eligibility before sending:

```sql
UPDATE "EmailQueue"
SET "status" = 'PENDING', "attempts" = 0, "nextAttemptAt" = NULL,
    "claimedAt" = NULL, "lastError" = 'Manually requeued after review.'
WHERE "id" = :reviewed_job_id
  AND "template" = 'WELCOME'
  AND "status" = 'FAILED'
  AND "sentAt" IS NULL;
```

## Analytics

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `GA4_MEASUREMENT_ID` | Optional, server-only | `src/app/api/analytics/google/route.ts` | Dedicated GA4 web stream ID (`G-…`). All three GA4 variables are required to forward events. Legacy `NEXT_PUBLIC_GA_ID` is unused. |
| `GA4_API_SECRET` | Secret, server-only | Same route | Measurement Protocol secret for that stream; never expose through NEXT_PUBLIC_, logs or client bundles. |
| `GA4_SITE_ORIGIN` | Optional, server-only | Same route | Exact canonical site origin, e.g. `https://www.sqratch.com`, without a path/query. Browser input never determines the forwarded host. |

## Seed script (local/dev only)

| Variable | Classification | Read in | Notes |
|---|---|---|---|
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Optional locally | `prisma/seed.ts` | Credentials for the admin user the seed script creates. |
| `ALLOW_PROD_SEED` | Never set in production | `prisma/seed.ts` | The seed script refuses to run when `NODE_ENV=production` unless this is explicitly `true`. Leave unset. |

## Runtime-detected (not user-configured)

`NODE_ENV` and `VERCEL` are read in several places (`src/lib/prisma.ts`, `src/lib/shopify.ts`, `src/lib/session.ts`, `src/lib/brand-context.ts`, dev-only route guards) but are set by the runtime/platform, not by an operator — do not add them to `.env`/`.env.example`.

## Rate Limiting

The default limiter is a bounded in-memory best-effort limiter, per server instance. Credential sign-in (attempts counted before the password check: 10 per account and address, 100 per account alone and 60 per address per 15 minutes; a successful sign-in clears the account-and-address counter; the answer is the generic wrong-password answer with unchanged bcrypt work), sign-up, verification resend and password recovery can instead be enforced across instances through PostgreSQL:

| Variable | Default | Effect |
|---|---|---|
| `RATE_LIMIT_STORE` | unset (in-memory) | `postgres` uses the `RateLimitCounter` table (migration `20261117150000_add_rate_limit_counter`, additive) for those endpoints only. If the table is missing or the database is unreachable the limiter falls back to memory; it never blocks a request because the limiter itself failed. |

QR scans, analytics collection, waitlist and Shopify OAuth start stay in memory on purpose (hot or low-risk paths). Apply the migration before setting the variable. The sign-in throttle takes the client address from `x-vercel-forwarded-for` or `x-real-ip` only when `VERCEL` is set (the platform overwrites them) and otherwise from the LAST `x-forwarded-for` hop; the per-account ceiling counts only attempts that passed the per-address limits; sign-up, resend and recovery limits still read the first `x-forwarded-for` entry, which is only trustworthy behind a proxy that overwrites the header (Vercel does). No Redis/KV service is configured or needed at the current scale.

## Brand context

| Variable | Default | Effect |
|---|---|---|
| `REQUIRE_EXPECTED_BRAND_HEADER` | unset | `true` refuses brand mutations that do not send `x-sqratch-expected-brand` (428, "Reload this page"). Every current in-app caller sends it; enable once tabs older than the release have been reloaded. It detects stale pages and never grants access. |

## Authentication hardening

Verification challenges expire after 10 minutes and are exhausted after five failed codes. Resending replaces the previous challenge. The migration `20260716120000_harden_auth_sessions_and_verification` invalidates legacy outstanding challenges because plaintext six-digit values cannot be converted safely; affected unverified users must request a new code. Password creation and changes use the shared 8–72 character letter-and-number policy, and changing a password revokes existing JWT sessions through `User.sessionVersion`.

The active brand is held in the HttpOnly `sqratch_active_brand_id` cookie and is always checked against current `BrandMember` membership. Multi-brand users must select a brand; no membership is selected implicitly. Global `ADMIN` users may select any brand through the same server-validated context, but still do not receive an implicit first brand. Brand-scoped APIs return `409 ACTIVE_BRAND_REQUIRED` until selection is made. Membership roles remain per-brand: `VIEWER` cannot write, and the existing `ADMIN`/`MANAGER` management split is preserved rather than granting either role access to another brand. Durable Upstash-based rate limiting remains future work.

Embedded Shopify HTML responds with a validated `frame-ancestors` policy for the requested `*.myshopify.com` shop plus `https://admin.shopify.com`; missing or malformed shops receive the admin-only fallback. Shopify relinking performs all pending-install consumption, membership validation, old-owner release, and destination assignment in one serializable transaction after external Shopify reads complete. Unique/serialization races return a controlled conflict.

`POST /api/public/session` returns only `{ "ok": true }`; the anonymous identifier remains in the HttpOnly `sqr_session` cookie, which is accepted only when it matches the expected 48-character hex format. Responses are marked `Cache-Control: no-store`.
