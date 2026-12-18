# CLAUDE.md — Team Rules for TessaPay USSD

> This file governs how the team works. Read it before every task.

---

## App Constants

```typescript
// src/lib/constants.ts — SINGLE SOURCE OF TRUTH
export const APP_NAME = "TessaPay USSD";
export const USSD_CODE = "*388*149#";          // Primary entry code (Ontech live code)
export const TESSAPAY_USSD_PREFIX = "388*149"; // Gateway routing prefix
export const CURRENCY = "ZMW";
export const COUNTRY_CODE = "260";             // Zambia
export const DEFAULT_FEE_KWACHA = 10;
export const MAX_AMOUNT_KWACHA = 999999;
export const SESSION_TTL_SECONDS = 300;
```

**No page or component hardcodes the app name.** Import from `src/lib/constants.ts`.

---

## Shared Types

**Location:** `src/types/ussd.ts`

```typescript
// Gateway request (from Ontech)
export interface UssdRequest {
  session_id: string;
  msisdn: string;
  user_input: string;
  is_new_request: boolean;
}

// Our response (to gateway)
export interface UssdResponse {
  response_string: string;
  continue_session: boolean;
}

// Internal session state
export type UssdStep =
  | "welcome"
  | "merchant"
  | "amount"
  | "confirm"
  | "status_ref"
  | "complete";

export interface UssdSession {
  session_id: string;
  msisdn: string;
  step: UssdStep;
  entry_path: "direct" | "menu";
  merchant_code?: string;
  amount?: string;
  account_number?: string;
  txn_ref?: string;
  created_at: string;
  updated_at: string;
}
```

**Nobody redefines these types.** Import from `src/types/ussd.ts` everywhere.

---

## Commands That Must Pass Before PR

Run locally and in CI:

```bash
# Install
npm ci

# Lint
npm run lint

# Typecheck
npm run typecheck

# Unit tests
npm run test

# Build (verifies Next.js compiles)
npm run build
```

**CI pipeline** (`.github/workflows/ci.yml`) runs all above. PR fails if any command fails.

---

## Security Rules (from §9) — PR May Never Break These

1. **Verify gateway IP** — Every request to `/api/ussd/callback` must be checked against `ONTECH_GATEWAY_IPS` CIDR ranges. Reject with 403 if mismatch.
2. **Bind session to MSISDN** — Session lookup must match both `session_id` AND `msisdn`. Reject if `msisdn` differs from stored session.
3. **Validate all input with Zod** — Never process raw `user_input`. Define schemas in `src/lib/ussd/validation.ts`.
4. **Never log full MSISDN** — Mask in logs: `26097****567`. Use `src/lib/utils/phone.ts::maskMsisdn()`.
5. **Hardcode fee** — Fee is `DEFAULT_FEE_KWACHA` from constants. Never accept fee from client.
6. **Cap amount** — Reject amounts > `MAX_AMOUNT_KWACHA` (999,999).
7. **Rate-limit merchant attempts** — Max 5 failed merchant code entries per session.
8. **Limit sessions per MSISDN** — Max 3 concurrent sessions per phone number.
9. **Enforce HTTPS** — Callback URL must be HTTPS; gateway config verified in Phase 5.
10. **Answer the gateway first** — The HTTP response must go out within the gateway's 10s limit. The confirm path ends the USSD session and returns before calling TessaPay; `maxDuration: 15` covers only the post-response task (5s prompt delay + 5s payment timeout), never the gateway response.
11. **Secrets in env only** — `TESSAPAY_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ONTECH_GATEWAY_IPS` never in code.
12. **Detect replays** — Track `session_id` + hash(`user_input`) in `ussd_events`; reject duplicates.

---

## What Needs Product Owner Approval

| Change | Required Approval |
|--------|-------------------|
| **Shared contract** — `src/types/ussd.ts` | Yes — PO reviews PR |
| **Existing table/column change** — `merchants`, `ussd_sessions`, `ussd_events` | Yes — PO reviews migration + PR |
| **New table/column** | Yes — PO reviews migration + PR |
| **Environment variable addition** | Yes — PO adds to Vercel/HQ |
| **Gateway IP range change** | Yes — PO updates `ONTECH_GATEWAY_IPS` |
| **TessaPay API payload/response change** | Yes — PO confirms with TessaPay team |
| **Fee amount change** | Yes — PO approves business logic change |

> The PO merges PRs. If PO delegates merging to lead, HQ will notify.

---

## Database Rules

- **Migrations only via Supabase CLI** — `supabase db push` (local) or `supabase migration new` + `supabase db push` (preview/prod)
- **PO applies production migrations** — Developers never run migrations against production
- **Preview gets fresh DB per PR** — Schema from migration files
- **RLS enabled on all tables** — Policies in §7 of project.md
- **Service role key used only in server code** — `src/lib/db/client.ts` creates admin client; never exposed to client

---

## Code Conventions

| Convention | Rule |
|------------|------|
| **File naming** | `kebab-case.ts` for utilities, `route.ts` for API routes |
| **Imports** | Absolute from `@/` (tsconfig paths); relative for same-folder |
| **Async/await** | Always; no `.then()` chains |
| **Error handling** | `try/catch` with typed errors; return `UssdResponse` with error message + `continue_session: true` for retry |
| **No `any`** | Use `unknown` + Zod parse, or proper types |
| **Constants** | All magic strings/numbers in `src/lib/constants.ts` or `src/lib/ussd/menus.ts` |
| **Menu strings** | Single source in `src/lib/ussd/menus.ts` — functions return formatted strings |
| **Session keys** | Use `UssdStep` enum values, not raw strings |

---

## Before You Open a PR

1. Run all commands in **Commands That Must Pass Before PR** locally
2. Verify your change doesn't break any **Security Rules**
3. If you touched `src/types/ussd.ts` or database schema — confirm PO approval needed
4. Write/update unit tests for new logic (Vitest in `tests/unit/`)
5. Update `README.md` if new env vars or setup steps added

---

## Checking Your Change on a Vercel Preview

1. Push your branch → GitHub creates PR → Vercel auto-deploys preview
2. Preview URL: shown on the PR deployment — Vercel project `ussd_development_office`, e.g. `https://ussddevelopmentoffice-git-<branch-slug>-<hash>-dream-team-6cdb.vercel.app`
3. Test callback: `curl -X POST <preview>/api/ussd/callback -H "Content-Type: application/json" -d '{"session_id":"test","msisdn":"260971234567","user_input":"388*149","is_new_request":true}'`
4. Verify JSON response matches `UssdResponse` type
5. Check Vercel function logs for errors

---

## Reviews and Your Next Task

- **Lead (Michael)** reviews PRs for: security rules (§9), contract changes, cross-task conflicts
- **Developers** review each other's PRs for: correctness, tests, conventions
- **When your PR is approved:** Lead assigns next task via HQ (check `list_workers` → you're free → `assign_task`)
- **Don't wait for merge** to start next task if assigned — work on mock if dependency not merged

---

## Commands Reference

```bash
# Dev server
npm run dev

# Supabase local (Docker)
supabase start
supabase db push
supabase studio

# Run tests
npm run test           # unit
npm run test:e2e       # Playwright

# Lint + format
npm run lint
npm run format

# Typecheck
npm run typecheck

# Build
npm run build
```

---

## Environment Variables (Reference)

See `docs/project.md §11` for full table. Key ones for dev:

```bash
# .env.local (never committed)
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
ONTECH_GATEWAY_IPS=...
TESSAPAY_API_URL=https://api.tessapay.com
TESSAPAY_API_KEY=...
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=...
CLERK_SECRET_KEY=...
```

> Copy `.env.example` → `.env.local` and fill in. Never commit `.env.local`.