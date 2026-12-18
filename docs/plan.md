# TessaPay USSD — Build Plan

> This plan cites `docs/project.md` sections by § number. Read those sections for details.

---

## Phase 0 — Empty App That Builds & Deploys
**Goal:** Next.js app on Vercel with Supabase + Clerk wired; CI passes; preview deploys work.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Dwight | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | §3 (stack), §4 (environments), §10 (repo layout), §11 (env vars) |
| B | Jim | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | §3, §4, §10, §11 |

**Done when:** `git push origin main` → Vercel preview builds → `https://ussd-tessapay-<pr>.vercel.app/api/health` returns `{ "status": "ok" }`

---

## Phase 1 — USSD Callback + Session State Machine
**Goal:** Gateway can POST to `/api/ussd/callback`; app maintains session state; responds within 10s.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Dwight | `ONTECH_GATEWAY_IPS` | §6.1 (callback endpoint), §6.2 (session state machine), §7 (data model: `ussd_sessions`, `ussd_events`), §9.1, §9.2, §9.3, §9.5, §9.6, §9.10, §9.12 (security), §8 (API route), §11 (env vars) |
| B | Jim | — | §6.8 (validation), §10 (lib/ussd/*), §13 (menu strings constants), §7 (migrations), §9.3, §9.9 |

**Done when:** `curl` to preview `/api/ussd/callback` with `is_new_request: true` returns valid JSON menu; session persists across requests; invalid input rejected; IP verification blocks non-gateway requests.

---

## Phase 2 — Direct-Dial Parser + Confirmation Screen
**Goal:** `*388*149*merchant*amount#` jumps straight to confirmation with correct data.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Dwight | — | §6.3 (direct-dial parser), §6.5 (confirmation screen), §7 (merchants table), §9.7, §9.8 (fee/amount security) |
| B | Jim | — | §6.8 (merchant/amount validation), §7 (merchant seeding), §10 (lib/ussd/parser.ts, menus.ts), §13 (design) |

**Done when:** `curl` with `user_input: "388*149*4521*250"` shows confirmation: merchant "ABC Wholesale", amount 250, fee K10, total K260, options 1/2/0.

---

## Phase 3 — Menu-Dial Flow (Welcome → Merchant → Amount → Confirm)
**Goal:** `*388*149#` walks full menu path to same confirmation screen.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Dwight | — | §6.4 (menu-dial flow steps 1–4), §6.5 (confirmation), §6.8 (validation per step), §9.9 (rate-limit merchant attempts) |
| B | Jim | — | §6.7 (check payment status stub), §10 (session step transitions), §13 (menu strings) |

**Done when:** Full flow works: welcome → enter merchant → enter amount → confirmation → option 2 ("Change amount") returns to amount step → option 0 cancels.

---

## Phase 4 — Payment Initiation + TessaPay Integration
**Goal:** Confirm (option 1) calls TessaPay API, returns reference, ends session.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Dwight | `TESSAPAY_API_URL`, `TESSAPAY_API_KEY` | §6.6 (payment initiation), §7 (txn_ref in sessions), §9.4 (secret handling), §8 (payment API call) |
| B | Jim | — | §6.6 (error handling + retry), §9.4, §10 (lib/ussd/payment.ts, txn-ref.ts), §13 (success screen) |

**Done when:** Confirm → returns `continue_session: false` with the reference → the post-response task calls `POST https://api.tessapay.com/payussd` → reconciles a `transaction_id` (e.g. `TXN123`); a failed post-response call means no prompt and a redial, with a sanitized reason logged. The request/response shape is the one confirmed against TessaPay on 2026-12-18 in §6.6; the answer-before-push ordering is from Phase 6 (P6P-T04).

---

## Phase 5 — Hardening, Tests, Production Deploy
**Goal:** All security rules verified; e2e tests pass; production deployed.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Dwight | Production Supabase keys, Production Vercel env | §9 (all security rules verification), §4 (production env), §5 (free tier limits), §12 (out of scope confirmed) |
| B | Jim | — | §6 (all features integration test), §10 (e2e tests), §3 (stack verified on prod) |

**Done when:** 
- All §9 rules pass manual verification checklist
- Playwright e2e tests cover both entry paths + error cases
- Product Owner merges to `main` → production deploys → live callback URL registered with Ontech gateway
- Real USSD test from Zambian number succeeds end-to-end

---

## Phase 6 — Production Fixes After Go-Live
**Goal:** The live Ontech shortcode `*388*149#` enters the app cleanly, the TessaPay request matches the contract TessaPay confirmed, the mobile-money PIN prompt is delivered after the USSD session closes, and a failed payment leaves a sanitized server-side reason in the logs.

| Lane | Developer | Keys Needed | Includes (project.md) |
|------|-----------|-------------|------------------------|
| A | Jim | — | §6.1, §6.3, §6.4, §6.6 (end the session before the prompt), §6.8, §13 (entry code `388*149`; plain welcome menu on the opening dial) |
| B | Dwight | — | §6.6 (payment contract, local phone format, response reference), §9.4, §9.12 (failure diagnostics; no key, phonenumber or payload logging) |

**Why:** Live testing on 2026-12-18 dialed `*388*149#` and got "Invalid option. Try again." above the welcome menu, and a confirmed payment returned "Payment failed. Try again." with no server-side reason. The entry code was documented and coded as `113*149`; the Ontech live code is `388*149`. Payment failures were silent because `initiatePayment` returned `{ kind: 'failed' }` on every path without logging which one; with diagnostics on, the live failure showed `status=400`, traced to our payload using `phonenumber`/12-digit MSISDN/numeric amount/`AppId` while TessaPay expects `phoneNumber`/local `0XXXXXXXXX`/string amount/`UserId`, and to our client expecting a `Ref` while the API returns `transaction_id`. Once the contract was fixed, TessaPay accepted the payment but its PIN prompt was blocked by the MNO because the USSD session was still open; the confirm path now ends the session first and calls TessaPay 5s later from a post-response task.

**Done when:** a live `*388*149#` dial shows the plain welcome menu with no error notice; `*388*149*4521*250#` reaches confirmation; the confirm screen ends the session and the mobile-money PIN prompt appears on the phone; a failed TessaPay call writes one sanitized `[ussd/payment] Payment failed reason=... status=... config=...` line to Vercel logs.

---

## Keys the Product Owner Must Provide

| Key | Phase Needed | Where Stored |
|-----|--------------|--------------|
| `SUPABASE_URL` | 0 | Vercel env / HQ app variables |
| `SUPABASE_SERVICE_ROLE_KEY` | 0 | Vercel env (secret) |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | 0 | Vercel env |
| `CLERK_SECRET_KEY` | 0 | Vercel env (secret) |
| `VERCEL_TOKEN` | 0 | HQ app variables |
| `VERCEL_ORG_ID` | 0 | HQ app variables |
| `VERCEL_PROJECT_ID` | 0 | HQ app variables |
| `ONTECH_GATEWAY_IPS` | 1 | Vercel env (secret) |
| `TESSAPAY_API_URL` | 4 | Vercel env |
| `TESSAPAY_API_KEY` | 4 | Vercel env (secret) |

> **Note:** Keep **Settings → Project → Export plan** OFF. This file is the source of truth.

---

## Production Goes Live Once
- Phase 5, Lane A merges to `main`
- Product Owner registers production callback URL with Ontech gateway
- Phase 6 is a post-go-live fix phase, not a new launch: it corrects the entry code and adds payment diagnostics
- No further feature phases planned for MVP