# TessaPay USSD — Project Specification

## §1 Users

| User | What they do | Where |
|------|--------------|-------|
| **Subscriber (End User)** | Dials `*388*149#` (or `*388*149*...#`) on Airtel Zambia, MTN Zambia, or Zamtel; navigates USSD menus; confirms payments; receives payment references | Mobile phone (USSD session) |
| **Merchant** | Receives payments initiated via USSD; identified by merchant code (e.g., `4521`) | Backend system (TessaPay API) |
| **System Operator** | Monitors USSD sessions; views logs; manages merchant codes and fee configuration | Admin dashboard (out of scope for MVP) |

---

## §2 Core Flow

The complete subscriber journey from dial to payment confirmation:

1. **Subscriber dials** `*388*149#` (or `*388*149*merchant*amount#`)
2. **Ontech Gateway** receives USSD request from MNO (Airtel/MTN/Zamtel)
3. **Gateway POSTs** JSON to our HTTPS callback URL (`/api/ussd/callback`)
4. **Our app** parses `session_id`, `msisdn`, `user_input`, `is_new_request`
5. **App determines** current menu state from session + user_input
6. **App responds** with JSON: `response_string` (menu text) + `continue_session` (bool)
7. **Gateway forwards** response to subscriber's phone
8. **Subscriber sees menu**, enters selection (1, 2, 0, or data)
9. **Gateway POSTs** again with same `session_id`, new `user_input`, `is_new_request: false`
10. **Repeat steps 5–9** until `continue_session: false`
11. **On confirm (1)**: App generates the reference and returns the final screen with `continue_session: false` — the USSD session ends here; TessaPay is not called yet
12. **After the response** (`PAYMENT_PROMPT_DELAY_MS`, 5s): App calls TessaPay (`POST https://api.tessapay.com/payussd`), which pushes the mobile-money PIN prompt; the closed session lets the MNO deliver it
13. **Subscriber closes** the USSD prompt and approves the mobile-money prompt on the phone

**Two entry paths converge at confirmation:**
- **Direct dial**: `*388*149*4521*250#` → jumps straight to confirmation (Step 4 in Example 1)
- **Menu dial**: `*388*149#` → welcome → merchant → amount → confirmation (Example 2)

---

## §3 Stack

| Layer | Tool | Why |
|-------|------|-----|
| **Framework** | Next.js 15 (App Router) | Serverless functions, edge runtime, free tier on Vercel |
| **Database** | Supabase Postgres | Free tier (500 MB), built-in auth, realtime, Row Level Security |
| **Auth** | Clerk | Free tier (10k MAU), integrates with Next.js, supports MFA |
| **Deployment** | Vercel | Free tier, automatic HTTPS, edge functions, preview deployments |
| **Language** | TypeScript | Type safety for session state, API contracts |
| **Validation** | Zod | Runtime validation of gateway requests + API responses |
| **HTTP Client** | `fetch` (native) | No extra deps; calls TessaPay payment API |
| **Testing** | Vitest + Playwright | Unit + e2e; free, fast |
| **Lint/Format** | ESLint + Prettier | Standard, enforced in CI |

---

## §4 Environments

| Environment | Who Deploys | Database | URL Pattern |
|-------------|-------------|----------|-------------|
| **Production** | Product Owner (merges to `main`) | Supabase project `tessapay-prod` | `https://ussd.tessapay.com` |
| **Preview** | Auto on PR | Supabase project `tessapay-preview` (branch-scoped) | `https://ussd-tessapay-<pr>.vercel.app` |
| **Local** | Developer | Supabase local (Docker) or preview DB | `http://localhost:3000` |

**Database rules:**
- Migrations applied via Supabase CLI (`supabase db push`) — only Product Owner applies to production
- Preview environments get fresh schema from migration files on each PR deploy
- Local development uses `supabase start` (Docker) or connects to preview DB

---

## §5 Plans

| Tier | Limits |
|------|--------|
| **Free (only tier for MVP)** | Unlimited USSD sessions; rate-limited by MNO gateway (not our app); no paid features planned |

> No paid tier for MVP. All features free. Monetization (if any) is out of scope.

---

## §6 Features

### 6.1 USSD Callback Endpoint
| Aspect | Detail |
|--------|--------|
| **Route** | `POST /api/ussd/callback` |
| **Input** | JSON: `{ session_id, msisdn, user_input, is_new_request }` |
| **Output** | JSON: `{ response_string, continue_session }` |
| **Timeout** | Must respond within 10 seconds (gateway requirement) |
| **Done when** | `curl -X POST <url> -d '{"session_id":"test","msisdn":"260971234567","user_input":"388*149","is_new_request":true}' -H "Content-Type: application/json` returns the plain welcome menu (no "Invalid option" notice) |

### 6.2 Session State Machine
| Aspect | Detail |
|--------|--------|
| **Storage** | Supabase `ussd_sessions` table only — no Vercel KV/Redis for the MVP |
| **State keys** | `step`, `merchant_code`, `amount`, `account_number`, `entry_path` (`direct` | `menu`) |
| **TTL** | Lazy expiry: a session whose `updated_at` is older than `USSD_SESSION_TTL_SECONDS` is expired on read; there is no separate cleanup job |
| **Done when** | Subscriber can navigate menu → confirm → get reference; session expires after 5 min inactivity |

### 6.3 Direct-Dial Parser (`*388*149*merchant*amount#`)
| Aspect | Detail |
|--------|--------|
| **Parses** | `user_input` like `388*149*4521*250` → `{ merchant: "4521", amount: "250" }` |
| **Validation** | Merchant exists in DB; amount > 0; numeric |
| **Flow** | Jumps straight to confirmation screen (skip welcome/merchant/amount steps) |
| **Done when** | `*388*149*4521*250#` shows confirmation screen with correct merchant + amount |

### 6.4 Menu-Dial Flow (`*388*149#`)
| Step | Screen | Input Expected | Next |
|------|--------|----------------|------|
| 1 | Welcome: `1. Pay merchant / 2. Check status / 0. Exit` | `1` / `2` / `0` | 2 / status / end |
| 2 | Enter merchant code | 4-digit code | 3 |
| 3 | Enter amount | numeric | 4 |
| 4 | Confirmation (same as direct-dial) | `1` / `2` / `0` | pay / 3 / end |
| **Done when** | Full menu flow works end-to-end from `*388*149#` |

### 6.5 Confirmation Screen
| Aspect | Detail |
|--------|--------|
| **Shows** | Merchant name, amount, fee (K10.00 fixed), total, options: `1. Confirm / 2. Change amount / 0. Cancel` |
| **Fee logic** | Fixed K10.00 per transaction (configurable via env) |
| **Done when** | Screen renders correctly for both entry paths; fee calc correct |

### 6.6 Payment Initiation
| Aspect | Detail |
|--------|--------|
| **API Call** | `POST https://api.tessapay.com/payussd` |
| **Payload** | `{ phoneNumber: "0XXXXXXXXX", amount: "<total as string>", currency: "ZMW", metadata: { txn: "<unique>", UserId: "<merchant code>" } }` — phone in local `0XXXXXXXXX` form (from the subscriber's `260XXXXXXXXX`); amount is the merchant amount plus the fixed fee, serialised as a string; `UserId` is the merchant code the subscriber entered |
| **Prompt delivery** | End the USSD session first: return the final screen with `continue_session: false`, then call TessaPay from a post-response task after `PAYMENT_PROMPT_DELAY_MS` (5s). The MNO rejects the mobile-money PIN prompt while the subscriber's USSD session is still open |
| **Response** | The subscriber-facing reference is the `metadata.txn` generated at confirm and shown on the final screen. After the post-response call, reconcile the stored `txn_ref` from `transaction_id`, then `payment.transid`, then `payment.payment_id`; `success: false` is a declined payment |
| **Error handling** | The route answers before TessaPay, so the subscriber always sees the success screen with the reference. If the TessaPay call then fails, no prompt arrives, the subscriber redials, and the sanitized reason is logged. No in-session retry, because a repeated `1` is caught by the §9.5 replay rule |
| **Done when** | Confirm → final screen with reference and `continue_session: false` → post-response call with the contract above → the PIN prompt appears on the phone after the USSD session closes |

### 6.7 Check Payment Status (Menu Option 2)
| Aspect | Detail |
|--------|--------|
| **Flow** | Welcome → `2` → "Enter transaction reference:" → shows status |
| **Backend** | Calls TessaPay status API (endpoint TBD) |
| **Done when** | Option 2 returns status for valid ref; handles invalid ref |

### 6.8 Input Validation & Sanitization
| Aspect | Detail |
|--------|--------|
| **Phone** | Must match `^260[0-9]{9}$` (Zambia format) |
| **Merchant** | 4 digits, exists in `merchants` table |
| **Amount** | Positive integer, max 999999 (K999,999) |
| **Menu options** | Only `0`, `1`, `2` accepted at each step |
| **Done when** | Invalid input shows "Invalid option. Try again." + re-shows menu |

---

## §7 Data Model

### Tables

```sql
-- Merchants registered in TessaPay
CREATE TABLE merchants (
  id              TEXT PRIMARY KEY,        -- e.g., "4521"
  name            TEXT NOT NULL,           -- "ABC Wholesale"
  is_active       BOOLEAN DEFAULT true,
  created_at      TIMESTAMPTZ DEFAULT now()
);

-- USSD session persistence (survives serverless cold starts)
CREATE TABLE ussd_sessions (
  session_id      TEXT PRIMARY KEY,        -- from gateway
  msisdn          TEXT NOT NULL,           -- subscriber phone
  step            TEXT NOT NULL,           -- 'welcome' | 'merchant' | 'amount' | 'confirm' | 'status_ref' | 'complete'
  entry_path      TEXT NOT NULL,           -- 'direct' | 'menu'
  merchant_code   TEXT REFERENCES merchants(id),
  amount          TEXT,                    -- stored as string to preserve leading zeros
  account_number  TEXT,
  txn_ref         TEXT,                    -- TessaPay reference after payment
  created_at      TIMESTAMPTZ DEFAULT now(),
  updated_at      TIMESTAMPTZ DEFAULT now()
);

-- Audit log for all USSD interactions
CREATE TABLE ussd_events (
  id              BIGSERIAL PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES ussd_sessions(session_id),
  msisdn          TEXT NOT NULL,
  step            TEXT NOT NULL,
  user_input      TEXT,
  response_string TEXT,
  continue_session BOOLEAN,
  created_at      TIMESTAMPTZ DEFAULT now()
);
```

### Access Control (Row Level Security)

| Table | Policy |
|-------|--------|
| `merchants` | `SELECT` for authenticated service role (app); `INSERT/UPDATE` for admin only |
| `ussd_sessions` | `SELECT/INSERT/UPDATE` for service role (app owns all sessions) |
| `ussd_events` | `INSERT` for service role; `SELECT` for admin only |

> No user-facing auth — USSD sessions are identified by `session_id` from gateway, not Clerk users. Clerk is for admin dashboard only (out of scope).

---

## §8 API Routes

| Route | Method | Input | Output | Auth |
|-------|--------|-------|--------|------|
| `/api/ussd/callback` | POST | `{ session_id, msisdn, user_input, is_new_request }` | `{ response_string, continue_session }` | None (gateway calls directly) |
| `/api/admin/merchants` | GET | — | `Merchant[]` | Clerk admin |
| `/api/admin/merchants` | POST | `{ id, name }` | `Merchant` | Clerk admin |
| `/api/health` | GET | — | `{ status: "ok" }` | None |

> Only `/api/ussd/callback` is in scope for MVP. Admin routes are stubbed for future.

---

## §9 Security Rules

| # | Risk | Rule (Imperative) |
|---|------|-------------------|
| 9.1 | Gateway spoofing | **Verify** request originates from Ontech gateway IP range (configured via env `ONTECH_GATEWAY_IPS`); reject others with 403 |
| 9.2 | Session hijacking | **Bind** session to `msisdn` + `session_id`; reject requests where `msisdn` doesn't match stored session |
| 9.3 | Input injection | **Validate** all `user_input` with Zod schemas before processing; never interpolate into SQL |
| 9.4 | Payment API secret leak | **Store** TessaPay API credentials in Supabase Vault / Vercel env; never log payloads |
| 9.5 | Replay attacks | **Enforce** `is_new_request: true` only on first request; store raw `user_input` in `ussd_events` and compare an app-computed hash against the session's latest event to detect replays (no new hash column) |
| 9.6 | DoS via session exhaustion | **Limit** concurrent sessions per `msisdn` to 3; sessions expire lazily on read after `USSD_SESSION_TTL_SECONDS` (no cleanup job) |
| 9.7 | Fee manipulation | **Hardcode** fee (K10) in server code; never accept fee from client input |
| 9.8 | Amount overflow | **Cap** amount at 999999 (K999,999); reject larger with "Amount too large" |
| 9.9 | Merchant enumeration | **Rate-limit** merchant code attempts: max 5 failed tries per session |
| 9.10 | Log PII | **Mask** `msisdn` in logs (show last 4 only: `26097****567`); never log full phone in plain text |
| 9.11 | HTTPS enforcement | **Require** HTTPS on callback URL; gateway must use TLS 1.2+ |
| 9.12 | Timeout protection | **Answer the gateway first.** Send the HTTP response within 8s and set `maxDuration: 15` only to cover the post-response payment task (5s prompt delay + 5s payment timeout); the confirm path returns `continue_session: false` before any TessaPay call, so background work never delays the gateway response. Return a graceful error if work before the response exceeds the budget |

---

## §10 Repo Layout

```
tessapay-ussd/
├── .github/
│   └── workflows/
│       ├── ci.yml              # lint, typecheck, test
│       └── deploy-preview.yml  # deploy on PR
├── docs/
│   ├── project.md              # this file
│   └── plan.md
├── prisma/
│   └── schema.prisma           # or supabase/migrations/
├── public/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── ussd/
│   │   │   │   └── callback/
│   │   │   │       └── route.ts        # §6.1, §8
│   │   │   ├── admin/
│   │   │   │   └── merchants/
│   │   │   │       └── route.ts        # §8 (stub)
│   │   │   └── health/
│   │   │       └── route.ts            # §8
│   │   ├── layout.tsx
│   │   └── page.tsx                    # landing page (optional)
│   ├── lib/
│   │   ├── ussd/
│   │   │   ├── session.ts              # §6.2 session state machine
│   │   │   ├── parser.ts               # §6.3 direct-dial parser
│   │   │   ├── menus.ts                # §6.4, §6.5 menu strings
│   │   │   ├── validation.ts           # §6.8 Zod schemas
│   │   │   └── payment.ts              # §6.6 TessaPay API call
│   │   ├── db/
│   │   │   ├── client.ts               # Supabase client (server)
│   │   │   └── migrations/             # SQL files
│   │   ├── security/
│   │   │   ├── gateway-verify.ts       # §9.1 IP verification
│   │   │   └── rate-limit.ts           # §9.6, §9.9
│   │   └── utils/
│   │       ├── phone.ts                # phone formatting/masking
│   │       └── txn-ref.ts              # unique txn ref generator
│   ├── types/
│   │   └── ussd.ts                     # shared types (gateway req/resp)
│   └── middleware.ts                   # Clerk auth for /admin/*
├── tests/
│   ├── unit/
│   │   ├── parser.test.ts
│   │   ├── menus.test.ts
│   │   ├── session.test.ts
│   │   └── payment.test.ts
│   └── e2e/
│       └── ussd-flow.test.ts           # Playwright
├── .env.example
├── next.config.ts
├── package.json
├── tsconfig.json
├── CLAUDE.md
└── README.md
```

---

## §11 Environment Variables

| Name | Used By | Public/Secret | Description |
|------|---------|---------------|-------------|
| `SUPABASE_URL` | `lib/db/client.ts` | Secret | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | `lib/db/client.ts` | Secret | Service role key (bypasses RLS) |
| `ONTECH_GATEWAY_IPS` | `lib/security/gateway-verify.ts` | Secret | Comma-separated CIDR ranges for gateway IPs |
| `USSD_ALLOW_UNVERIFIED_GATEWAY` | `lib/security/gateway-verify.ts` | Public | `"true"` on Preview only; ignored in Production |
| `TESSAPAY_API_URL` | `lib/ussd/payment.ts` | Public | `https://api.tessapay.com` (base; the client appends `/payussd`) |
| `TESSAPAY_API_KEY` | `lib/ussd/payment.ts` | Secret | API key for payment endpoint |
| `CLERK_SECRET_KEY` | `middleware.ts` | Secret | For admin routes |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `layout.tsx` | Public | Clerk frontend key |

> The app name, fixed fee, amount cap and session TTL are **compile-time constants** in `src/lib/constants.ts`, not environment variables (§9.7 requires the fee to stay hardcoded). Changing them is a code change, not a config change.

---

## §12 Out of Scope

| Item | Reason |
|------|--------|
| Admin dashboard UI | MVP only needs callback; admin can use Supabase dashboard directly |
| Clerk user authentication for subscribers | USSD uses gateway `session_id`, not web auth |
| TessaPay status API integration | Endpoint not specified; stubbed in §6.7 |
| Multi-language support | Zambia uses English; Bemba/Nyanja later |
| Webhook retry / dead letter queue | Gateway handles retries; 10s timeout is hard |
| Merchant onboarding flow | Manual DB insert for MVP |
| Analytics / metrics dashboard | Out of scope for MVP |
| Automated session cleanup job | Sessions expire lazily on read; a scheduled cleanup job is out of scope for the MVP |

---

## §13 Design

| Aspect | Specification |
|--------|---------------|
| **Color** | Monochrome USSD — no color (plain text on phone) |
| **Typography** | Fixed-width, uppercase headers, numbered options |
| **Menu Format** | `Header\n\nLabel: Value\n\n1. Option\n2. Option\n0. Cancel` |
| **Confirmation** | `TessaPay\nPay {merchant} K{amount}?\nMerchant: {code}\nFee: K{fee}\nTotal: K{total}\n1. Confirm\n2. Change amount\n0. Cancel` |
| **Error** | `Invalid option. Try again.\n\n{re-show menu}` |
| **Success** | `Payment initiated.\nClose this prompt and wait for Mobile money prompt\nRef: {txn_ref}\n` |
| **Constants** | All strings in `src/lib/ussd/menus.ts`; single source of truth |