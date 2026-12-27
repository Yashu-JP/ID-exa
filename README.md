# DIGITAL SMART ID

**One identity. Every campus moment.**

[![Live App](https://img.shields.io/badge/Live%20App-id--exa.vercel.app-4f46e5?style=for-the-badge&logo=vercel&logoColor=white)](https://id-exa.vercel.app)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2020-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Database](https://img.shields.io/badge/Supabase-Postgres-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](https://opensource.org/licenses/MIT)

A unified campus identity platform featuring an **Ed25519-signed QR Digital ID**, **Attendance / Bunk Manager**, **Document Vault with AES-256-GCM encrypted APAAR**, **Cafe Ledger & Bill QR verification**, **Faculty Scanner**, **Canteen POS**, and **Administrator Console**. Built with a **zero-dependency Node.js ESM backend**, a static multi-page frontend styled with the **Aurora Ledger** design system, **Supabase Postgres** persistence, and **Vercel serverless** deployment.

---

## Live Application

| Resource | URL |
| --- | --- |
| **Production App (Sign in / Sign up)** | **https://id-exa.vercel.app** |
| **Student Dashboard** | https://id-exa.vercel.app/app/dashboard.html |
| **Digital ID** | https://id-exa.vercel.app/app/digital-id.html |
| **Attendance / Bunk Manager** | https://id-exa.vercel.app/app/attendance.html |
| **Document Vault & APAAR** | https://id-exa.vercel.app/app/documents.html |
| **Cafe Ledger** | https://id-exa.vercel.app/app/ledger.html |
| **Faculty / Verifier Scanner** | https://id-exa.vercel.app/app/scanner.html |
| **Canteen POS** | https://id-exa.vercel.app/app/canteen.html |
| **Admin Console** | https://id-exa.vercel.app/app/admin.html |
| **Public Credential Verifier** | https://id-exa.vercel.app/app/verify.html |
| **API Health Check** | https://id-exa.vercel.app/api/health |
| **Public JWKS** | https://id-exa.vercel.app/api/.well-known/jwks.json |

> **Note:** DigiLocker, APAAR, UPI, and payment gateway actions are simulated cleanly for educational/demo use. Supabase Postgres persists all live application state.

---

## Table of Contents

1. [System Architecture](#1-system-architecture)
2. [Repository Structure](#2-repository-structure)
3. [Application Modules & Pages](#3-application-modules--pages)
4. [Quick Start (Local Development)](#4-quick-start-local-development)
5. [Environment Variables](#5-environment-variables)
6. [Supabase Persistence & Schema](#6-supabase-persistence--schema)
7. [API Reference](#7-api-reference)
8. [Security & Privacy Architecture](#8-security--privacy-architecture)
9. [Vercel Deployment & Routing](#9-vercel-deployment--routing)
10. [Testing](#10-testing)
11. [License](#11-license)

---

## 1. System Architecture

```mermaid
flowchart TB
    Browser["Browser Client\nStatic HTML + Vanilla JS (window.DS)\nDaylight & Midnight Themes"]
    Edge["Vercel Edge / Routing\nvercel.json (redirects, rewrites, headers)"]
    Entry["api/index.mjs\nServerless Handler"]
    Server["server/server.mjs\nZero-Dep HTTP Router · RBAC · Auth · API"]
    Store["server/lib/store.mjs\nIn-Memory State · Isolated Student Workspaces\nPBKDF2 · AES-256-GCM · SHA-256 Audit Chain"]
    Cred["server/lib/credential.mjs\nEd25519 QR & Bill Token Sign / Verify"]
    Pdf["server/lib/pdf.mjs\nReceipt, Statement & Document PDF Generator"]
    SupaAdapter["server/lib/supabase.mjs\nPostgREST RPC Sync Queue + Fallback"]
    Supabase["Supabase Postgres\ndsid_state + 14 Mirror Tables\nRPC: dsid_sync_state(jsonb)"]
    LocalDisk["Local Cache & Uploads\nserver/data/db.json (or /tmp on Vercel)"]

    Browser -->|"HTTPS /app/* & /api/*"| Edge
    Edge -->|"/app/*"| Browser
    Edge -->|"/api/*"| Entry
    Entry --> Server
    Server --> Store
    Server --> Cred
    Server --> Pdf
    Store --> LocalDisk
    Store --> SupaAdapter
    SupaAdapter -->|"Service-Role Only (RLS Deny-All)"| Supabase
```

### Request & Boot Lifecycle

1. **Cold Boot (`ensureBoot`)** — `server/server.mjs` initializes directories, calls `initPersistence()` to pull the latest state snapshot from Supabase Postgres (falling back to local `db.json` or seeding from environment variables if unavailable), and runs `ensureConfiguredAccounts()` to idempotently reconcile admin/student accounts and isolated cohort workspaces. If boot ever fails, `bootPromise` is reset and a structured JSON `500 BOOT_FAILED` is returned instead of poisoning the serverless instance.
2. **Authentication & Sessions** — Sessions use an `HttpOnly; SameSite=Lax` cookie (`dsid_sid`, `Secure` on Vercel) containing an HMAC-SHA256-signed stateless token (`v1.<payload>.<sig>`). This allows session continuity across serverless function instances while keeping server-side validation.
3. **Write-Through Persistence** — Every mutating call updates in-memory state, writes the local JSON cache atomically, and schedules a debounced sync to Supabase via `public.dsid_sync_state(p_state jsonb)`. On Vercel, `handleRequest()` flushes the sync before completing non-`GET` responses so writes are not lost when a lambda freezes.
4. **Multi-Student Workspace Isolation** — The primary student record lives at `db.student`; all additional signed-up/configured students receive isolated `workspace` objects inside `db.cohort[]` (independent attendance, timetable, documents, APAAR, notifications, activity, and ledger).

---

## 2. Repository Structure

```text
ID-exa/
├── api/
│   └── index.mjs                  # Vercel serverless entrypoint -> handleRequest()
├── public/
│   └── app/
│       ├── index.html             # Sign in / Student sign up / Email verification
│       ├── dashboard.html         # Student home dashboard
│       ├── digital-id.html        # Aurora ID card + Ed25519 QR generator
│       ├── attendance.html        # Bunk Manager + weekly timetable
│       ├── documents.html         # Document Vault + APAAR card
│       ├── ledger.html            # Cafe Ledger, bill QR, uploads & receipts
│       ├── scanner.html           # Faculty / Verifier QR scanner & demos
│       ├── canteen.html           # Canteen POS & dues board
│       ├── admin.html             # Admin console (CRUD, notices, settings, audit)
│       ├── verify.html            # Public standalone credential verifier
│       ├── 404.html               # Branded not-found page
│       └── assets/
│           ├── css/
│           │   ├── theme.css      # Aurora Ledger tokens (Daylight & Midnight)
│           │   ├── ui.css         # Shared components, sheets, toasts, buttons
│           │   ├── pages.css      # Student app screen styles
│           │   ├── staff.css      # Scanner, canteen POS & admin console styles
│           │   ├── external.css   # Public verifier & standalone views
│           │   └── fonts.css      # Self-hosted @font-face declarations
│           ├── fonts/             # Self-hosted woff2 fonts (no external CDN)
│           │   ├── instrument-sans-latin.woff2
│           │   ├── material-symbols-outlined.woff2
│           │   ├── source-code-pro-latin.woff2
│           │   └── wix-madefor-display-latin.woff2
│           └── js/
│               ├── app.js         # window.DS runtime (API client, theme, modals, toasts)
│               ├── login.js       # Sign in, sign up, password meter & email verify
│               ├── dashboard.js   # Student dashboard controller
│               ├── digital-id.js  # QR issuing, auto-rotation, countdown & inspector
│               ├── profile-editor.js # Profile editing & document-assisted extraction
│               ├── attendance.js  # Bunk simulator, subject editor & timetable marks
│               ├── documents.js   # Vault uploads, readiness, APAAR & signed downloads
│               ├── ledger.js      # Ledger timeline, bill QR, payments & PDF downloads
│               ├── scanner.js     # Camera/paste QR verification & demo scenarios
│               ├── canteen.js     # POS cart, purchase billing & dues collection
│               ├── admin.js       # Admin overview, settings, notices & audit explorer
│               ├── admin-crud.js  # Admin CRUD for students, subjects, items & users
│               ├── verify.js      # Public certificate verification renderer
│               └── vendor/
│                   └── qrcode.js  # Local QR code renderer
├── server/
│   ├── server.mjs                 # Complete HTTP API, static server & boot logic
│   ├── lib/
│   │   ├── env.mjs                # Zero-dependency .env loader
│   │   ├── store.mjs              # Seed, persistence, RBAC helpers, audit chain
│   │   ├── credential.mjs         # Ed25519 QR & bill token sign/verify
│   │   ├── supabase.mjs           # Supabase PostgREST RPC adapter & sync queue
│   │   └── pdf.mjs                # Zero-dependency PDF generator
│   └── data/                      # Local runtime cache & uploads (git-ignored)
├── supabase/
│   └── migrations/
│       └── 20261227000001_dsid_init.sql  # Tables, RLS policies & dsid_sync_state RPC
├── scripts/
│   └── smoke.mjs                  # Automated API smoke-test suite
├── .env.example                   # Environment variable template
├── package.json                   # Project scripts & metadata (Node >= 20)
└── vercel.json                    # Redirects, API/app rewrites & security headers
```

---

## 3. Application Modules & Pages

### Student App (`/app/*`)
- **Auth (`index.html`)** — Credential sign-in (email or roll number), student self-registration with password strength meter, and 6-digit email verification (Resend email mode or local verification code mode).
- **Dashboard (`dashboard.html`)** — Dynamic greeting, identity hero card, live metric tiles (Digital ID, Attendance, Document Vault, Cafe Ledger), at-risk alerts, timetable preview, and recent activity.
- **Digital ID (`digital-id.html`)** — Aurora identity card with live **Ed25519-signed QR** (no PII inside the token), TTL progress bar, auto-rotation, expired overlay, shareable verification URL, token inspector, and profile editor (including document-assisted profile extraction).
- **Attendance / Bunk Manager (`attendance.html`)** — Overall attendance ring, per-subject bars and status (`safe`, `watch`, `risk`, `critical`), bunk simulator, direct present/absent/cancelled counter controls, reversible weekly timetable marking, and marksheet sync.
- **Document Vault & APAAR (`documents.html`)** — Essential document readiness tracker, **APAAR ID** (AES-256-GCM encrypted at rest, masked by default, revealable by the student only, simulated DigiLocker link), batch uploads (PDF/PNG/JPG), short-lived HMAC-signed download URLs, and deletion.
- **Cafe Ledger (`ledger.html`)** — Running balance hero, monthly purchases/payments summary, transaction timeline, bill document upload & signed downloads, **bill QR generation & verification**, simulated payments (UPI / Cash / Campus Wallet / Card), and downloadable PDF statements/receipts.

### Staff Consoles
- **Faculty / Verifier (`scanner.html`)** — Camera QR scanner (`getUserMedia` + `BarcodeDetector` where supported) with manual token paste fallback, demo scenarios (`valid`, `expired`, `unknown_subject`), animated verification result certificate, recent scan history, and limited student lookup.
- **Canteen Staff (`canteen.html`)** — POS terminal with student search, menu item grid, cart, ledger purchase recording, full/partial payment collection, and dues board. No access to attendance, documents, or APAAR.
- **Administrator (`admin.html`)** — Hash-routed console with overview metrics, students CRUD + reminders, subjects CRUD, canteen menu CRUD, staff accounts management, broadcast notices, system settings (attendance threshold, QR TTL, academic year, semester, institution details), **audit log explorer** (filter, search, hash-chain integrity banner, UTF-8 CSV export), and demo reset.

### Public & System Pages
- **Public Verifier (`verify.html?t=<token>`)** — Unauthenticated verification view that validates token signature, expiry, and registry state, displaying the certificate or specific failure reason.
- **Not Found (`404.html`)** — Styled fallback for unknown `/app/*` paths.

### Design System — Aurora Ledger
- **Dual Themes:** Complete **Daylight** and **Midnight** modes (`data-theme`), persisted in `localStorage` under `dsid-theme`.
- **Module Colour Hierarchy:** Distinct accents per domain (indigo for identity, teal for attendance, amber for vault, rose for ledger, mint for success, coral for alerts).
- **Self-Hosted Typography:** Wix Madefor Display, Instrument Sans, Source Code Pro, and Material Symbols Outlined served locally from `/app/assets/fonts/`.

---

## 4. Quick Start (Local Development)

Requirements: **Node.js ≥ 20** (no `npm install` needed — zero runtime dependencies).

```bash
# 1. Configure environment variables
cp .env.example .env
# Edit .env with your ADMIN_EMAIL, ADMIN_PASSWORD, and Supabase credentials

# 2. Start the server
npm start
# Or with auto-reload during development:
npm run dev
```

Open **http://localhost:4173** — it redirects to `/app/index.html`.

---

## 5. Environment Variables

Configure these in `.env` for local runs and in **Vercel Project Settings → Environment Variables** for production/preview:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `4173` | Local HTTP server port |
| `ADMIN_EMAIL` | Yes (clean seed) | — | Initial administrator login email |
| `ADMIN_PASSWORD` | Yes (clean seed) | — | Initial administrator password |
| `ADMIN_NAME` | No | `Administrator` | Initial administrator display name |
| `STUDENT_EMAIL` | No | — | Optional configured student account ensured on boot |
| `STUDENT_PASSWORD` | No | — | Password for the configured student account |
| `STUDENT_NAME` | No | `Student` | Display name for the configured student account |
| `SUPABASE_URL` | For Postgres | project URL | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | For Postgres | — | Server-only service role key (`SUPABASE_SECRET_KEY` also accepted) |
| `SUPABASE_STATE_ID` | No | `primary` | Snapshot row ID in `dsid_state` |
| `DISABLE_SUPABASE` | No | `0` | Set to `1` to force local JSON storage (`server/data/db.json`) |
| `RESEND_API_KEY` | No | — | Optional Resend API key for real signup verification emails |
| `EMAIL_FROM` | No | `DIGITAL SMART ID <onboarding@resend.dev>` | Sender header when `RESEND_API_KEY` is set |
| `SESSION_SECRET` | No | derived from `docUrlKey` | Optional explicit HMAC secret for session cookies |
| `LOG_REQUESTS` | No | `0` | Set to `1` to log method, path, status, and latency |

> **Security:** Never commit `.env` or expose `SUPABASE_SERVICE_ROLE_KEY` to client-side code.

---

## 6. Supabase Persistence & Schema

Migration file: [`supabase/migrations/20261227000001_dsid_init.sql`](supabase/migrations/20261227000001_dsid_init.sql)

Every write mirrors through the transactional Postgres function **`public.dsid_sync_state(p_state jsonb)`**, which updates the encrypted state snapshot (`dsid_state`) and rebuilds the normalized read-model tables atomically:

| Table | Purpose |
| --- | --- |
| `dsid_state` | Full app state snapshot JSONB (encrypted APAAR, PBKDF2 hashes, Ed25519 keys) |
| `dsid_settings` | Institution & policy configuration |
| `dsid_users` | Auth accounts and roles |
| `dsid_students` | Primary and cohort student directory |
| `dsid_subjects` | Subject catalog and attendance counters |
| `dsid_timetable_slots` | Weekly timetable schedule & marks |
| `dsid_documents` | Uploaded document metadata |
| `dsid_canteen_items` | Canteen menu items & pricing |
| `dsid_ledger_entries` | Student debit/credit ledger entries |
| `dsid_receipts` | Issued payment receipts |
| `dsid_notifications` | Per-student/system notifications |
| `dsid_notices` | Admin broadcast notices |
| `dsid_activity` | Activity feed entries |
| `dsid_audit_logs` | SHA-256 hash-chained audit trail |
| `dsid_qr_tokens` | Issued QR credential registry |

All `dsid_*` tables enable Row Level Security (RLS) with no public policies and revoke privileges from `anon`/`authenticated`.

---

## 7. API Reference

All endpoints return JSON (except PDF/file streams and CSV exports). Errors follow `{ error: "CODE", message: "..." }`.

### Public & System
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service status, audit chain integrity, and Supabase persistence state |
| `GET` | `/api/public/institution` | Institution metadata, departments, and email verification mode |
| `GET` | `/api/id/public-key` | Ed25519 public key PEM, `kid`, and fingerprint |
| `GET` | `/api/.well-known/jwks.json` | Public JWK Set for external signature verification |
| `POST` | `/api/verify-qr` (alias `/api/verify`) | Verify a signed QR token (authenticated or public) |

### Authentication & Profile
| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/auth/login` | Sign in with `{ identifier, password }`; sets `dsid_sid` cookie |
| `POST` | `/api/auth/signup` | Register a new student account & issue 6-digit verification code |
| `POST` | `/api/auth/verify-email` | Verify student email with `{ email, code }` and start session |
| `POST` | `/api/auth/resend-verification` | Re-issue verification code (30s cooldown) |
| `POST` | `/api/auth/demo` | Disabled (`403 DEMO_DISABLED`) |
| `POST` | `/api/auth/logout` | Clear active session & cookie |
| `GET` | `/api/auth/session` | Inspect current authenticated user |
| `GET` / `PUT` | `/api/students/me` | Fetch or update the signed-in student's profile |
| `POST` | `/api/students/me/extract-profile` | Extract profile details from an uploaded document |
| `GET` | `/api/notifications` | List notifications |
| `POST` | `/api/notifications/read-all` | Mark all notifications as read |
| `POST` | `/api/notifications/:id/read` | Mark a single notification as read |
| `GET` | `/api/activity` | Recent activity feed |

### Digital ID & QR Credentials
| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/qr-token` (alias `/api/id/credential`) | Issue short-lived Ed25519-signed QR token |
| `POST` | `/api/verify-qr` (alias `/api/verify`) | Verify QR token signature, expiry, and registry entry |

### Attendance (Bunk Manager)
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/attendance/me` | Subjects, overall metrics, timetable, and at-risk flags |
| `PATCH` | `/api/attendance/subjects/:id` | Update attended/held counters |
| `POST` | `/api/attendance/subjects/:id/mark` | Mark `present`, `absent`, or `cancelled` |
| `PATCH` | `/api/attendance/timetable/:slotId` | Set/clear a timetable slot status |
| `POST` | `/api/attendance/sync-from-documents` | Sync subjects from vault marksheet |

### Document Vault & APAAR
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/documents` | List documents, essential readiness, and APAAR status |
| `POST` | `/api/documents` | Upload base64 documents (PDF/PNG/JPG) |
| `DELETE` | `/api/documents/:id` | Delete a document |
| `POST` | `/api/documents/:id/download` | Issue short-lived HMAC-signed download URL |
| `GET` | `/api/documents/:id/file` | Stream document after verifying signed query parameters |
| `POST` | `/api/apaar/link` | Simulated DigiLocker APAAR link (AES-256-GCM encrypted) |

### Cafe Ledger, Bill QR & Payments
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/ledger/me`, `/api/ledger/:studentId` | Fetch student ledger summary, entries, and receipts |
| `POST` | `/api/ledger/bill-qr` | Issue signed bill QR token |
| `POST` | `/api/ledger/bill-qr/verify` | Verify a bill QR token |
| `POST` | `/api/ledger/bills` | Upload/attach a bill document to a ledger entry |
| `POST` | `/api/ledger/bills/:entryId/download` | Issue signed URL for an attached bill file |
| `GET` | `/api/ledger/bills/:entryId/file` | Stream an attached bill file via signed URL |
| `GET` | `/api/ledger/me/bill` | Statement JSON |
| `GET` | `/api/ledger/me/bill.pdf` | Downloadable PDF statement |
| `POST` | `/api/payment` (alias `/api/ledger/pay`) | Record full or partial payment |
| `GET` | `/api/receipts/:id/pdf` | Downloadable PDF payment receipt |

### Canteen POS & Lookup
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/canteen/items` | List canteen menu items |
| `GET` | `/api/students/lookup` | Search students (role-scoped fields) |
| `POST` | `/api/purchase` | Record a POS purchase to a student ledger |
| `GET` | `/api/canteen/dues` | Outstanding dues board |

### Administrator (`admin` role only)
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/admin/dashboard` | KPIs, notices, recent audit logs, and chain status |
| `GET` / `POST` / `PUT` / `DELETE` | `/api/admin/students[/:id]` | Student CRUD |
| `POST` | `/api/admin/students/:id/remind` | Send dues or attendance reminder |
| `POST` / `PUT` / `DELETE` | `/api/admin/subjects[/:id]` | Subject CRUD |
| `POST` / `PUT` / `DELETE` | `/api/admin/canteen/items[/:id]` | Menu item CRUD |
| `GET` / `POST` / `DELETE` | `/api/admin/users[/:id]` | Manage staff/user accounts |
| `GET` | `/api/admin/logs` | Search/filter audit logs |
| `GET` | `/api/admin/logs/export` | Export audit logs as UTF-8 BOM CSV |
| `POST` | `/api/admin/notice` | Broadcast an announcement |
| `GET` / `PUT` | `/api/admin/settings` | Manage institution details, threshold, and QR TTL |
| `POST` | `/api/demo/reset` | Reset application state (signed-in users) |

---

## 8. Security & Privacy Architecture

| Control | Implementation |
| --- | --- |
| **Zero-PII QR Payloads** | QR codes contain only `.../app/verify.html?t=<token>`. The token carries `{ v, iss, jti, iat, exp, nonce }` — identity is resolved server-side after verification. |
| **Ed25519 Signing** | Real `EdDSA` signatures using `node:crypto`. Public key and `kid` are published at `/api/.well-known/jwks.json`. |
| **Short-Lived Credentials** | Configurable TTL (`30–600s`, default `120s`) with server-side `jti` registry checks. |
| **Encrypted APAAR** | AES-256-GCM encryption at rest; masked (`XXXX-XXXX-1234`) everywhere except explicit student reveal. |
| **Password Hashing** | PBKDF2-SHA256 (120,000 iterations), per-user random salt, constant-time `timingSafeEqual` verification. |
| **Stateless Signed Sessions** | HMAC-SHA256-signed `dsid_sid` cookies (`HttpOnly`, `SameSite=Lax`, `Secure` on Vercel) plus strict per-route RBAC. |
| **Signed File URLs** | Document and bill downloads use short-lived HMAC-SHA256 signed query strings (`403` invalid, `410` expired). |
| **Tamper-Evident Audit Chain** | SHA-256 hash chain (`prev` → `hash`) verified by `/api/health` and the Admin Console. |
| **Resilient Serverless Boot** | `ensureBoot()` clears failed promises and `handleRequest()` returns structured JSON `500 BOOT_FAILED` instead of unhandled crashes. |
| **Security Headers** | `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on `/api/*`. |

---

## 9. Vercel Deployment & Routing

The project is deployed on Vercel via `api/index.mjs` and `vercel.json`:

- **Production URL:** https://id-exa.vercel.app
- **Redirects:** `/` → `/app/index.html`, `/app` → `/app/index.html`, `/app/login` → `/app/index.html`, `/verify` → `/app/verify.html`
- **Rewrites:** `/api/(.*)` → `/api/index.mjs`, `/app/([a-zA-Z0-9-]+)` → `/app/$1.html`
- **Headers:** `no-store` / `nosniff` / `no-referrer` on `/api/*`, 24h cache on `/app/assets/fonts/*`

> **Production file uploads note:** Serverless `/tmp` storage is ephemeral. For long-term persistence of uploaded PDFs/images in production, move `UPLOAD_DIR` to persistent object storage (such as a private Supabase Storage bucket) while continuing to serve files through the signed-URL endpoints.

---

## 10. Testing

```bash
# Terminal 1
npm start

# Terminal 2
npm test   # runs scripts/smoke.mjs
```

---

## 11. License

MIT — educational and demonstration project. DigiLocker, APAAR, UPI, and payment gateway integrations are simulated.
