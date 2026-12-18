# TessaPay USSD

USSD payments platform for Zambian mobile money. Subscribers dial `*388*149#` (menu
flow) or `*388*149*merchant*amount#` (direct dial); the Ontech gateway forwards each
step to our `POST /api/ussd/callback` endpoint, and the app drives the session through
confirmation and a TessaPay payment.

The specification lives in [`docs/project.md`](docs/project.md); the build plan lives in
[`docs/plan.md`](docs/plan.md). Team rules are in [`CLAUDE.md`](CLAUDE.md).

## Stack

- **Next.js 15** (App Router) — deployed on Vercel
- **Supabase Postgres** — session and audit persistence
- **Clerk** — admin route protection (`/admin/*` only; subscribers never log in)
- **Vitest** — unit tests; **ESLint + Prettier** — lint and formatting

## Local setup

Requires **Node.js 22 or later** (matches CI and the Vercel runtime; Supabase's
client uses the native WebSocket available from Node 22).

```bash
# 1. Install dependencies
npm ci

# 2. Configure environment
cp .env.example .env.local
# Fill in the values in .env.local. Never commit it.

# 3. Run the dev server
npm run dev
# http://localhost:3000
```

Check the app is healthy:

```bash
curl http://localhost:3000/api/health
# {"status":"ok"}
```

`.env.example` lists every environment variable the app reads. Variables marked
secret are server-only; `NEXT_PUBLIC_*` values are exposed to the browser. Secrets
come from the environment and are never committed.

## Commands

```bash
npm run dev        # dev server
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit
npm run test       # Vitest unit tests
npm run test:e2e   # Playwright e2e tests
npm run build      # production build
npm run format     # Prettier write
```

## CI

`.github/workflows/ci.yml` runs on every push and pull request to `main` on Node 22:
`npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`. The
workflow sets non-secret placeholder environment values so the build compiles without
provider credentials. A red check blocks merge.

## USSD callback

The Ontech gateway drives every USSD session by calling `POST /api/ussd/callback`
and expects a short JSON reply within 10 seconds (the route caps its own runtime
at 8 seconds):

```bash
curl -X POST https://<preview-host>/api/ussd/callback \
  -H "Content-Type: application/json" \
  -d '{"session_id":"test","msisdn":"260971234567","user_input":"388*149","is_new_request":true}'
# {"response_string":"TESSAYPAY USSD\n\nDial *388*149# to pay a merchant.\n\n1. Pay merchant\n2. Check status\n0. Exit","continue_session":true}
```

Request fields are `session_id`, `msisdn` (Zambian format, `260XXXXXXXXX`),
`user_input` (digits, `*` and `#`) and `is_new_request`. Responses are
`{ "response_string": string, "continue_session": boolean }`.

The source IP of every request must be inside a CIDR listed in
`ONTECH_GATEWAY_IPS`; anything else gets `403 {"error":"forbidden"}` and is never
processed. Malformed JSON gets `400 {"error":"invalid_json"}` and a payload that
fails the Zod schema gets `400 {"error":"invalid_request"}`.

### Direct dial

`*388*149*merchant*amount#` skips the menus and lands on the §6.5 confirmation.
The merchant code must exist and be active in `merchants`.

```bash
curl -X POST https://<preview-host>/api/ussd/callback \
  -H "Content-Type: application/json" \
  -d '{"session_id":"d1","msisdn":"260971234567","user_input":"388*149*4521*250","is_new_request":true}'
# {"response_string":"TESSAYPAY USSD\n\nPay ABC Wholesale K250?\nMerchant: 4521\nFee: K10\nTotal: K260\n\n1. Confirm\n2. Change amount\n0. Cancel","continue_session":true}
```

A malformed opening dial (for example the old `113*149` dial) gets the plain
welcome menu with no invalid-option notice; an unknown/inactive merchant returns
the invalid-option welcome. An amount above `MAX_AMOUNT_KWACHA` returns the
"Amount too large" screen and keeps the merchant in the session for the Phase 3
amount step.

### Menu dial

The menu flow keeps one `session_id` across every step and sends
`is_new_request: false` after the opening dial:

```bash
HOST=https://<preview-host>
BODY='{"session_id":"m1","msisdn":"260971234567","user_input":"388*149","is_new_request":true}'

# 1. Opening dial → welcome
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" -d "$BODY"

# 2. 1 (pay merchant) → merchant prompt
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" \
  -d '{"session_id":"m1","msisdn":"260971234567","user_input":"1","is_new_request":false}'

# 3. 4521 (active merchant) → amount prompt
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" \
  -d '{"session_id":"m1","msisdn":"260971234567","user_input":"4521","is_new_request":false}'

# 4. 250 → §6.5 confirmation
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" \
  -d '{"session_id":"m1","msisdn":"260971234567","user_input":"250","is_new_request":false}'

# 5a. 2 (change amount) → amount prompt; 0 (cancel) → cancelled, continue_session false
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" \
  -d '{"session_id":"m1","msisdn":"260971234567","user_input":"2","is_new_request":false}'
```

Confirmation is deliberately inert in Phase 3: `1` re-shows the confirmation
screen without calling TessaPay. Payment initiation lands in Phase 4.

A malformed merchant code, an unknown/inactive merchant, a zero or
non-numeric amount and an unknown confirmation choice all return
`Invalid option. Try again.` followed by the current prompt. Five failed
merchant codes end the session with "Too many invalid merchant codes." An
amount above `MAX_AMOUNT_KWACHA` re-prompts with "Amount too large."

Status check (menu option `2`) asks for a transaction reference, then returns
"Status check is not available yet." and ends the session; the TessaPay status
API is still stubbed (§6.7 / §12):

```bash
# 2. 2 (check status) → reference prompt
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" \
  -d '{"session_id":"s1","msisdn":"260971234567","user_input":"2","is_new_request":true}'

# 3. 123456 (valid reference) → status stub, continue_session false
curl -X POST "$HOST/api/ussd/callback" -H "Content-Type: application/json" \
  -d '{"session_id":"s1","msisdn":"260971234567","user_input":"123456","is_new_request":false}'
```

## Preview deployments

Vercel deploys every pull request through its GitHub integration. The deployment
URL is posted on the pull request. The project is `ussd_development_office`, so
Vercel generates hostnames in these shapes:

```text
# per branch (stable alias for the branch's latest preview)
https://ussddevelopmentoffice-git-<branch-slug>-<hash>-dream-team-6cdb.vercel.app

# per deployment
https://ussddevelopmentoffice-<deployment-hash>-dream-team-6cdb.vercel.app
```

For example, T01's preview was
`https://ussddevelopmentoffice-git-p0e-t01-nextjs-82e68d-dream-team-6cdb.vercel.app`.

Health check on any deployment:

```bash
curl https://<preview-host>/api/health
# {"status":"ok"}
```

Preview environment variables are managed in the Vercel project, not in this repo.

### Testing the callback without the Ontech allowlist

Until Ontech supplies its gateway ranges, `ONTECH_GATEWAY_IPS` stays empty and
every callback is rejected (403), previews included. For preview testing only,
set `USSD_ALLOW_UNVERIFIED_GATEWAY=true` in the Vercel **Preview** scope — never
Production. The default is `false`.

The bypass activates only when all of these hold:

- `ONTECH_GATEWAY_IPS` is unset or empty (a configured allowlist is never bypassed),
- `USSD_ALLOW_UNVERIFIED_GATEWAY` is exactly `true` (the default is off), and
- the runtime is not production. Production is `VERCEL_ENV === 'production'`,
  or `NODE_ENV === 'production'` when `VERCEL_ENV` is unset or empty. Vercel
  Preview sets `VERCEL_ENV=preview` while `NODE_ENV=production`, so it can
  activate; Vercel Production and self-hosted production always reject.

When it activates, the gateway check logs one warning marking the request as
unverified. `npm run dev` can also use it locally if the flag is explicitly set.

## End-to-end tests (Playwright)

The e2e suite drives the real callback over HTTP for both entry paths and the
error cases. Payment confirmation (`1` at the confirmation screen) is never
driven, so the suite cannot create a TessaPay transaction; the status path uses
the Phase 3 stub.

§9.1 still applies locally, so the app must allowlist the test client and
Playwright must present that address. `playwright.config.ts` handles both: when
`E2E_BASE_URL` is unset it starts `npm run dev` with
`ONTECH_GATEWAY_IPS=203.0.113.9` (a documentation-range address, not a secret)
and sends `x-forwarded-for: 203.0.113.9` on every request.

First run, install the browser:

```bash
npx playwright install chromium
```

Run the suite with the preview Supabase variables already in the environment.
The preview project is already provisioned: it has the schema (`merchants`,
`ussd_sessions`, `ussd_events`) and the seed (`4521 ABC Wholesale` active,
`9999` inactive), so no local Supabase stack and no `supabase/config.toml` are
required. **The verified 8/8 run used this preview database, not a local
Supabase stack.** For any other database, apply the migrations and seed first.

```bash
npm run test:e2e
```

This is a manual gate, not part of CI: `.github/workflows/ci.yml` runs lint,
typecheck, unit tests and build only (it has no database credentials), so run
`npm run test:e2e` against the preview environment before a release.

Against a server you started yourself, give it the same allowlist and let
Playwright reuse it:

```bash
ONTECH_GATEWAY_IPS=203.0.113.9 npm run dev
# in another shell, same Supabase env:
npm run test:e2e
```

Against a deployed Vercel preview, set `E2E_BASE_URL` (the config then skips
`webServer`). Vercel sets/overwrites `x-forwarded-for`, so the test address
cannot be allowlisted there; use the preview-scope bypass instead
(`USSD_ALLOW_UNVERIFIED_GATEWAY=true`, Preview only — see above). A host you
control yourself can allowlist `203.0.113.9` instead.

```bash
E2E_BASE_URL=https://<preview-host> npm run test:e2e
```

Each test uses a unique `session_id` and `msisdn`, so runs do not collide with
each other or with earlier runs. The suite expects merchant `4521`
(`ABC Wholesale`, active) and `9999` (inactive) from the seed migration.
