# DIGITAL SMART ID

**One identity. Every campus moment.**

A complete, working full-stack rebuild of the Stitch *DIGITAL SMART ID* mobile platform (8 original screens + public verifier, showcase console and admin console) with a deeply colour-graded **Aurora Ledger** design system, a zero-dependency Node.js backend, real Ed25519 credential signing, and **Supabase Postgres** persistence.

> No API keys, MCP servers or paid services are required to run the app. DigiLocker, UPI and payments are **simulated locally**; everything runs on your machine. Supabase is used as the managed Postgres database for the backend (see [Supabase persistence](#supabase-persistence)).

---

## 1. Quick start

Requirements: **Node.js ≥ 20** (tested on Node 26) and npm. No `npm install` is needed — the server has zero runtime dependencies.

```bash
# from the repository root
npm start                # → http://localhost:4173
# or
node server/server.mjs
```

Open **http://localhost:4173** for the showcase console, or **http://localhost:4173/app/login.html** for the mobile web app.

### Environment variables

Copy `.env.example` to `.env` (already created locally, never committed) and fill in the Supabase values from your project (**Project Settings → API**):

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `4173`) |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key used to read/write `dsid_*` tables. **Never** expose in the browser or commit it. `SUPABASE_SECRET_KEY` is also accepted. |
| `SUPABASE_STATE_ID` | Snapshot row id (default `primary`) |
| `DISABLE_SUPABASE` | Set to `1` to force the local JSON-file store (offline development) |
| `LOG_REQUESTS` | Set to `1` for request logging |

If Supabase is unreachable at start-up the server automatically falls back to the local file store (`server/data/db.json`) and reports `persistence.mode = "local-fallback"` in `/api/health`.

---

## 2. Demo accounts

| Role | Name | Sign in with | Password | Lands on |
| --- | --- | --- | --- | --- |
| **Student** | Aarav Sharma · AIT22CS042 | `dhanush.be01@gmail.com` or `AIT22CS042` | `dhanush@123456` | `/app/dashboard.html` |
| **Faculty / Verifier** | Dr. R. Iyer | `r.iyer@aurora.edu.in` or `faculty` | `faculty123` | `/app/scanner.html` |
| **Canteen Staff** | Mr. S. Pawar | `canteen@aurora.edu.in` or `canteen` | `canteen123` | `/app/canteen.html` |
| **Administrator** | Dr. Meera Nair | `admin@aurora.edu.in` or `admin` | `admin123` | `/app/admin.html` |

The login screen also has one-tap demo tiles for each role (`POST /api/auth/demo`).

---

## 3. What is included

### Student app (`/app/`)
- **Login** — credential sign-in, demo role tiles, password reveal, theme toggle.
- **Dashboard** — dynamic greeting, ink identity hero, four colour-coded module cards with live values (Digital ID, Bunk Manager, Document Vault, Cafe Ledger), at-risk alert, today's/next timetable preview, recent activity.
- **Digital ID** — aurora identity card, **live Ed25519-signed QR** (no raw personal data inside), countdown + TTL progress bar, auto-rotation, expired overlay, copy verification link, token inspector, profile edit (name/email/phone/photo).
- **Bunk Manager (Attendance)** — overall ring, per-subject bars and risk status, **bunk simulator** (skip N classes → projected %), subject editor (present/absent/counters), weekly **timetable marking** (Present / Absent / Cancelled / Clear, reversible), sync from vault marksheet.
- **Document Vault** — readiness tracker (have/total essentials), **APAAR card** (AES-256-GCM encrypted at rest, masked in UI, reveal of the full number for the student only, simulated DigiLocker consent link), drag-and-drop uploads (PDF/PNG/JPG ≤ 6 MB), signed 2-minute download URLs, delete.
- **Cafe Ledger** — balance hero, monthly purchases/payments/closing summary, timeline of entries, statement preview + PDF, pay in full or part (UPI / Cash / Campus Wallet / Card, simulated), receipts with PDF download.

### Staff consoles
- **Faculty / Verifier** (`scanner.html`) — camera QR scanner (`getUserMedia` + `BarcodeDetector` where available, manual paste fallback), one-tap **demo scenarios** (valid / expired / tampered / unknown subject), animated scan result, **verification certificate** with signature checks and document list, recent verifications, student lookup (limited fields).
- **Canteen Staff** (`canteen.html`) — POS with student search, item grid + cart, record purchase to ledger, collect full/partial payment, dues board with quick "collect", recent sales. **No attendance, documents or APAAR access.**
- **Administrator** (`admin.html`) — tabbed console (hash-routed): overview stats, students CRUD + reminders, subjects CRUD, canteen menu CRUD, users management, broadcast notice, settings (attendance threshold, QR TTL, year, semester, institution), **audit log explorer** with category/status/search filters, chain verification banner and CSV export, demo reset.

### Public / showcase
- **Verifier certificate** (`/app/verify.html?t=<token>`) — standalone, unauthenticated page that verifies the token signature and renders the signed certificate or a rejection (expired, bad signature, tampered, not registered…). Includes "what the verifier can see / never sees".
- **Showcase console** (`/`) — desktop landing page with the **Aurora Ledger** colour palette, role cards, live phone preview, flow diagram, security architecture and RBAC matrix.
- **404 page** for unknown `/app/*` paths.

### Colour grading — "Aurora Ledger"
- Extended palette: ink navy, teal, sky/cyan, amber (vault), rose (ledger), indigo (identity), mint (success), coral (danger), warm paper.
- Every module has its own accent hierarchy (`.tint-indigo`, `.tint-teal`, `.tint-amber`, `.tint-rose`, `.tint-mint`), tinted gradients, coloured shadows, grain overlays and glass surfaces.
- Two complete themes toggled via `data-theme`: **Daylight** and **Midnight** (`localStorage: dsid-theme`), inherited by the phone preview iframe.
- Self-hosted fonts (Wix Madefor Display, Instrument Sans, Source Code Pro, Material Symbols Outlined) — no CDN calls.

---

## 4. Architecture

```
Browser (static SPA-style pages, vanilla JS · window.DS)
   │  fetch /api/*  (HttpOnly session cookie dsid_sid)
   ▼
Node.js HTTP server  server/server.mjs   (zero dependencies, ESM)
   ├─ Auth / RBAC sessions, PBKDF2 passwords
   ├─ QR credentials  Ed25519 sign/verify (node:crypto)
   ├─ Attendance engine, ledger engine, vault, canteen, admin
   ├─ Hash-chained audit log (SHA-256)
   └─ server/lib/store.mjs ── write-through sync ──► Supabase Postgres
                                                        ├─ dsid_state (JSONB snapshot, RLS deny-all)
                                                        ├─ dsid_users / dsid_students / dsid_subjects
                                                        ├─ dsid_ledger_entries / dsid_receipts
                                                        ├─ dsid_documents / dsid_canteen_items
                                                        ├─ dsid_audit_logs / dsid_qr_tokens …
                                                        └─ rpc: dsid_sync_state(jsonb)
```

### Supabase persistence

The backend keeps an in-memory working copy for fast synchronous domain logic and persists **every write** to Supabase:

1. `saveDb()` writes the local cache (`server/data/db.json`) and schedules a debounced sync.
2. The sync calls one Postgres function, `public.dsid_sync_state(p_state jsonb)` (PostgREST RPC), which atomically
   - upserts the full state snapshot into `dsid_state` (service-role only, RLS enabled with **no** policies), and
   - rebuilds the normalised, queryable mirror tables `dsid_users`, `dsid_students`, `dsid_subjects`, `dsid_timetable_slots`, `dsid_documents`, `dsid_canteen_items`, `dsid_ledger_entries`, `dsid_receipts`, `dsid_notifications`, `dsid_notices`, `dsid_activity`, `dsid_audit_logs`, `dsid_qr_tokens`, `dsid_settings`.
3. On boot, `initStore()` loads the snapshot from Supabase (falling back to local seed + first push). Restarting the server therefore keeps all changes (payments, uploaded document metadata, attendance edits, users, audit chain, **and the Ed25519 signing keys** so previously issued QR tokens remain verifiable).

Connection details live only in the Node server (`.env`); the browser never talks to Supabase directly.

- Project ref: **`vbqfqxajvcbjsafpuvqw`** (`https://vbqfqxajvcbjsafpuvqw.supabase.co`)
- Migration: [`supabase/migrations/20261227000001_dsid_init.sql`](supabase/migrations/20261227000001_dsid_init.sql)
- Health: `GET /api/health` → `persistence: { driver: "supabase", mode: "supabase", projectRef, lastSyncAt, syncing, lastError, tables }`

> Uploaded document **files** are stored on the server's disk (`server/data/uploads/`) with metadata mirrored to Supabase — see [Deployment notes](#7-deployment-notes) for production guidance.

### Repository layout

```
public/
  index.html               showcase console (dark, marketing + live preview)
  app/
    login.html dashboard.html digital-id.html attendance.html
    documents.html ledger.html scanner.html canteen.html admin.html
    verify.html 404.html
    assets/css/  theme.css ui.css pages.css staff.css external.css fonts.css
    assets/js/   app.js (window.DS) + one script per page + vendor/qrcode.js
    assets/fonts/*.woff2
server/
  server.mjs               HTTP API + static file server
  lib/store.mjs            seed, persistence, domain helpers
  lib/credential.mjs       Ed25519 keys, 3-part signed token
  lib/supabase.mjs         Supabase REST adapter + sync queue
  lib/env.mjs              tiny .env loader
  lib/pdf.mjs              minimal PDF generator (receipts / statement / docs)
  data/                    runtime cache + uploads (git-ignored)
supabase/migrations/       SQL schema, RLS and dsid_sync_state RPC
scripts/smoke.mjs          API smoke-test suite (105 checks)
```

---

## 5. API reference

All endpoints return JSON; errors are `{ error: CODE, message }` with an appropriate status (400/401/403/404/409/410/413). Auth is a `HttpOnly; SameSite=Lax` session cookie.

### Public
| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | status, audit chain, persistence (Supabase) info |
| GET | `/api/public/institution` | institution profile |
| GET | `/api/id/public-key` | Ed25519 public key PEM, `kid`, fingerprint |
| GET | `/api/.well-known/jwks.json` | public JWK set |
| POST | `/api/verify-qr` (alias `/api/verify`) | verify a token; works with or without a session |

### Auth & profile
| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/auth/login` | `{identifier, password}` → user + redirect |
| POST | `/api/auth/demo` | `{role}` one-tap demo session |
| POST | `/api/auth/logout` | destroy session |
| GET | `/api/auth/session` | current session |
| GET / PUT | `/api/students/me` | profile + summary; edit name/email/phone/photo |
| GET | `/api/notifications`, `/api/activity` | notifications and activity feed |
| POST | `/api/notifications/read-all`, `/api/notifications/:id/read` | mark read |

### Digital ID / QR
| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/qr-token` (alias `/api/id/credential`) | issue short-lived signed token `{scenario?: valid\|expired\|unknown_subject}` |
| POST | `/api/verify-qr` | `{token}` → `{valid, reason, certificate?}` |

### Attendance (Bunk Manager)
| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/attendance/me` | subjects, overall, timetable, at-risk list |
| PATCH | `/api/attendance/subjects/:id` | `{attended, held}` |
| POST | `/api/attendance/subjects/:id/mark` | `{action: present\|absent\|cancelled}` |
| PATCH | `/api/attendance/timetable/:slotId` | `{status: present\|absent\|cancelled\|null}` (reversible) |
| POST | `/api/attendance/sync-from-documents` | sync subject list from marksheet doc |

### Document Vault & APAAR
| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/documents` | documents, readiness, APAAR (masked + full for student) |
| POST | `/api/documents` | `{files:[{name, category, dataBase64}]}` ≤ 6 files, ≤ 6 MB, PDF/PNG/JPG |
| DELETE | `/api/documents/:id` | remove document |
| POST | `/api/documents/:id/download` | issue signed URL valid 120 s |
| GET | `/api/documents/:id/file?exp&grant&sig` | stream file (HMAC-signed, 403 invalid / 410 expired) |
| POST | `/api/apaar/link` | `{consent:true}` simulated DigiLocker link |

### Cafe Ledger & payments
| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/ledger/me`, `/api/ledger/:studentId` | ledger for the student / authorised staff |
| GET | `/api/ledger/me/bill`, `/api/ledger/me/bill.pdf` | statement JSON / PDF |
| POST | `/api/payment` (alias `/api/ledger/pay`) | `{amount, method?, note?, studentId?}` full or partial |
| GET | `/api/receipts/:id/pdf` | payment receipt PDF |

### Canteen POS & lookup
| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/canteen/items` | menu (any signed-in role) |
| GET | `/api/students/lookup?q=` | student search (faculty/canteen/admin; canteen gets no attendance) |
| POST | `/api/purchase` | `{studentId, items:[{itemId, qty}]}` |
| GET | `/api/canteen/dues` | outstanding dues board |

### Admin (role `admin`)
| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/admin/dashboard` | stats, notices, recent audit, chain status |
| GET/POST/PUT/DELETE | `/api/admin/students[/:id]` | student CRUD; `POST /:id/remind` `{type:'dues'\|'attendance'}` |
| POST/PUT/DELETE | `/api/admin/subjects[/:id]` | subject CRUD (subjects + timetable slots) |
| POST/PUT/DELETE | `/api/admin/canteen/items[/:id]` | menu CRUD (price, category, availability) |
| GET/POST/DELETE | `/api/admin/users[/:id]` | staff accounts (PBKDF2 hashed) |
| GET | `/api/admin/logs?category=&status=&q=&limit=` | audit explorer |
| GET | `/api/admin/logs/export?…` | CSV export (UTF-8 BOM) |
| POST | `/api/admin/notice` | broadcast `{title, message}` |
| GET / PUT | `/api/admin/settings` | threshold, QR TTL, year, semester, institution |
| POST | `/api/demo/reset` | restore seeded demo state (any signed-in role) |

---

## 6. Security guardrails

| Guardrail | Implementation |
| --- | --- |
| **QR privacy** | QR encodes only `…/app/verify.html?t=<token>`. The token payload is `{v, iss, jti, iat, exp, nonce}` — **no name, roll number, APAAR or documents**. Identity is resolved server-side after signature verification. |
| **Signed credentials** | Real **Ed25519** (`EdDSA`) signatures over `base64url(header).base64url(payload)`; key id (`kid`) + fingerprint exposed via JWKS for offline verification. Tests verify with the public key. |
| **Short-lived + registry** | Tokens expire after `qrTtlSeconds` (default 120 s, admin-configurable 30–600 s). Every `jti` is registered server-side; expired, unknown, tampered and unregistered tokens are rejected with distinct reasons. |
| **APAAR protection** | AES-256-GCM encrypted at rest (`student.apaar.enc`); masked (`XXXX-XXXX-9012`) in UI, certificates, faculty view and audit logs. Only the student can reveal the full number in the vault. |
| **Passwords** | PBKDF2-SHA256, 120 000 iterations, per-user salt, constant-time comparison. Never returned by any API. |
| **Sessions & RBAC** | Random 192-bit session ids stored server-side, `HttpOnly; SameSite=Lax` cookie; every route enforces allowed roles. Canteen staff never receive attendance/documents; faculty never receive APAAR/documents/finances; students only their own records. |
| **Signed document URLs** | Downloads require a 120 s HMAC-SHA256 signed URL bound to document id, expiry and grantee; expired links return `410`, tampered signatures `403`. |
| **Tamper-evident audit** | Every login, scan (success **and** failure), document action, attendance edit, ledger change, admin CRUD and settings change is appended to a SHA-256 hash chain (`prev` → `hash`). `/api/health`, the admin banner and `verifyAuditChain()` recompute the chain. Logs mirror to `dsid_audit_logs` in Supabase. |
| **Upload limits** | PDF/PNG/JPG only, ≤ 6 MB each, ≤ 6 files per batch, safe stored filenames, `Content-Disposition: inline` with sanitised names. |
| **Input validation** | Length caps, enum checks, numeric bounds, email/phone/roll regexes, ownership checks and clear error codes on every mutating route. |
| **Transport** | Local demo is HTTP on `localhost`. In production terminate TLS (HTTPS) in front of the server — see below. |
| **Secrets** | Supabase service-role key, `.env` and `server/data/` are git-ignored. The browser bundle contains no secrets. |

---

## 7. Deployment & testing notes

### Running in production
1. **HTTPS is mandatory** for real use: browsers only allow camera access (`getUserMedia`) and secure cookies in a secure context. Put the Node server behind a TLS-terminating reverse proxy (Caddy, Nginx, Render/Railway/Fly.io) and set `Secure` on the session cookie (or run behind a proxy that forwards `X-Forwarded-Proto: https`).
2. **Secrets**: set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as environment variables on the host. Rotate the service-role key if it is ever exposed. Never commit `.env`.
3. **Supabase**: the `dsid_*` tables have RLS enabled with no policies and privileges revoked from `anon`/`authenticated`; only the server's service-role key can read/write them. Apply `supabase/migrations/20261227000001_dsid_init.sql` (already applied to project `vbqfqxajvcbjsafpuvqw`).
4. **Uploads**: the demo stores files on local disk. For multi-instance/serverless hosting, move `UPLOAD_DIR` to a persistent volume or a private Supabase Storage bucket and keep serving through the signed-URL endpoint.
5. **Camera scanning** needs `https://` (or `localhost`). When `BarcodeDetector` is unavailable the scanner gracefully falls back to manual token paste.
6. **Reset before a live demo**: Account sheet → *Reset demo data*, or `POST /api/demo/reset`.

### Testing
```bash
npm start                  # terminal 1 — server on :4173
npm test                   # terminal 2 — 105-check API smoke suite
```
The smoke suite exercises login/RBAC, QR issuing + verification with real public-key checks (valid, expired, tampered, unknown subject), attendance math, document upload/download/expiry, APAAR linking, payments, canteen, admin CRUD, audit chain and CSV export, then resets the demo data.

Manual checks worth trying:
- Digital ID → scan the QR with the faculty console (or open the verification link) → certificate renders; wait 2 minutes → **expired** rejection.
- Faculty console → demo scenario tiles → expired / tampered / unknown subject.
- Ledger → pay ₹20 (partial) → balance updates to ₹50, receipt downloadable as PDF.
- Vault → link APAAR (simulated DigiLocker) → full number only visible after pressing the eye.
- Admin → audit logs → filter, export CSV, verify the chain banner stays green after every action.

---

## 8. License

MIT — demo/educational project. DigiLocker, APAAR, UPI and payment gateway interactions are simulated and no real government or financial systems are contacted.
