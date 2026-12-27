#!/usr/bin/env node
/* ------------------------------------------------------------------
   DIGITAL SMART ID — local simulation backend
   Zero-dependency Node.js HTTP server:
     • serves the color-graded mobile web app from /public
     • exposes a REST API under /api/* (RBAC, sessions, audit trail)
     • signs short-lived QR credentials with real Ed25519 keys
     • stores uploaded documents privately + issues signed URLs
   Run:  node server/server.mjs       →  http://localhost:4173
   ------------------------------------------------------------------ */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import {
  getDb, loadDb, saveDb, resetDb, DATA_DIR, UPLOAD_DIR,
  hashPassword, verifyPassword, encryptSecret, decryptSecret, audit, verifyAuditChain, activity, notify,
  nextSeq, slugId, categories, categoryLabel, DEPARTMENTS, ROLE_LABELS,
  attendancePayload, computeSubject, overall, ledgerSummary, liveLedgerPayload, liveBalance,
  cohortBalance, totalCanteenDues, belowThresholdCount, listStudents, getApaarPlain, apaarPublic, maskApaar,
  documentsPayload, placeholderDocumentBuffer, round2, DAY, HOUR, MIN,
  initPersistence, persistNow, refreshPersistenceIfRemote, ensureConfiguredAccounts, ensureCohortWorkspace,
  hashVerificationCode, verifyVerificationCode, emptyTimetable,
} from './lib/store.mjs';
import { signToken, verifyToken, signBillToken, verifyBillToken } from './lib/credential.mjs';
import { persistenceInfo, supabaseConfig, flushSync } from './lib/supabase.mjs';
import { makeSimplePdf } from './lib/pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const ROLE_HOME = {
  student: '/app/dashboard.html',
  faculty: '/app/scanner.html',
  canteen: '/app/canteen.html',
  admin: '/app/admin.html',
};

const ROLE_ROUTES = ROLE_HOME; // documented alias
const COOKIE = 'dsid_sid';
const SESSION_TTL = 7 * DAY;

/* ----------------------------- helpers ----------------------------- */

class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function send(res, status, data, headers = {}) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === 'string' ? data : JSON.stringify(data));
  res.writeHead(status, {
    'Content-Length': body.length,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendJson(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
}

function readBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function jsonBody(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    throw new ApiError(400, 'BAD_JSON', 'Request body must be valid JSON.');
  }
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function sessionCookie(sid, maxAgeSec) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `${COOKIE}=${sid}; HttpOnly; Path=/; SameSite=Lax${secure}; Max-Age=${maxAgeSec}`;
}

function sessionSecret(d) {
  return process.env.SESSION_SECRET || d?.secrets?.docUrlKey || 'dsid-local-session-secret';
}

function createSessionToken(userId) {
  const d = getDb();
  const iat = Date.now();
  const exp = iat + SESSION_TTL;
  const payload = Buffer.from(JSON.stringify({ uid: userId, iat, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret(d)).update(payload).digest('base64url');
  const sid = `v1.${payload}.${sig}`;
  d.sessions[sid] = { userId, createdAt: iat };
  return sid;
}

function verifySessionToken(sid, d) {
  if (!sid || !sid.startsWith('v1.')) return null;
  const parts = sid.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sig] = parts;
  const expected = crypto.createHmac('sha256', sessionSecret(d)).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || !payload.uid || !Number.isFinite(payload.exp) || Date.now() > payload.exp) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function getSession(req) {
  const d = getDb();
  const sid = parseCookies(req)[COOKIE];
  if (!sid) return null;
  const sess = d.sessions[sid];
  if (sess) {
    if (Date.now() - sess.createdAt > SESSION_TTL) {
      delete d.sessions[sid];
      saveDb();
      return null;
    }
    const user = d.users.find((u) => u.id === sess.userId);
    if (!user) return null;
    return { sid, user, sess };
  }
  const token = verifySessionToken(sid, d);
  if (!token) return null;
  const user = d.users.find((u) => u.id === token.uid);
  if (!user) return null;
  d.sessions[sid] = { userId: user.id, createdAt: token.iat || Date.now() };
  return { sid, user, sess: d.sessions[sid] };
}

function initialOf(name) {
  const words = String(name || '')
    .replace(/^(dr|mr|mrs|ms|prof|shri|smt)\.?\s+/i, '')
    .split(/\s+/)
    .filter(Boolean);
  return (words[0]?.[0] || 'U').toUpperCase() + (words[1]?.[0] || '').toUpperCase();
}

function userPublic(u) {
  return {
    id: u.id,
    role: u.role,
    roleLabel: ROLE_LABELS[u.role] || u.role,
    name: u.name,
    title: u.title || '',
    initials: initialOf(u.name),
    email: (u.identifiers || []).find((x) => x.includes('@')) || u.identifiers?.[0] || '',
    home: ROLE_HOME[u.role] || '/app/index.html',
    core: !!u.core,
    emailVerified: u.emailVerified !== false,
  };
}

function requireUser(ctxOrUser, roles = null) {
  // Accepts either the request context ({ user }) or a user object directly.
  const user = ctxOrUser && Object.prototype.hasOwnProperty.call(ctxOrUser, 'user') ? ctxOrUser.user : ctxOrUser;
  if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  if (roles && !roles.includes(user.role)) {
    throw new ApiError(403, 'FORBIDDEN', 'Your role does not have permission to perform this action.', { requiredRoles: roles });
  }
  return user;
}

function actor(user) {
  return { actor: user ? user.name : 'Public verifier', role: user ? user.role : 'public' };
}

function str(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}

function originOf(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function findUserByIdentifier(identifier) {
  const d = getDb();
  const q = String(identifier || '').trim().toLowerCase();
  if (!q) return null;
  return d.users.find((u) => (u.identifiers || []).some((id) => id.toLowerCase() === q)) || null;
}

function studentContextForUser(user) {
  const d = getDb();
  if (user && user.role === 'student' && (!d.student || user.id !== d.student.user_id)) {
    let c = d.cohort.find((s) => s.ownerUserId === user.id || s.id === user.studentId);
    if (c) {
      const ws = ensureCohortWorkspace(c, d);
      return {
        kind: 'cohort',
        id: c.id,
        name: c.name,
        roll: c.roll,
        ref: c,
        ws,
        subjects: ws.subjects,
        timetable: ws.timetable,
        documents: ws.documents,
        notifications: ws.notifications,
        activity: ws.activity,
        apaar: ws.apaar,
        ledger: c.ledger,
      };
    }
  }
  return {
    kind: 'live',
    id: d.student.id,
    name: d.student.name,
    roll: d.student.roll_number,
    ref: d.student,
    ws: d.student,
    subjects: d.attendance.subjects,
    timetable: d.timetable,
    documents: d.documents,
    notifications: d.notifications,
    activity: d.activity,
    apaar: d.student.apaar,
    ledger: d.ledger,
  };
}

function apaarViewFor(apaarObj) {
  const d = getDb();
  const a = apaarObj || { linked: false, enc: null, lastSyncedAt: null, provider: null };
  const plain = a.linked && a.enc ? decryptSecret(a.enc, d.secrets.apaarKey) : null;
  return {
    linked: !!a.linked,
    masked: plain ? maskApaar(plain) : 'XXXX-XXXX-XXXX',
    full: plain,
    lastSyncedAt: a.lastSyncedAt || null,
    provider: a.provider || null,
  };
}

function attendancePayloadFor(ctx) {
  const d = getDb();
  const T = d.settings.minAttendancePercent;
  const subjects = (ctx.subjects || []).map((s) => computeSubject(s, T));
  const ov = overall(ctx.subjects || [], T);
  if (ctx.kind === 'live') {
    return {
      degree: d.attendance.degree,
      semester: d.attendance.semester,
      threshold: T,
      syncedAt: d.attendance.syncedAt,
      syncedFrom: d.attendance.syncedFrom,
      subjects,
      overall: ov,
      timetable: d.timetable,
      atRisk: subjects.filter((s) => s.status === 'risk' || s.status === 'critical').map((s) => s.id),
    };
  }
  ctx.ref.attendancePct = ov.pct;
  return {
    degree: ctx.ws.degree || 'B.Tech',
    semester: ctx.ws.semester || d.settings.currentSemester,
    threshold: T,
    syncedAt: ctx.ws.syncedAt || null,
    syncedFrom: ctx.ws.syncedFrom || [],
    subjects,
    overall: ov,
    timetable: ctx.timetable,
    atRisk: subjects.filter((s) => s.status === 'risk' || s.status === 'critical').map((s) => s.id),
  };
}

function documentsPayloadFor(ctx) {
  const docs = [...(ctx.documents || [])].sort((a, b) => b.uploadedAt - a.uploadedAt);
  const essentials = categories.filter((c) => c.essential);
  const have = essentials.filter((c) => docs.some((doc) => doc.category === c.id)).length;
  const apaar = apaarViewFor(ctx.apaar);
  return {
    documents: docs.map((doc) => ({
      id: doc.id,
      name: doc.name,
      category: doc.category,
      category_label: categoryLabel(doc.category),
      size: doc.size,
      mime: doc.mime,
      uploadedAt: doc.uploadedAt,
      status: doc.status,
      source: doc.source,
    })),
    categories,
    readiness: {
      have,
      total: essentials.length,
      essentials: essentials.map((c) => ({
        id: c.id, label: c.short, icon: c.icon, have: docs.some((doc) => doc.category === c.id),
      })),
    },
    apaar,
  };
}

function pushNotificationFor(ctx, { title, body, tone = 'info', icon = 'notifications', kind = 'general' }) {
  if (ctx.kind === 'live') return notify({ title, body, tone, icon, kind });
  const entry = { id: slugId('ntf'), title, body, tone, icon, kind, at: Date.now(), read: false };
  ctx.notifications.unshift(entry);
  if (ctx.notifications.length > 60) ctx.notifications.length = 60;
  return entry;
}

function pushActivityFor(ctx, type, text, page = 'dashboard') {
  if (ctx.kind === 'live') return activity(type, text, page);
  const entry = { id: slugId('act'), type, text, page, at: Date.now() };
  ctx.activity.unshift(entry);
  if (ctx.activity.length > 40) ctx.activity.length = 40;
  return entry;
}

function findDocumentById(docId, user = null) {
  const d = getDb();
  const live = d.documents.find((x) => x.id === docId);
  if (live) return { doc: live, ctx: studentContextForUser(null), list: d.documents, ownerKind: 'live', ownerId: d.student.id };
  for (const c of d.cohort) {
    const ws = c.workspace;
    if (!ws || !Array.isArray(ws.documents)) continue;
    const hit = ws.documents.find((x) => x.id === docId);
    if (hit) {
      if (user && user.role === 'student' && c.ownerUserId !== user.id && c.id !== user.studentId) return null;
      return { doc: hit, ref: c, list: ws.documents, ownerKind: 'cohort', ownerId: c.id };
    }
  }
  return null;
}

function resolveStudent(idOrMe, user) {
  const d = getDb();
  if ((!idOrMe || idOrMe === 'me') && user && user.role === 'student') {
    const ctx = studentContextForUser(user);
    return { kind: ctx.kind, id: ctx.id, name: ctx.name, roll: ctx.roll, ref: ctx.ref };
  }
  let key = idOrMe;
  if (!key || key === 'me') key = user && user.role === 'student' ? d.student.id : null;
  if (!key) return null;
  if (key === d.student.id || key === 'me' || key === d.student.roll_number) {
    return { kind: 'live', id: d.student.id, name: d.student.name, roll: d.student.roll_number, ref: d.student };
  }
  const c = d.cohort.find((s) => s.id === key || s.roll === key);
  if (c) return { kind: 'cohort', id: c.id, name: c.name, roll: c.roll, ref: c };
  return null;
}

function cohortLedgerPayload(st) {
  const d = getDb();
  if (!st.ledger) st.ledger = { entries: [], receipts: [] };
  const summary = ledgerSummary(st.ledger, st.dues || 0);
  return { ...summary, cycle: d.ledger.cycle, student: { id: st.id, name: st.name, roll: st.roll } };
}

function ledgerPayloadForRef(target) {
  if (target.kind === 'live') return liveLedgerPayload();
  return cohortLedgerPayload(target.ref);
}

function ledgerBalanceForRef(target) {
  return target.kind === 'live' ? liveBalance() : cohortBalance(target.ref);
}

function ledgerObjForRef(target) {
  const d = getDb();
  if (target.kind === 'live') return d.ledger;
  if (!target.ref.ledger) target.ref.ledger = { entries: [], receipts: [] };
  return target.ref.ledger;
}

function studentLookupRow(target, includeAttendance = true) {
  if (target.kind === 'live') {
    const row = listStudents().find((s) => s.kind === 'live');
    if (!includeAttendance) delete row.attendancePct;
    return row;
  }
  const s = target.ref;
  const row = {
    id: s.id, kind: 'cohort', name: s.name, roll: s.roll, deptCode: s.deptCode, deptName: s.deptName,
    year: s.year, email: s.email, dues: cohortBalance(s),
  };
  if (includeAttendance) row.attendancePct = s.attendancePct;
  return row;
}

function formatInr(n) {
  return `₹${Number(n || 0).toFixed(2)}`;
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(ts) {
  return new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* ------------------------- attendance alerts ----------------------- */

function notifyAttendanceRisk(subj, prevSubj) {
  const d = getDb();
  const T = d.settings.minAttendancePercent;
  if (!(subj.status === 'risk' || subj.status === 'critical')) return;
  if (prevSubj && prevSubj.status === subj.status && prevSubj.need === subj.need) return;
  const already = d.notifications.some(
    (n) => n.kind === 'attendance' && !n.read && n.body.includes(subj.code) && n.body.includes(`next ${subj.need}`),
  );
  if (already) return;
  notify({
    title: 'Low attendance alert',
    body: `${subj.code} ${subj.name} is at ${subj.pct}% — attend the next ${subj.need} ${subj.need === 1 ? 'class' : 'classes'} to reach ${T}%.`,
    tone: subj.status === 'critical' ? 'danger' : 'warn',
    icon: 'warning',
    kind: 'attendance',
  });
}

/* --------------------------- QR / verify --------------------------- */

function issueCredential({ user, scenario = 'valid', req }) {
  const d = getDb();
  const ttl = Math.min(600, Math.max(30, Number(d.settings.qrTtlSeconds) || 120));
  const signed = signToken(d.keys, { ttlSec: ttl, scenario: scenario === 'expired' ? 'expired' : 'valid' });
  const stuCtx = studentContextForUser(user);
  const sub = scenario === 'unknown_subject' ? null : stuCtx.roll;
  d.credentials[signed.jti] = {
    jti: signed.jti,
    sub,
    scenario,
    iat: signed.payload.iat,
    exp: signed.payload.exp,
    issuedBy: user.id,
    createdAt: Date.now(),
  };
  // keep the registry small
  const keys = Object.keys(d.credentials);
  if (keys.length > 300) {
    keys.sort((a, b) => d.credentials[a].createdAt - d.credentials[b].createdAt);
    for (const k of keys.slice(0, keys.length - 300)) delete d.credentials[k];
  }
  saveDb();
  const origin = originOf(req);
  const verifyUrl = `${origin}/app/verify.html?t=${encodeURIComponent(signed.token)}`;
  return {
    token: signed.token,
    qrData: verifyUrl,
    verificationUrl: verifyUrl,
    alg: signed.header.alg,
    kid: signed.header.kid,
    jti: signed.jti,
    issuedAt: signed.issuedAt,
    expiresAt: signed.expiresAt,
    expiresIn: Math.max(0, Math.floor((signed.expiresAt - Date.now()) / 1000)),
    ttl: ttl,
    scenario,
  };
}

function verifyCredentialToken({ token, user, req }) {
  const d = getDb();
  const nowSec = Math.floor(Date.now() / 1000);
  const result = verifyToken(d.keys, String(token || ''), nowSec);
  const viewer = user
    ? { role: user.role, name: user.name, label: ROLE_LABELS[user.role] || user.role, authenticated: true }
    : { role: 'public', name: 'Public verifier', label: 'Public verifier', authenticated: false };

  let cred = null;
  let target = null;
  let reason = result.reason;
  let valid = false;

  if (result.signatureValid && result.payload && result.payload.jti) {
    cred = d.credentials[result.payload.jti] || null;
    if (!cred) {
      reason = 'UNKNOWN_TOKEN';
      result.expired = false;
    } else {
      // registry expiry is authoritative
      if (cred.exp <= nowSec) {
        reason = 'EXPIRED';
        result.expired = true;
      } else if (result.ok) {
        if (cred.sub === null || cred.scenario === 'unknown_subject') {
          reason = 'NOT_REGISTERED';
        } else {
          target = resolveStudent(cred.sub, null);
          if (!target) reason = 'NOT_REGISTERED';
          else valid = !result.expired;
        }
      }
    }
  }

  const messages = {
    MALFORMED: 'This token is malformed and could not be decoded.',
    UNSUPPORTED_ALG: 'The token uses an unsupported signature algorithm.',
    UNKNOWN_KEY: 'The signing key is not recognised by this institution.',
    BAD_SIGNATURE: 'Signature verification failed — the token has been altered or forged.',
    EXPIRED: 'This credential has expired. Ask the student to refresh their QR code.',
    NOT_YET_VALID: 'This credential is not valid yet. Check the device clock.',
    UNKNOWN_TOKEN: 'The token was not issued by this institution registry.',
    NOT_REGISTERED: 'No active student record matches this credential.',
  };

  const verifiedAt = Date.now();
  const response = {
    valid,
    reason: valid ? null : reason,
    message: valid ? 'Signature valid · credential active' : messages[reason] || 'Credential could not be verified.',
    verifiedAt,
    viewer,
  };

  if (valid && target) {
    const isLive = target.kind === 'live';
    const ws = isLive ? d.student : ensureCohortWorkspace(target.ref, d);
    const docsList = isLive ? d.documents : ws.documents;
    const docs = [...docsList]
      .filter((doc) => doc.status === 'verified')
      .sort((a, b) => b.uploadedAt - a.uploadedAt);
    const apaar = isLive ? apaarPublic() : apaarViewFor(ws.apaar);
    const parts = String(token).split('.');
    const sig = parts[2] || '';
    response.certificate = {
      credentialId: result.payload.jti,
      subject: {
        name: target.name,
        roll: target.roll,
        photo: ws.photo || null,
        initials: initialOf(target.name),
        department: isLive ? d.student.department_name : target.ref.deptName,
        departmentCode: isLive ? d.student.department_code : target.ref.deptCode,
        year: target.ref.year,
        degree: ws.degree || (isLive ? d.student.degree : 'B.Tech'),
        institution: d.institution.name,
        city: d.institution.city,
        status: 'Active student',
        validTill: ws.valid_till || (isLive ? d.student.valid_till : '31 May 2028'),
        bloodGroup: ws.blood_group || '',
      },
      documents: docs.map((doc) => ({
        name: doc.name, category: doc.category, category_label: categoryLabel(doc.category),
        status: doc.status, uploadedAt: doc.uploadedAt, source: doc.source,
      })),
      documentsVerified: docs.length,
      apaar: { linked: apaar.linked, masked: apaar.masked },
      signature: {
        alg: result.header.alg,
        kid: result.header.kid,
        fingerprint: d.keys.fingerprint,
        signaturePreview: sig ? `${sig.slice(0, 14)}…${sig.slice(-10)}` : '',
        checks: { signature: true, expiry: true, registry: true },
      },
      issuedAt: result.payload.iat * 1000,
      expiresAt: result.payload.exp * 1000,
      tokenPreview: `${parts[0].slice(0, 10)}…${parts[1].slice(0, 14)}…${sig.slice(0, 8)}…`,
    };
  } else if (result.payload && result.payload.exp) {
    response.tokenTimes = { issuedAt: result.payload.iat * 1000, expiresAt: result.payload.exp * 1000 };
  }
  if (result.payload && (reason === 'EXPIRED' || reason === 'NOT_REGISTERED')) {
    // show only the non-sensitive metadata needed to explain the failure
    response.signatureValid = !!result.signatureValid;
  }

  // audit every scan attempt (success and failure)
  let detail;
  if (valid && target) detail = `Credential verified for ${target.roll} · signature valid · ${response.certificate.documentsVerified} documents`;
  else if (reason === 'EXPIRED') detail = 'Credential rejected · token expired';
  else if (reason === 'BAD_SIGNATURE') detail = 'Credential rejected · signature mismatch (possible tampering)';
  else if (reason === 'NOT_REGISTERED') detail = 'Credential rejected · no matching student record';
  else detail = `Credential rejected · ${reason}`;
  audit('id.verify', detail, { ...actor(user), status: valid ? 'ok' : 'warn' });
  if (valid && target && (!user || user.role !== 'student')) {
    const tCtx = target.kind === 'live' ? studentContextForUser(null) : { kind: 'cohort', notifications: ensureCohortWorkspace(target.ref, d).notifications, activity: ensureCohortWorkspace(target.ref, d).activity };
    pushActivityFor(tCtx, 'id', 'Digital credential verified by staff');
    pushNotificationFor(tCtx, {
      title: 'Digital ID verified',
      body: `Your credential was verified by ${user ? user.name : 'a public verifier'} at ${fmtDateTime(verifiedAt)}.`,
      tone: 'success', icon: 'verified_user', kind: 'id',
    });
  }
  saveDb();
  return response;
}

/* --------------------------- ledger helpers ------------------------ */

function addPayment({ target, amount, method, note, req }) {
  const d = getDb();
  const before = ledgerBalanceForRef(target);
  const amt = round2(Number(amount));
  if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'INVALID_AMOUNT', 'Enter a payment amount greater than zero.');
  if (amt > before + 0.001) throw new ApiError(400, 'AMOUNT_EXCEEDS_DUE', `Payment cannot exceed the outstanding balance of ${formatInr(before)}.`);
  const allowed = ['UPI', 'Cash', 'Campus Wallet', 'Card'];
  const payMethod = allowed.includes(method) ? method : 'UPI';
  const led = ledgerObjForRef(target);
  const now = Date.now();
  const rcptId = slugId('rcpt');
  const number = `RCPT-${String(nextSeq('receipt', 42)).padStart(4, '0')}`;
  const newBalance = round2(Math.max(0, before - amt));
  const ref = `${payMethod.toUpperCase().slice(0, 3)}/${String(Math.floor(1000 + Math.random() * 9000))}/${target.roll.slice(-4)}`;
  const entry = {
    id: slugId('led'), type: 'credit', title: `${payMethod} Payment`,
    detail: str(note, 90) || 'Allocated to outstanding dues', amount: amt, at: now,
    method: payMethod, ref, icon: 'payments', receiptId: rcptId,
  };
  const receipt = {
    id: rcptId, number, kind: 'payment', amount: amt, method: payMethod, at: now, ref,
    note: str(note, 120) || 'Allocated to outstanding dues', balanceAfter: newBalance,
    cycleLabel: d.ledger.cycle.label, studentName: target.name, studentRoll: target.roll,
  };
  led.entries.push(entry);
  led.receipts.push(receipt);
  if (target.kind === 'live') {
    activity('ledger', `Payment of ${formatInr(amt)} recorded via ${payMethod}`);
    notify({
      title: 'Payment received',
      body: `${formatInr(amt)} paid via ${payMethod}. Receipt ${number}. Outstanding balance ${formatInr(newBalance)}.`,
      tone: 'success', icon: 'task_alt', kind: 'ledger',
    });
  }
  saveDb();
  return { entry, receipt, newBalance };
}

/* ----------------------------- router ------------------------------ */

const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:([A-Za-z0-9_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ method, regex, keys, handler });
}

/* ---- health & public ---- */

route('GET', '/api/health', ({ res }) => {
  const d = getDb();
  sendJson(res, 200, {
    ok: true, app: 'digital-smart-id', mode: 'local-simulation', version: d.meta.version,
    time: Date.now(), seededAt: d.meta.seededAt,
    roles: Object.keys(ROLE_HOME), auditChain: verifyAuditChain().ok,
    persistence: persistenceInfo(),
  });
});

route('GET', '/api/public/institution', ({ res }) => {
  const d = getDb();
  sendJson(res, 200, {
    name: d.institution.name, short: d.institution.short, city: d.institution.city, motto: d.institution.motto,
    academicYear: d.settings.academicYear, semester: d.settings.currentSemester,
    threshold: d.settings.minAttendancePercent,
    departments: DEPARTMENTS,
    emailVerificationMode: process.env.RESEND_API_KEY ? 'email' : 'local',
    demoAccounts: [],
  });
});

route('GET', '/api/id/public-key', ({ res }) => {
  const d = getDb();
  sendJson(res, 200, { alg: 'EdDSA', kty: 'OKP', crv: 'Ed25519', kid: d.keys.kid, fingerprint: d.keys.fingerprint, publicKeyPem: d.keys.publicKeyPem });
});

route('GET', '/api/.well-known/jwks.json', ({ res }) => {
  const d = getDb();
  const jwk = crypto.createPublicKey(d.keys.publicKeyPem).export({ format: 'jwk' });
  sendJson(res, 200, { keys: [{ ...jwk, kid: d.keys.kid, alg: 'EdDSA', use: 'sig' }] });
});

/* ---- auth ---- */

route('POST', '/api/auth/login', async (ctx) => {
  const { req, res } = ctx;
  const body = await jsonBody(req);
  const identifier = str(body.identifier, 120);
  const password = String(body.password || '');
  const d = getDb();
  const user = findUserByIdentifier(identifier);
  if (!user || !verifyPassword(password, user.password)) {
    audit('auth.login', `Failed sign-in attempt for "${identifier || '(empty)'}"`, { actor: identifier || 'Unknown', role: 'public', status: 'deny' });
    saveDb();
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
  }
  if (user.emailVerified === false) {
    const email = (user.identifiers || []).find((x) => x.includes('@')) || '';
    throw new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address before signing in.', { email });
  }
  const sid = createSessionToken(user.id);
  audit('auth.login', `Signed in as ${ROLE_LABELS[user.role]}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, user: userPublic(user), redirectUrl: ROLE_HOME[user.role] }, { 'Set-Cookie': sessionCookie(sid, SESSION_TTL / 1000) });
});

/* ---- student sign-up & email verification ---- */

const VERIFY_TTL = 15 * MIN;
const RESEND_COOLDOWN = 30 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

async function sendVerificationEmail(toEmail, name, code) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.EMAIL_FROM || 'DIGITAL SMART ID <onboarding@resend.dev>').trim();
  if (!apiKey) return { sent: false, mode: 'local' };
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject: `${code} is your DIGITAL SMART ID verification code`,
      html: `<div style="font-family:sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px">
        <h2 style="margin:0 0 8px;color:#0B1830">Verify your student account</h2>
        <p style="color:#475569;margin:0 0 18px">Hi ${name}, enter this 6-digit code in DIGITAL SMART ID to verify your email:</p>
        <div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#4f46e5;background:#eef2ff;padding:16px;text-align:center;border-radius:10px">${code}</div>
        <p style="color:#64748b;font-size:12px;margin:16px 0 0">This code expires in 15 minutes. If you did not sign up, you can ignore this email.</p>
      </div>`,
    }),
  });
  if (!resp.ok) {
    console.warn('[email] Resend returned status', resp.status);
    return { sent: false, mode: 'local' };
  }
  return { sent: true, mode: 'email' };
}

function issueEmailCode(user) {
  const code = String(crypto.randomInt(100000, 1000000));
  user.verification = {
    ...hashVerificationCode(code),
    expiresAt: Date.now() + VERIFY_TTL,
    sentAt: Date.now(),
    attempts: 0,
  };
  return code;
}

async function sendPasswordResetEmail(toEmail, name, code) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.EMAIL_FROM || 'DIGITAL SMART ID <onboarding@resend.dev>').trim();
  if (!apiKey) return { sent: false, mode: 'local' };
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject: `${code} is your DIGITAL SMART ID password reset code`,
      html: `<div style="font-family:sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px">
        <h2 style="margin:0 0 8px;color:#0B1830">Reset your password</h2>
        <p style="color:#475569;margin:0 0 18px">Hi ${name}, enter this 6-digit code in DIGITAL SMART ID to reset your password and sign in:</p>
        <div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#4f46e5;background:#eef2ff;padding:16px;text-align:center;border-radius:10px">${code}</div>
        <p style="color:#64748b;font-size:12px;margin:16px 0 0">This code expires in 15 minutes. If you did not request a password reset, you can ignore this email.</p>
      </div>`,
    }),
  });
  if (!resp.ok) {
    console.warn('[email] Resend returned status', resp.status);
    return { sent: false, mode: 'local' };
  }
  return { sent: true, mode: 'email' };
}

function issuePasswordResetCode(user) {
  const code = String(crypto.randomInt(100000, 1000000));
  user.passwordReset = {
    ...hashVerificationCode(code),
    expiresAt: Date.now() + VERIFY_TTL,
    sentAt: Date.now(),
    attempts: 0,
  };
  return code;
}

route('POST', '/api/auth/signup', async ({ req, res }) => {
  const body = await jsonBody(req);
  const d = getDb();
  const name = str(body.name, 60);
  const email = str(body.email, 120).toLowerCase();
  const rollRaw = str(body.roll, 24).toUpperCase();
  const deptCode = str(body.deptCode || 'CSE', 12).toUpperCase();
  const year = ['First Year', 'Second Year', 'Third Year', 'Fourth Year'].includes(body.year) ? body.year : 'First Year';
  const password = String(body.password || '');
  const confirmPassword = body.confirmPassword !== undefined ? String(body.confirmPassword) : password;

  if (name.length < 2) throw new ApiError(400, 'INVALID_NAME', 'Enter your full name (at least 2 characters).');
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new ApiError(400, 'INVALID_EMAIL', 'Enter a valid email address (for example, name@college.edu).');
  }
  if (password.length < 8) throw new ApiError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters long.');
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new ApiError(400, 'WEAK_PASSWORD', 'Password must include both letters and numbers.');
  }
  if (password !== confirmPassword) throw new ApiError(400, 'PASSWORD_MISMATCH', 'Passwords do not match.');
  if (rollRaw && !/^[A-Z0-9]{4,20}$/.test(rollRaw)) {
    throw new ApiError(400, 'INVALID_ROLL', 'Roll number must be 4–20 letters or digits.');
  }
  if (d.users.some((u) => (u.identifiers || []).some((id) => id.toLowerCase() === email))) {
    throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists. Try signing in instead.');
  }
  const roll = rollRaw || `STU${String(nextSeq('student', 100)).padStart(3, '0')}`;
  if (listStudents().some((s) => s.roll.toUpperCase() === roll)) {
    throw new ApiError(409, 'ROLL_EXISTS', 'A student with this roll number is already registered.');
  }
  const dept = DEPARTMENTS.find((x) => x.code === deptCode) || DEPARTMENTS[0];
  const userId = slugId('u');
  const stuId = `coh_${nextSeq('student', 1)}`;
  const newUser = {
    id: userId,
    role: 'student',
    name,
    title: `Student · ${dept.code}, ${year}`,
    identifiers: [email, roll.toLowerCase()],
    password: hashPassword(password),
    emailVerified: false,
    studentId: stuId,
    core: false,
    createdAt: Date.now(),
  };
  const code = issueEmailCode(newUser);
  d.users.push(newUser);
  d.cohort.push({
    id: stuId,
    ownerUserId: userId,
    name,
    roll,
    deptCode: dept.code,
    deptName: dept.name,
    year,
    email,
    attendancePct: 0,
    dues: 0,
    openingDues: 0,
    joinedAt: Date.now(),
    ledger: { entries: [], receipts: [] },
    workspace: {
      phone: '',
      photo: null,
      blood_group: '',
      degree: 'B.Tech',
      semester: d.settings.currentSemester || 'Semester I',
      valid_till: '31 May 2028',
      issued_on: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
      subjects: [],
      timetable: emptyTimetable(),
      documents: [],
      notifications: [],
      activity: [],
      apaar: { linked: false, enc: null, lastSyncedAt: null, provider: null },
    },
  });
  audit('auth.signup', `New student registered · ${name} (${roll}) · awaiting email verification`, { actor: name, role: 'student', status: 'ok' });
  saveDb();
  let delivery = { sent: false, mode: 'local' };
  try { delivery = await sendVerificationEmail(email, name, code); } catch (_) { /* fallback to local */ }
  sendJson(res, 201, {
    ok: true,
    verificationRequired: true,
    email,
    roll,
    deliveryMode: delivery.mode,
    devCode: delivery.mode === 'local' ? code : undefined,
    expiresInSeconds: Math.floor(VERIFY_TTL / 1000),
    message: delivery.mode === 'email'
      ? `We sent a 6-digit verification code to ${email}.`
      : 'Account created. Enter the 6-digit verification code below to activate your email.',
  });
});

route('POST', '/api/auth/verify-email', async ({ req, res }) => {
  const body = await jsonBody(req);
  const email = str(body.email, 120).toLowerCase();
  const code = str(body.code, 12).replace(/\D/g, '');
  const d = getDb();
  const user = d.users.find((u) => (u.identifiers || []).some((id) => id.toLowerCase() === email));
  if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'No account found for that email address.');
  if (user.emailVerified !== false) {
    const sid = createSessionToken(user.id);
    saveDb();
    sendJson(res, 200, { ok: true, alreadyVerified: true, user: userPublic(user), redirectUrl: ROLE_HOME[user.role] }, { 'Set-Cookie': sessionCookie(sid, SESSION_TTL / 1000) });
    return;
  }
  const v = user.verification;
  if (!v || !v.hash) throw new ApiError(400, 'NO_CODE', 'No active verification code. Request a new code.');
  if (Date.now() > v.expiresAt) throw new ApiError(410, 'CODE_EXPIRED', 'This verification code has expired. Click Resend code to get a new one.');
  if (v.attempts >= MAX_VERIFY_ATTEMPTS) {
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Request a fresh verification code.');
  }
  if (!verifyVerificationCode(code, v)) {
    v.attempts = (v.attempts || 0) + 1;
    saveDb();
    const left = Math.max(0, MAX_VERIFY_ATTEMPTS - v.attempts);
    throw new ApiError(400, 'INVALID_CODE', left > 0 ? `Incorrect code. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.` : 'Too many incorrect attempts. Request a fresh code.');
  }
  user.emailVerified = true;
  delete user.verification;
  const sid = createSessionToken(user.id);
  audit('auth.email_verified', `Email verified for ${email}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, user: userPublic(user), redirectUrl: ROLE_HOME[user.role] }, { 'Set-Cookie': sessionCookie(sid, SESSION_TTL / 1000) });
});

route('POST', '/api/auth/resend-verification', async ({ req, res }) => {
  const body = await jsonBody(req);
  const email = str(body.email, 120).toLowerCase();
  const d = getDb();
  const user = d.users.find((u) => (u.identifiers || []).some((id) => id.toLowerCase() === email));
  if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'No account found for that email address.');
  if (user.emailVerified !== false) {
    sendJson(res, 200, { ok: true, alreadyVerified: true, message: 'This email is already verified. You can sign in now.' });
    return;
  }
  const last = user.verification?.sentAt || 0;
  const waitMs = RESEND_COOLDOWN - (Date.now() - last);
  if (waitMs > 0) {
    throw new ApiError(429, 'COOLDOWN', `Please wait ${Math.ceil(waitMs / 1000)}s before requesting another code.`);
  }
  const code = issueEmailCode(user);
  saveDb();
  let delivery = { sent: false, mode: 'local' };
  try { delivery = await sendVerificationEmail(email, user.name, code); } catch (_) { /* fallback */ }
  sendJson(res, 200, {
    ok: true,
    deliveryMode: delivery.mode,
    devCode: delivery.mode === 'local' ? code : undefined,
    expiresInSeconds: Math.floor(VERIFY_TTL / 1000),
    message: delivery.mode === 'email' ? `A new code was sent to ${email}.` : 'A fresh verification code has been generated.',
  });
});

route('POST', '/api/auth/forgot-password', async ({ req, res }) => {
  const body = await jsonBody(req);
  const identifier = str(body.email || body.identifier, 120);
  if (!identifier) throw new ApiError(400, 'INVALID_EMAIL', 'Enter your registered email address or roll number.');
  const user = findUserByIdentifier(identifier);
  if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'No account found for that email address or roll number.');
  const email = (user.identifiers || []).find((x) => x.includes('@')) || identifier.toLowerCase();
  const last = user.passwordReset?.sentAt || 0;
  const waitMs = RESEND_COOLDOWN - (Date.now() - last);
  if (waitMs > 0) {
    throw new ApiError(429, 'COOLDOWN', `Please wait ${Math.ceil(waitMs / 1000)}s before requesting another reset code.`);
  }
  const code = issuePasswordResetCode(user);
  audit('auth.password_reset_requested', `Password reset code issued for ${email}`, { actor: user.name, role: user.role, status: 'ok' });
  saveDb();
  let delivery = { sent: false, mode: 'local' };
  try { delivery = await sendPasswordResetEmail(email, user.name, code); } catch (_) { /* fallback to local */ }
  sendJson(res, 200, {
    ok: true,
    email,
    deliveryMode: delivery.mode,
    devCode: delivery.mode === 'local' ? code : undefined,
    expiresInSeconds: Math.floor(VERIFY_TTL / 1000),
    message: delivery.mode === 'email'
      ? `We sent a 6-digit password reset code to ${email}.`
      : 'Enter the 6-digit reset code below and choose a new password.',
  });
});

route('POST', '/api/auth/reset-password', async ({ req, res }) => {
  const body = await jsonBody(req);
  const identifier = str(body.email || body.identifier, 120);
  const code = str(body.code, 12).replace(/\D/g, '');
  const newPassword = String(body.newPassword || body.password || '');
  const confirmPassword = body.confirmPassword !== undefined ? String(body.confirmPassword) : newPassword;
  if (!identifier) throw new ApiError(400, 'INVALID_EMAIL', 'Enter your registered email address or roll number.');
  if (code.length !== 6) throw new ApiError(400, 'INVALID_CODE', 'Enter the 6-digit reset code.');
  if (newPassword.length < 8) throw new ApiError(400, 'WEAK_PASSWORD', 'New password must be at least 8 characters long.');
  if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
    throw new ApiError(400, 'WEAK_PASSWORD', 'New password must include both letters and numbers.');
  }
  if (newPassword !== confirmPassword) throw new ApiError(400, 'PASSWORD_MISMATCH', 'Passwords do not match.');
  const user = findUserByIdentifier(identifier);
  if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'No account found for that email address or roll number.');
  const pr = user.passwordReset;
  if (!pr || !pr.hash) throw new ApiError(400, 'NO_CODE', 'No active password reset code. Request a new code.');
  if (Date.now() > pr.expiresAt) throw new ApiError(410, 'CODE_EXPIRED', 'This reset code has expired. Click Resend code to get a new one.');
  if (pr.attempts >= MAX_VERIFY_ATTEMPTS) {
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Request a fresh reset code.');
  }
  if (!verifyVerificationCode(code, pr)) {
    pr.attempts = (pr.attempts || 0) + 1;
    saveDb();
    const left = Math.max(0, MAX_VERIFY_ATTEMPTS - pr.attempts);
    throw new ApiError(400, 'INVALID_CODE', left > 0 ? `Incorrect code. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.` : 'Too many incorrect attempts. Request a fresh code.');
  }
  user.password = hashPassword(newPassword);
  delete user.passwordReset;
  if (user.emailVerified === false) {
    user.emailVerified = true;
    delete user.verification;
  }
  const sid = createSessionToken(user.id);
  audit('auth.password_reset', `Password reset completed and signed in`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, user: userPublic(user), redirectUrl: ROLE_HOME[user.role] }, { 'Set-Cookie': sessionCookie(sid, SESSION_TTL / 1000) });
});

route('POST', '/api/auth/demo', async () => {
  throw new ApiError(403, 'DEMO_DISABLED', 'Demo sign-in is disabled. Sign in with your administrator account.');
});

route('POST', '/api/auth/logout', ({ req, res, sid, user }) => {
  const d = getDb();
  if (sid) delete d.sessions[sid];
  if (user) audit('auth.logout', 'Signed out', actor(user));
  saveDb();
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
});

route('GET', '/api/auth/session', ({ res, user }) => {
  sendJson(res, 200, { authenticated: !!user, user: user ? userPublic(user) : null });
});

/* ---- student profile / notifications / activity ---- */

function mePayload(user) {
  const d = getDb();
  const ctx = studentContextForUser(user);
  const att = attendancePayloadFor(ctx);
  const docs = documentsPayloadFor(ctx);
  const apaar = apaarViewFor(ctx.apaar);
  if (ctx.kind === 'cohort') {
    const c = ctx.ref;
    const ws = ctx.ws;
    return {
      profile: {
        id: c.id, name: c.name, roll_number: c.roll, year: c.year,
        semester: ws.semester || d.settings.currentSemester, degree: ws.degree || 'B.Tech',
        department_code: c.deptCode, department_name: c.deptName,
        institution: ws.institution || d.institution.name, email: c.email,
        phone: ws.phone || '', photo: ws.photo || null, initials: initialOf(c.name),
        blood_group: ws.blood_group || '', valid_till: ws.valid_till || '31 May 2028', issued_on: ws.issued_on || '',
        mentor: ws.mentor || '', dob: ws.dob || '', gender: ws.gender || '',
        address: ws.address || '', guardian_name: ws.guardian_name || '', guardian_phone: ws.guardian_phone || '',
        bio: ws.bio || '',
        apaar: { linked: apaar.linked, masked: apaar.masked, full: apaar.full, lastSyncedAt: apaar.lastSyncedAt, provider: apaar.provider },
      },
      summary: {
        attendancePct: att.overall.pct, attended: att.overall.attended, held: att.overall.held,
        safeBunks: att.overall.safe, threshold: att.threshold,
        dues: Math.max(0, cohortBalance(c)), docsCount: docs.documents.length,
        readiness: docs.readiness,
        idStatus: 'Active',
        unread: ctx.notifications.filter((n) => !n.read).length,
        atRiskSubject: att.subjects.find((s) => s.status === 'critical' || s.status === 'risk') || null,
      },
    };
  }
  return {
    profile: {
      id: d.student.id, name: d.student.name, roll_number: d.student.roll_number, year: d.student.year,
      semester: d.student.semester, degree: d.student.degree, department_code: d.student.department_code,
      department_name: d.student.department_name, institution: d.student.institution || d.institution.name, email: d.student.email,
      phone: d.student.phone, photo: d.student.photo || null, initials: initialOf(d.student.name),
      blood_group: d.student.blood_group, valid_till: d.student.valid_till, issued_on: d.student.issued_on,
      mentor: d.student.mentor || '', dob: d.student.dob || '', gender: d.student.gender || '',
      address: d.student.address || '', guardian_name: d.student.guardian_name || '', guardian_phone: d.student.guardian_phone || '',
      bio: d.student.bio || '',
      apaar: { linked: apaar.linked, masked: apaar.masked, full: apaar.full, lastSyncedAt: apaar.lastSyncedAt, provider: apaar.provider },
    },
    summary: {
      attendancePct: att.overall.pct, attended: att.overall.attended, held: att.overall.held,
      safeBunks: att.overall.safe, threshold: att.threshold,
      dues: Math.max(0, liveBalance()), docsCount: docs.documents.length,
      readiness: docs.readiness, idStatus: 'Active', unread: d.notifications.filter((n) => !n.read).length,
      atRiskSubject: att.subjects.find((s) => s.status === 'critical' || s.status === 'risk') || null,
    },
  };
}

route('GET', '/api/students/me', ({ res, user }) => {
  requireUser(user, ['student', 'admin', 'faculty']);
  sendJson(res, 200, mePayload(user));
});

route('PUT', '/api/students/me', async ({ req, res, user }) => {
  requireUser(user, ['student']);
  const body = await jsonBody(req);
  const d = getDb();
  const ctx = studentContextForUser(user);
  const next = {};
  if (body.name !== undefined) {
    const name = str(body.name, 60);
    if (name.length < 2) throw new ApiError(400, 'INVALID_NAME', 'Name must be at least 2 characters.');
    next.name = name;
  }
  if (body.email !== undefined) {
    const email = str(body.email, 120).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
    const emailTaken = d.users.some((x) => x.id !== user.id && (x.identifiers || []).some((id) => id.toLowerCase() === email));
    if (emailTaken) throw new ApiError(409, 'EMAIL_EXISTS', 'That email address is already used by another account.');
    next.email = email;
  }
  if (body.phone !== undefined) {
    const phone = str(body.phone, 24);
    if (phone && !/^[+]?[\d\s\-()]{7,20}$/.test(phone)) throw new ApiError(400, 'INVALID_PHONE', 'Enter a valid phone number (7–20 digits).');
    next.phone = phone;
  }
  if (body.photo !== undefined) {
    if (body.photo === null || body.photo === '') next.photo = null;
    else {
      const p = String(body.photo);
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(p)) throw new ApiError(400, 'INVALID_PHOTO', 'Photo must be a PNG, JPG or WebP image.');
      if (p.length > 2_200_000) throw new ApiError(413, 'PHOTO_TOO_LARGE', 'Photo is too large. Use an image under 1.5 MB.');
      next.photo = p;
    }
  }
  if (body.roll_number !== undefined) {
    const roll = str(body.roll_number, 24).toUpperCase();
    if (roll && !/^[A-Z0-9-]{3,24}$/.test(roll)) throw new ApiError(400, 'INVALID_ROLL', 'Roll number must be 3–24 letters, digits or dashes.');
    if (roll) {
      const rollNorm = roll.toLowerCase();
      const conflict = d.users.some((x) => x.id !== user.id && (x.identifiers || []).some((id) => id.toLowerCase() === rollNorm))
        || (ctx.kind === 'cohort' && d.student && !d.student.placeholder && String(d.student.roll_number || '').toLowerCase() === rollNorm)
        || d.cohort.some((c) => c.id !== ctx.id && String(c.roll || '').toLowerCase() === rollNorm);
      if (conflict) throw new ApiError(409, 'ROLL_EXISTS', 'That roll number is already registered to another student.');
      next.roll_number = roll;
    }
  }
  if (body.institution !== undefined) next.institution = str(body.institution, 100);
  if (body.department_code !== undefined) {
    const code = str(body.department_code, 16).toUpperCase();
    next.department_code = code;
    const foundDept = DEPARTMENTS.find((x) => x.code === code);
    if (foundDept && body.department_name === undefined) next.department_name = foundDept.name;
  }
  if (body.department_name !== undefined) next.department_name = str(body.department_name, 80);
  if (body.degree !== undefined) next.degree = str(body.degree, 40);
  if (body.year !== undefined) next.year = str(body.year, 30);
  if (body.semester !== undefined) next.semester = str(body.semester, 30);
  if (body.mentor !== undefined) next.mentor = str(body.mentor, 60);
  if (body.valid_till !== undefined) next.valid_till = str(body.valid_till, 30);
  if (body.issued_on !== undefined) next.issued_on = str(body.issued_on, 30);
  if (body.blood_group !== undefined) next.blood_group = str(body.blood_group, 10).toUpperCase();
  if (body.dob !== undefined) next.dob = str(body.dob, 24);
  if (body.gender !== undefined) next.gender = str(body.gender, 24);
  if (body.address !== undefined) next.address = str(body.address, 220);
  if (body.guardian_name !== undefined) next.guardian_name = str(body.guardian_name, 60);
  if (body.guardian_phone !== undefined) {
    const gp = str(body.guardian_phone, 24);
    if (gp && !/^[+]?[\d\s\-()]{7,20}$/.test(gp)) throw new ApiError(400, 'INVALID_PHONE', 'Enter a valid emergency contact phone number.');
    next.guardian_phone = gp;
  }
  if (body.bio !== undefined) next.bio = str(body.bio, 240);

  let apaarUpdated = false;
  if (body.apaar_id !== undefined && String(body.apaar_id).trim() !== '') {
    const digits = String(body.apaar_id).replace(/\D/g, '');
    if (digits.length !== 12) throw new ApiError(400, 'INVALID_APAAR', 'APAAR / ABC ID must be exactly 12 digits.');
    const formatted = `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}`;
    ctx.apaar.linked = true;
    ctx.apaar.enc = encryptSecret(formatted, d.secrets.apaarKey);
    ctx.apaar.lastSyncedAt = Date.now();
    ctx.apaar.provider = ctx.apaar.provider || 'Manual profile entry';
    apaarUpdated = true;
  }

  if (!Object.keys(next).length && !apaarUpdated) throw new ApiError(400, 'NOTHING_TO_UPDATE', 'No profile fields were provided.');
  const changed = [...Object.keys(next), ...(apaarUpdated ? ['apaar_id'] : [])];
  if (ctx.kind === 'cohort') {
    if (next.name !== undefined) ctx.ref.name = next.name;
    if (next.email !== undefined) ctx.ref.email = next.email;
    if (next.roll_number !== undefined) ctx.ref.roll = next.roll_number;
    if (next.department_code !== undefined) ctx.ref.deptCode = next.department_code;
    if (next.department_name !== undefined) ctx.ref.deptName = next.department_name;
    if (next.year !== undefined) ctx.ref.year = next.year;
    for (const k of ['phone', 'photo', 'institution', 'degree', 'semester', 'mentor', 'valid_till', 'issued_on', 'blood_group', 'dob', 'gender', 'address', 'guardian_name', 'guardian_phone', 'bio']) {
      if (next[k] !== undefined) ctx.ws[k] = next[k];
    }
  } else {
    Object.assign(d.student, next);
  }
  const u = d.users.find((x) => x.id === user.id);
  if (u && next.name) u.name = next.name;
  if (u && next.email) {
    const emailIdx = (u.identifiers || []).findIndex((id) => id.includes('@'));
    if (emailIdx >= 0) u.identifiers[emailIdx] = next.email;
    else u.identifiers.unshift(next.email);
  }
  if (u && next.roll_number) {
    const rollNorm = next.roll_number.toLowerCase();
    const rollIdx = (u.identifiers || []).findIndex((id) => id && !id.includes('@'));
    if (rollIdx >= 0) u.identifiers[rollIdx] = rollNorm;
    else u.identifiers.push(rollNorm);
  }
  if (next.photo !== undefined && changed.length === 1) changed.splice(0, changed.length, 'photo');
  audit('profile.update', `Profile updated · ${changed.join(', ')}`, actor(user));
  pushActivityFor(ctx, 'profile', `Profile updated (${changed.join(', ')})`);
  saveDb();
  sendJson(res, 200, { ok: true, ...mePayload(user) });
});

/* ---- profile document auto-fill / extraction ---- */

function decodePdfLiteral(s) {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractTextFromPdfBuffer(buf) {
  const chunks = [];
  const collect = (strChunk) => {
    const paren = strChunk.match(/\((?:\\.|[^\\()])*\)/g);
    if (paren) {
      for (const p of paren) {
        const inner = decodePdfLiteral(p.slice(1, -1)).trim();
        if (inner && /[A-Za-z0-9]/.test(inner)) chunks.push(inner);
      }
    }
  };
  const rawLatin = buf.toString('latin1');
  collect(rawLatin);
  // Inflate FlateDecode streams inside PDFs to catch compressed text
  let idx = 0;
  while (idx < buf.length && chunks.length < 4000) {
    const sStart = buf.indexOf(Buffer.from('stream'), idx);
    if (sStart === -1) break;
    let dataStart = sStart + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;
    const sEnd = buf.indexOf(Buffer.from('endstream'), dataStart);
    if (sEnd === -1) break;
    const slice = buf.subarray(dataStart, sEnd);
    try {
      const inflated = zlib.inflateSync(slice).toString('latin1');
      collect(inflated);
    } catch (_) { /* not a zlib stream */ }
    idx = sEnd + 9;
  }
  return chunks.join(' \n ');
}

function extractProfileFromText(text, fileName = '') {
  const src = `${text || ''}\n${String(fileName || '').replace(/[_-]+/g, ' ')}`.trim();
  const out = {};
  const emailM = src.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailM) out.email = emailM[0].toLowerCase();

  const phoneM = src.match(/(?:\+91[\s-]?)?([6-9]\d{4}[\s-]?\d{5})/);
  if (phoneM) out.phone = phoneM[0].replace(/\s+/g, ' ').trim();

  const bloodM = src.match(/(?:blood\s*(?:group|type)?\s*[:\-]?\s*)(AB|A|B|O)\s*([+\-]|pos(?:itive)?|neg(?:ative)?)/i);
  if (bloodM) {
    const sign = /neg|\-/i.test(bloodM[2]) ? '-' : '+';
    out.blood_group = `${bloodM[1].toUpperCase()}${sign}`;
  }

  const dobM = src.match(/(?:d\.?o\.?b\.?|date\s*of\s*birth)\s*[:\-]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{4}[\/\-.]\d{1,2}[\/\-.]\d{1,2})/i);
  if (dobM) out.dob = dobM[1];

  const validM = src.match(/(?:valid\s*(?:till|upto|until|thru)|exp(?:iry)?)\s*[:\-]?\s*([A-Za-z]{3,9}\s+\d{4}|\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i);
  if (validM) out.valid_till = validM[1].trim();

  const rollM = src.match(/(?:roll\s*(?:no\.?|number)?|usn|reg(?:istration)?\s*(?:no\.?|number)?|enrollment\s*(?:no\.?|id)?)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-]{3,20})/i);
  if (rollM) out.roll_number = rollM[1].toUpperCase();

  const nameM = src.match(/(?:student\s*name|full\s*name|name)\s*[:\-]\s*([A-Za-z][A-Za-z .]{2,48})/i);
  if (nameM) out.name = nameM[1].replace(/\s+/g, ' ').trim();

  const instM = src.match(/(?:college|institution|university|institute)\s*[:\-]\s*([A-Za-z][A-Za-z0-9 &.,'()\-]{4,80})/i)
    || src.match(/([A-Za-z][A-Za-z0-9 &.,'\-]{3,55}\s+(?:Institute|University|College)(?:\s+of\s+[A-Za-z &]{3,35})?)/i);
  if (instM) out.institution = instM[1].replace(/\s+/g, ' ').trim();

  const mentorM = src.match(/(?:mentor|advisor|proctor|class\s*teacher)\s*[:\-]\s*((?:Dr|Prof|Mr|Mrs|Ms)?\.?\s*[A-Za-z][A-Za-z .]{2,42})/i);
  if (mentorM) out.mentor = mentorM[1].replace(/\s+/g, ' ').trim();

  const degM = src.match(/\b(B\.?\s?Tech|M\.?\s?Tech|B\.?\s?E\.?|M\.?\s?E\.?|BCA|MCA|B\.?\s?Sc|M\.?\s?Sc|MBA|BBA|Ph\.?\s?D)\b/i);
  if (degM) out.degree = degM[1].replace(/\s+/g, '');

  const semM = src.match(/(?:semester|sem)\s*[:\-]?\s*(VIII|VII|VI|IV|V|III|II|I|[1-8])\b/i);
  if (semM) {
    const map = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V', 6: 'VI', 7: 'VII', 8: 'VIII' };
    const val = semM[1].toUpperCase();
    out.semester = `Semester ${map[val] || val}`;
  }

  const yrM = src.match(/\b(first|second|third|fourth|1st|2nd|3rd|4th)\s*year\b/i);
  if (yrM) {
    const ymap = { first: 'First Year', '1st': 'First Year', second: 'Second Year', '2nd': 'Second Year', third: 'Third Year', '3rd': 'Third Year', fourth: 'Fourth Year', '4th': 'Fourth Year' };
    out.year = ymap[yrM[1].toLowerCase()];
  }

  const deptMap = [
    ['CSE', /\b(cse|computer\s*science(?:\s*(?:&|and)\s*engineering)?)\b/i],
    ['ECE', /\b(ece|electronics\s*(?:&|and)\s*communication)\b/i],
    ['EEE', /\b(eee|electrical\s*(?:&|and)\s*electronics)\b/i],
    ['ME', /\b(mech(?:anical)?\s*engineering|\bme\b)\b/i],
    ['CIVIL', /\b(civil\s*engineering|\bcivil\b)\b/i],
    ['IT', /\b(information\s*technology|\bit\b)\b/i],
  ];
  for (const [code, re] of deptMap) {
    if (re.test(src)) {
      out.department_code = code;
      const dObj = DEPARTMENTS.find((x) => x.code === code);
      if (dObj) out.department_name = dObj.name;
      break;
    }
  }

  const apaarM = src.match(/(?:apaar|abc\s*id|aadhaar|aadhar)\s*(?:id|no\.?|number)?\s*[:\-]?\s*(\d{4}[\s-]?\d{4}[\s-]?\d{4})/i);
  if (apaarM) out.apaar_id = apaarM[1].replace(/\D/g, '');

  const addrM = src.match(/(?:address|residence)\s*[:\-]\s*([^\n]{8,140})/i);
  if (addrM) out.address = addrM[1].replace(/\s+/g, ' ').trim();

  const guardM = src.match(/(?:guardian|parent|father|mother|emergency\s*contact)\s*(?:name)?\s*[:\-]\s*([A-Za-z][A-Za-z .]{2,48})/i);
  if (guardM) out.guardian_name = guardM[1].replace(/\s+/g, ' ').trim();

  if (/\b(female)\b/i.test(src)) out.gender = 'Female';
  else if (/\b(male)\b/i.test(src)) out.gender = 'Male';

  return out;
}

async function extractWithGemini({ mime, dataBase64, fileName }) {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  const models = [process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
  const prompt = `Extract all student identity and academic profile details visible in this document (${fileName || 'uploaded document'}). Return ONLY a valid JSON object (no markdown fences) with any of these keys that are clearly visible (omit keys that are not present or illegible):
name, roll_number, institution, department_code (e.g. CSE, ECE, ME, CIVIL, EEE, IT), department_name, degree, year (First Year/Second Year/Third Year/Fourth Year), semester (e.g. Semester I), blood_group (e.g. O+, A+), dob, gender, email, phone, mentor, valid_till, issued_on, address, guardian_name, guardian_phone, apaar_id (12 digits only).`;
  for (const model of [...new Set(models)]) {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inlineData: { mimeType: mime, data: dataBase64 } },
          ],
        }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
      }),
    });
    if (!resp.ok) {
      console.warn(`[extract] Gemini (${model}) returned HTTP`, resp.status);
      continue;
    }
    const json = await resp.json();
    const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!raw) continue;
    try {
      const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_) {
      continue;
    }
  }
  return null;
}

route('POST', '/api/students/me/extract-profile', async ({ req, res, user }) => {
  requireUser(user, ['student']);
  const body = await jsonBody(req);
  const fileName = path.basename(str(body.name, 140) || 'document');
  const ocrText = str(body.ocrText || '', 20000);
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const mime = str(body.mime, 60) || (ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
  const dataBase64 = String(body.dataBase64 || '');
  if (!dataBase64 && !ocrText) throw new ApiError(400, 'NO_FILE', 'Upload a photo or document to extract details from.');
  let buf = Buffer.alloc(0);
  if (dataBase64) {
    try { buf = Buffer.from(dataBase64, 'base64'); } catch (_) { buf = Buffer.alloc(0); }
    if (buf.length > MAX_FILE) throw new ApiError(413, 'FILE_TOO_LARGE', 'File must be 6 MB or smaller.');
  }

  let extracted = null;
  let mode = 'local-parser';
  if (dataBase64 && process.env.GEMINI_API_KEY) {
    try {
      extracted = await extractWithGemini({ mime, dataBase64, fileName });
      if (extracted) mode = 'gemini';
    } catch (e) {
      console.warn('[extract] Gemini extraction failed:', e.message);
    }
  }
  if (!extracted) {
    let text = ocrText;
    if (!text && buf.length && ext === 'pdf') {
      text = extractTextFromPdfBuffer(buf);
    }
    extracted = extractProfileFromText(text, fileName);
  }

  const allowedKeys = [
    'name', 'roll_number', 'institution', 'department_code', 'department_name',
    'degree', 'year', 'semester', 'blood_group', 'dob', 'gender',
    'email', 'phone', 'mentor', 'valid_till', 'issued_on',
    'address', 'guardian_name', 'guardian_phone', 'apaar_id', 'bio',
  ];
  const clean = {};
  for (const k of allowedKeys) {
    const v = extracted[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      clean[k] = String(v).trim();
    }
  }
  if (clean.apaar_id) clean.apaar_id = clean.apaar_id.replace(/\D/g, '').slice(0, 12);
  if (clean.department_code) {
    clean.department_code = clean.department_code.toUpperCase();
    const dObj = DEPARTMENTS.find((x) => x.code === clean.department_code);
    if (dObj && !clean.department_name) clean.department_name = dObj.name;
  }
  const matchedFields = Object.keys(clean);
  const ocrAvailable = Boolean(process.env.GEMINI_API_KEY);
  audit('profile.extract', `Extracted ${matchedFields.length} profile fields from ${fileName} (${mode})`, actor(user));
  saveDb();

  let message;
  if (matchedFields.length > 0) {
    message = mode === 'gemini'
      ? `AI read ${matchedFields.length} ${matchedFields.length === 1 ? 'field' : 'fields'} from ${fileName}. Review and tap Save.`
      : `Auto-filled ${matchedFields.length} ${matchedFields.length === 1 ? 'field' : 'fields'} from ${fileName}. Review and edit anything else manually.`;
  } else if (ext !== 'pdf' && !ocrAvailable) {
    message = 'No readable text found locally in this photo. Add GEMINI_API_KEY in .env for full AI OCR on photos, or type your details below.';
  } else {
    message = 'Could not auto-detect profile fields from this document. You can type them manually below.';
  }

  sendJson(res, 200, {
    ok: true,
    mode,
    ocrAvailable,
    extracted: clean,
    matchedFields,
    matchedCount: matchedFields.length,
    message,
  });
});

route('GET', '/api/notifications', ({ res, user }) => {
  requireUser(user, ['student', 'admin', 'faculty']);
  const ctx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  sendJson(res, 200, { notifications: ctx.notifications, unread: ctx.notifications.filter((n) => !n.read).length });
});

route('POST', '/api/notifications/read-all', ({ res, user }) => {
  requireUser(user, ['student', 'admin', 'faculty']);
  const ctx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  ctx.notifications.forEach((n) => { n.read = true; });
  saveDb();
  sendJson(res, 200, { ok: true, unread: 0 });
});

route('POST', '/api/notifications/:id/read', ({ res, user, params }) => {
  requireUser(user, ['student', 'admin', 'faculty']);
  const ctx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const n = ctx.notifications.find((x) => x.id === params.id);
  if (n) n.read = true;
  saveDb();
  sendJson(res, 200, { ok: true, unread: ctx.notifications.filter((x) => !x.read).length });
});

route('GET', '/api/activity', ({ res, user }) => {
  requireUser(user, ['student', 'admin', 'faculty']);
  const ctx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  sendJson(res, 200, { items: ctx.activity.slice(0, 12) });
});

/* ---- QR credentials ---- */

route('POST', '/api/qr-token', async ({ req, res, user }) => {
  requireUser(user);
  const body = await jsonBody(req);
  const scenario = ['valid', 'expired', 'unknown_subject'].includes(body.scenario) ? body.scenario : 'valid';
  sendJson(res, 200, issueCredential({ user, scenario, req }));
});
route('POST', '/api/id/credential', async (ctx) => {
  // alias kept for the original Stitch frontend contracts
  return routes.find((r) => r.method === 'POST' && r.regex.test('/api/qr-token')).handler(ctx);
});

route('POST', '/api/verify-qr', async ({ req, res, user }) => {
  const body = await jsonBody(req);
  const token = str(body.token, 4200);
  if (!token) throw new ApiError(400, 'TOKEN_REQUIRED', 'Paste or scan a credential token first.');
  sendJson(res, 200, verifyCredentialToken({ token, user, req }));
});
route('POST', '/api/verify', async (ctx) => {
  return routes.find((r) => r.method === 'POST' && r.regex.test('/api/verify-qr')).handler(ctx);
});

/* ---- attendance ---- */

route('GET', '/api/attendance/me', ({ res, user }) => {
  requireUser(user, ['student', 'faculty', 'admin']);
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  sendJson(res, 200, attendancePayloadFor(stuCtx));
});

route('PATCH', '/api/attendance/subjects/:id', async ({ req, res, user, params }) => {
  requireUser(user, ['student', 'faculty', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const subj = stuCtx.subjects.find((s) => s.id === params.id || s.code === params.id);
  if (!subj) throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
  const attended = Number(body.attended);
  const held = Number(body.held);
  if (!Number.isInteger(attended) || !Number.isInteger(held)) throw new ApiError(400, 'INVALID_COUNTS', 'Attended and held must be whole numbers.');
  if (attended < 0 || held < 0 || held > 300) throw new ApiError(400, 'INVALID_COUNTS', 'Counts must be between 0 and 300.');
  if (attended > held) throw new ApiError(400, 'INVALID_COUNTS', 'Attended classes cannot exceed total classes held.');
  const T = d.settings.minAttendancePercent;
  const before = computeSubject({ ...subj }, T);
  subj.attended = attended;
  subj.held = held;
  const after = computeSubject({ ...subj }, T);
  audit('attendance.mark', `${subj.code} ${subj.name} updated to ${attended}/${held} (${after.pct}%)`, actor(user));
  pushActivityFor(stuCtx, 'attendance', `Attendance updated · ${subj.name} (${attended}/${held} · ${after.pct}%)`, 'attendance');
  if (stuCtx.kind === 'live') notifyAttendanceRisk(after, before);
  saveDb();
  sendJson(res, 200, { ok: true, subject: after, attendance: attendancePayloadFor(stuCtx) });
});

route('POST', '/api/attendance/subjects/:id/mark', async ({ req, res, user, params }) => {
  requireUser(user, ['student', 'faculty', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const subj = stuCtx.subjects.find((s) => s.id === params.id || s.code === params.id);
  if (!subj) throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
  const action = body.action;
  if (!['present', 'absent', 'cancelled'].includes(action)) throw new ApiError(400, 'INVALID_ACTION', 'Action must be present, absent or cancelled.');
  const T = d.settings.minAttendancePercent;
  const before = computeSubject({ ...subj }, T);
  if (action === 'present') { subj.attended += 1; subj.held += 1; }
  else if (action === 'absent') { subj.held += 1; }
  const after = computeSubject({ ...subj }, T);
  audit('attendance.mark', `${subj.code} marked ${action} (${subj.attended}/${subj.held})`, actor(user));
  pushActivityFor(stuCtx, 'attendance', `Attendance marked · ${subj.name} (${action[0].toUpperCase() + action.slice(1)})`, 'attendance');
  if (stuCtx.kind === 'live') notifyAttendanceRisk(after, before);
  saveDb();
  sendJson(res, 200, { ok: true, subject: after, attendance: attendancePayloadFor(stuCtx) });
});

const SLOT_STATUS = ['present', 'absent', 'cancelled', null];

route('PATCH', '/api/attendance/timetable/:slotId', async ({ req, res, user, params }) => {
  requireUser(user, ['student', 'faculty', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const slot = stuCtx.timetable.slots.find((s) => s.id === params.slotId);
  if (!slot) throw new ApiError(404, 'SLOT_NOT_FOUND', 'Timetable slot not found.');
  const nextStatus = body.status === undefined ? null : body.status;
  if (!SLOT_STATUS.includes(nextStatus)) throw new ApiError(400, 'INVALID_STATUS', 'Status must be present, absent, cancelled or null.');
  const subj = stuCtx.subjects.find((s) => s.id === slot.subjectId);
  if (!subj) throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'The subject for this slot no longer exists.');
  const T = d.settings.minAttendancePercent;
  const before = computeSubject({ ...subj }, T);
  const prevStatus = slot.status;
  if (prevStatus !== nextStatus) {
    if (prevStatus === 'present') { subj.attended = Math.max(0, subj.attended - 1); subj.held = Math.max(0, subj.held - 1); }
    else if (prevStatus === 'absent') { subj.held = Math.max(0, subj.held - 1); }
    if (nextStatus === 'present') { subj.attended += 1; subj.held += 1; }
    else if (nextStatus === 'absent') { subj.held += 1; }
    slot.status = nextStatus;
    const label = nextStatus ? nextStatus[0].toUpperCase() + nextStatus.slice(1) : 'Cleared';
    audit('attendance.mark', `${subj.code} · ${slot.day} ${slot.start} marked ${label} via timetable`, actor(user));
    pushActivityFor(stuCtx, 'attendance', `Timetable · ${subj.name} (${slot.day.toUpperCase()} ${slot.start}) → ${label}`, 'attendance');
    if (stuCtx.kind === 'live') notifyAttendanceRisk(computeSubject({ ...subj }, T), before);
    saveDb();
  }
  sendJson(res, 200, { ok: true, slot: { ...slot }, attendance: attendancePayloadFor(stuCtx) });
});

route('POST', '/api/attendance/sync-from-documents', ({ res, user }) => {
  requireUser(user, ['student', 'faculty', 'admin']);
  const d = getDb();
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const degreeDocs = stuCtx.documents.filter((doc) => doc.category === 'marksheet_tc');
  if (!degreeDocs.length) {
    throw new ApiError(409, 'NO_DEGREE_DOCUMENT', 'No marksheet or degree document found in your vault. Upload one in Document Vault, then sync again.', { action: 'upload' });
  }
  const syncedFrom = degreeDocs.map((doc) => doc.name).slice(0, 3);
  if (stuCtx.kind === 'live') {
    d.attendance.syncedAt = Date.now();
    d.attendance.syncedFrom = syncedFrom;
  } else {
    stuCtx.ws.syncedAt = Date.now();
    stuCtx.ws.syncedFrom = syncedFrom;
  }
  const payload = attendancePayloadFor(stuCtx);
  audit('attendance.sync', `Curriculum synced from ${syncedFrom[0]} · ${payload.subjects.length} subjects`, actor(user));
  pushActivityFor(stuCtx, 'attendance', `Subjects synced from ${syncedFrom[0]}`, 'attendance');
  pushNotificationFor(stuCtx, {
    title: 'Subjects synced',
    body: `${payload.subjects.length} subjects extracted from ${syncedFrom[0]} (${payload.degree} · ${payload.semester}).`,
    tone: 'success', icon: 'sync', kind: 'attendance',
  });
  saveDb();
  sendJson(res, 200, { ok: true, message: `Extracted ${payload.subjects.length} subjects from ${syncedFrom[0]}.`, attendance: payload });
});

/* ---- documents & APAAR ---- */

route('GET', '/api/documents', ({ res, user }) => {
  requireUser(user, ['student', 'admin']);
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  sendJson(res, 200, documentsPayloadFor(stuCtx));
});

const ALLOWED_EXT = ['pdf', 'png', 'jpg', 'jpeg'];
const IMAGE_ONLY_CATS = ['passport_photo', 'signature'];
const MAX_FILE = 6 * 1024 * 1024;

function matchesMagicBytes(buf, ext) {
  if (!buf || buf.length < 4) return false;
  if (ext === 'pdf') return buf.slice(0, 5).toString('ascii') === '%PDF-';
  if (ext === 'png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === 'jpg' || ext === 'jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  return false;
}

const DOC_CONTENT_HINTS = [
  { key: 'resume', label: 'a resume / CV', re: /(^|[^a-z])(resume|cv|curriculum|biodata|bio[-_ ]?data|cover[-_ ]?letter|portfolio)([^a-z]|$)/i, allowedCats: ['other'] },
  { key: 'marksheet', label: 'a marksheet / transfer certificate', re: /(^|[^a-z])(marksheet|mark[-_ ]?sheet|transcript|grade[-_ ]?sheet|transfer[-_ ]?cert|tc[-_ ]?cert)([^a-z]|$)/i, allowedCats: ['marksheet_tc', 'other'] },
  { key: 'receipt', label: 'a fee receipt / invoice', re: /(^|[^a-z])(receipt|invoice|challan|fee[-_ ]?receipt|tuition[-_ ]?fee)([^a-z]|$)/i, allowedCats: ['admission_receipt', 'other'] },
  { key: 'govtid', label: 'a government ID / Aadhaar / APAAR document', re: /(^|[^a-z])(aadhaar|aadhar|apaar|pan[-_ ]?card|voter[-_ ]?id|driving[-_ ]?lic|abc[-_ ]?id)([^a-z]|$)/i, allowedCats: ['govt_id_apaar', 'other'] },
  { key: 'signature', label: 'a signature specimen', re: /(^|[^a-z])(signature|sig[-_ ]?specimen|autograph)([^a-z]|$)/i, allowedCats: ['signature', 'other'] },
  { key: 'medical', label: 'a medical / blood group certificate', re: /(^|[^a-z])(medical|blood[-_ ]?group|health[-_ ]?cert|prescription|fitness[-_ ]?cert)([^a-z]|$)/i, allowedCats: ['blood_medical', 'other'] },
  { key: 'photo', label: 'a passport / ID photograph', re: /(^|[^a-z])(passport[-_ ]?photo|id[-_ ]?photo|selfie|headshot|portrait|profile[-_ ]?pic)([^a-z]|$)/i, allowedCats: ['passport_photo', 'other'] },
];

function validateDocumentMatch(fileName, category, ext, buf) {
  const catLabel = categoryLabel(category);
  if (IMAGE_ONLY_CATS.includes(category) && ext === 'pdf') {
    return `${fileName}: ${catLabel} must be an image file (JPG or PNG), not a PDF. Please upload a valid photo/image.`;
  }
  if (buf && !matchesMagicBytes(buf, ext)) {
    return `${fileName}: file content does not match the .${ext.toUpperCase()} format. Please upload a genuine, uncorrupted ${ext.toUpperCase()} file.`;
  }
  for (const hint of DOC_CONTENT_HINTS) {
    if (hint.re.test(fileName) && !hint.allowedCats.includes(category)) {
      return `${fileName}: this file looks like ${hint.label}, not ${catLabel}. Please upload the correct document for "${catLabel}".`;
    }
  }
  return null;
}

route('POST', '/api/documents', async ({ req, res, user }) => {
  requireUser(user, ['student', 'admin']);
  const body = await jsonBody(req);
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const files = Array.isArray(body.files) ? body.files : [];
  if (!files.length) throw new ApiError(400, 'NO_FILES', 'Select at least one document to upload.');
  if (files.length > 6) throw new ApiError(400, 'TOO_MANY_FILES', 'Upload up to 6 documents at a time.');
  const validCats = categories.map((c) => c.id);
  const prepared = [];
  for (const f of files) {
    const rawName = path.basename(str(f.name, 140) || 'document');
    const ext = (rawName.split('.').pop() || '').toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) throw new ApiError(400, 'UNSUPPORTED_FILE', `${rawName}: only PDF, PNG, JPG or JPEG files are allowed.`);
    const category = validCats.includes(f.category) ? f.category : 'other';
    let buf;
    try { buf = Buffer.from(String(f.dataBase64 || ''), 'base64'); } catch (_) { buf = Buffer.alloc(0); }
    if (!buf.length) throw new ApiError(400, 'EMPTY_FILE', `${rawName}: the file is empty.`);
    if (buf.length > MAX_FILE) throw new ApiError(413, 'FILE_TOO_LARGE', `${rawName}: files must be 6 MB or smaller.`);
    const mismatch = validateDocumentMatch(rawName, category, ext, buf);
    if (mismatch) throw new ApiError(400, 'DOCUMENT_TYPE_MISMATCH', mismatch);
    const mime = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg';
    prepared.push({ name: rawName, category, ext, buf, mime });
  }
  const uploaded = [];
  for (const p of prepared) {
    const id = `doc_${nextSeq('document', 100)}`;
    const storedName = `${id}.${p.ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, storedName), p.buf);
    const doc = {
      id, name: p.name, category: p.category, size: p.buf.length, mime: p.mime,
      uploadedAt: Date.now(), status: 'verified', source: 'upload', storedName,
      ...(process.env.VERCEL ? { dataBase64: p.buf.toString('base64') } : {}),
    };
    stuCtx.documents.push(doc);
    uploaded.push(doc);
    audit('doc.upload', `Uploaded ${p.name} · category ${p.category}`, actor(user));
    pushActivityFor(stuCtx, 'vault', `Uploaded ${p.name}`, 'vault');
  }
  pushNotificationFor(stuCtx, {
    title: uploaded.length === 1 ? 'Document verified' : `${uploaded.length} documents verified`,
    body: `${uploaded.map((u) => u.name).join(', ')} ${uploaded.length === 1 ? 'was' : 'were'} stored privately and linked to your credential.`,
    tone: 'success', icon: 'folder_managed', kind: 'vault',
  });
  saveDb();
  sendJson(res, 200, { ok: true, uploaded: uploaded.map((u) => ({ id: u.id, name: u.name, category: u.category })), ...documentsPayloadFor(stuCtx) });
});

route('DELETE', '/api/documents/:id', ({ res, user, params }) => {
  requireUser(user, ['student', 'admin']);
  const stuCtx = user.role === 'student' ? studentContextForUser(user) : studentContextForUser(null);
  const idx = stuCtx.documents.findIndex((x) => x.id === params.id);
  if (idx === -1) throw new ApiError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  const [doc] = stuCtx.documents.splice(idx, 1);
  if (doc.storedName) {
    try { fs.rmSync(path.join(UPLOAD_DIR, doc.storedName), { force: true }); } catch (_) { /* ignore */ }
  }
  audit('doc.delete', `Removed ${doc.name} from the vault`, actor(user));
  pushActivityFor(stuCtx, 'vault', `Removed ${doc.name}`, 'vault');
  saveDb();
  sendJson(res, 200, { ok: true, ...documentsPayloadFor(stuCtx) });
});

function docUrlSignature(docId, exp, grant) {
  const d = getDb();
  return crypto.createHmac('sha256', d.secrets.docUrlKey).update(`${docId}|${exp}|${grant}`).digest('hex').slice(0, 40);
}

route('POST', '/api/documents/:id/download', ({ res, user, params }) => {
  requireUser(user, ['student', 'admin']);
  const found = findDocumentById(params.id, user);
  if (!found) throw new ApiError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  const doc = found.doc;
  const exp = Math.floor(Date.now() / 1000) + 120;
  const grant = `${user.role}:${user.id}`;
  const sig = docUrlSignature(doc.id, exp, grant);
  audit('doc.download', `Signed download URL issued for ${doc.name} (valid 2 minutes)`, actor(user));
  saveDb();
  sendJson(res, 200, {
    url: `/api/documents/${encodeURIComponent(doc.id)}/file?exp=${exp}&grant=${encodeURIComponent(grant)}&sig=${sig}`,
    expiresAt: exp * 1000, expiresIn: 120, name: doc.name,
  });
});

route('GET', '/api/documents/:id/file', ({ res, params, query }) => {
  const found = findDocumentById(params.id, null);
  if (!found) throw new ApiError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  const doc = found.doc;
  const exp = Number(query.exp);
  const grant = String(query.grant || '');
  const sig = String(query.sig || '');
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) throw new ApiError(410, 'URL_EXPIRED', 'This download link has expired. Request a fresh one.', { action: 'expired' });
  const expected = docUrlSignature(doc.id, exp, grant);
  if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    throw new ApiError(403, 'INVALID_SIGNATURE', 'This download link is not valid.');
  }
  let buf;
  if (doc.storedName && fs.existsSync(path.join(UPLOAD_DIR, doc.storedName))) {
    buf = fs.readFileSync(path.join(UPLOAD_DIR, doc.storedName));
  } else if (doc.dataBase64) {
    buf = Buffer.from(doc.dataBase64, 'base64');
  } else {
    buf = placeholderDocumentBuffer(doc);
  }
  const mime = doc.mime || 'application/octet-stream';
  const safeName = doc.name.replace(/[^\w.\- ]+/g, '_');
  send(res, 200, buf, {
    'Content-Type': mime,
    'Content-Disposition': `inline; filename="${safeName}"`,
    'Cache-Control': 'private, max-age=60',
    'X-Signed-Url-Expires': String(exp * 1000),
  });
});

route('POST', '/api/apaar/link', async ({ req, res, user }) => {
  requireUser(user, ['student']);
  const body = await jsonBody(req);
  if (body.consent !== true) throw new ApiError(400, 'CONSENT_REQUIRED', 'Explicit consent is required to link APAAR via DigiLocker (simulated).');
  const d = getDb();
  const stuCtx = studentContextForUser(user);
  if (stuCtx.apaar.linked) {
    if (!stuCtx.apaar.enc) {
      const generated = `${crypto.randomInt(1000, 10000)}-${crypto.randomInt(1000, 10000)}-${crypto.randomInt(1000, 10000)}`;
      stuCtx.apaar.enc = encryptSecret(generated, d.secrets.apaarKey);
      saveDb();
    }
    sendJson(res, 200, { ok: true, alreadyLinked: true, ...documentsPayloadFor(stuCtx) });
    return;
  }
  const generated = `${crypto.randomInt(1000, 10000)}-${crypto.randomInt(1000, 10000)}-${crypto.randomInt(1000, 10000)}`;
  stuCtx.apaar.linked = true;
  stuCtx.apaar.enc = encryptSecret(generated, d.secrets.apaarKey);
  stuCtx.apaar.lastSyncedAt = Date.now();
  stuCtx.apaar.provider = 'DigiLocker (simulated consent)';
  if (!stuCtx.documents.some((doc) => doc.category === 'govt_id_apaar')) {
    const doc = {
      id: `doc_${nextSeq('document', 100)}`, name: 'APAAR / DigiLocker Credential.pdf', category: 'govt_id_apaar',
      size: 96420, mime: 'application/pdf', uploadedAt: Date.now(), status: 'verified', source: 'digilocker', storedName: null,
    };
    stuCtx.documents.push(doc);
    pushActivityFor(stuCtx, 'vault', 'APAAR credential fetched via DigiLocker (simulated)', 'vault');
  }
  audit('apaar.link', 'APAAR linked via DigiLocker simulated consent · identifier masked in audit', actor(user));
  pushNotificationFor(stuCtx, {
    title: 'APAAR linked via DigiLocker',
    body: 'Your APAAR ID is now linked. In this local demo the DigiLocker consent flow is simulated — no data leaves your machine.',
    tone: 'success', icon: 'verified_user', kind: 'vault',
  });
  saveDb();
  sendJson(res, 200, { ok: true, simulated: true, ...documentsPayloadFor(stuCtx) });
});

/* ---- ledger & payments ---- */

function ledgerTargetForUser(user) {
  const d = getDb();
  if (user.role === 'student' && user.id !== d.student.user_id) {
    const c = d.cohort.find((s) => s.ownerUserId === user.id || s.id === user.studentId);
    if (c) return { kind: 'cohort', id: c.id, name: c.name, roll: c.roll, ref: c };
  }
  return { kind: 'live', id: d.student.id, name: d.student.name, roll: d.student.roll_number, ref: d.student };
}

function parseUpiUri(raw) {
  const s = String(raw || '').trim();
  if (!/^upi:\/\/pay\?/i.test(s)) return null;
  try {
    const q = new URL(s.replace(/^upi:\/\//i, 'https://upi.local/'));
    const pa = str(q.searchParams.get('pa') || '', 80);
    const pn = str(q.searchParams.get('pn') || 'Campus Merchant', 60);
    const am = Number(q.searchParams.get('am') || 0);
    const tn = str(q.searchParams.get('tn') || '', 120);
    const tr = str(q.searchParams.get('tr') || '', 40);
    if (!pa) return null;
    return {
      upiId: pa,
      merchant: pn || pa,
      amount: Number.isFinite(am) && am > 0 ? round2(am) : 0,
      title: tn || `Payment to ${pn || pa}`,
      ref: tr || `UPI/${String(Math.floor(1000 + Math.random() * 9000))}`,
    };
  } catch (_) {
    return null;
  }
}

function billUrlSignature(entryId, exp, grant) {
  const d = getDb();
  return crypto.createHmac('sha256', d.secrets.docUrlKey).update(`bill|${entryId}|${exp}|${grant}`).digest('hex').slice(0, 40);
}

function inspectScannedBill(rawText, target) {
  const d = getDb();
  const text = String(rawText || '').trim();
  if (!text) return { valid: false, reason: 'EMPTY', message: 'Scan or paste a bill QR code first.' };
  // 1) Try Ed25519-signed campus Bill QR token
  if (text.split('.').length === 3 && !/^upi:\/\//i.test(text)) {
    const res = verifyBillToken(d.keys, text);
    if (res.ok) {
      const reg = (d.billRegistry || {})[res.payload.jti] || null;
      const led = ledgerObjForRef(target);
      const alreadyRecorded = led.entries.some((e) => e.billJti === res.payload.jti);
      return {
        valid: true,
        kind: 'signed_bill',
        verified: true,
        alreadyRecorded,
        registryMatched: !!reg,
        message: alreadyRecorded
          ? 'Signature valid, but this bill is already recorded in your ledger.'
          : 'Ed25519 signature verified — authentic campus bill.',
        bill: {
          jti: res.payload.jti,
          billId: res.payload.billId,
          title: res.payload.title,
          amount: round2(res.payload.amount),
          merchant: res.payload.merchant,
          ref: res.payload.ref || res.payload.billId,
          cycleKey: res.payload.cycleKey || d.ledger.cycle.key,
          issuedAt: res.payload.iat * 1000,
          expiresAt: res.payload.exp * 1000,
          sigPreview: res.sigPreview,
          kid: res.header.kid,
        },
        qrToken: text,
      };
    }
    if (res.reason !== 'NOT_A_BILL' && res.reason !== 'MALFORMED') {
      const msgMap = {
        BAD_SIGNATURE: 'Signature check failed — this bill QR appears altered or forged.',
        EXPIRED: 'This bill QR has expired. Ask the counter for a fresh QR code.',
        UNKNOWN_KEY: 'This bill QR was not signed by this institution.',
        UNSUPPORTED_ALG: 'Unsupported QR signature algorithm.',
      };
      return { valid: false, kind: 'signed_bill', reason: res.reason, message: msgMap[res.reason] || 'Could not verify this bill QR.' };
    }
  }
  // 2) Try standard UPI payment QR URI
  const upi = parseUpiUri(text);
  if (upi) {
    const led = ledgerObjForRef(target);
    const alreadyRecorded = !!(upi.ref && led.entries.some((e) => e.ref === upi.ref));
    return {
      valid: true,
      kind: 'upi',
      verified: false,
      alreadyRecorded,
      message: alreadyRecorded
        ? 'UPI QR parsed — a bill with this reference is already in your ledger.'
        : 'UPI payment QR parsed. Verify the merchant and amount before adding it to your ledger.',
      bill: {
        jti: null,
        billId: upi.ref,
        title: upi.title,
        amount: upi.amount,
        merchant: upi.merchant,
        upiId: upi.upiId,
        ref: upi.ref,
        cycleKey: d.ledger.cycle.key,
      },
      qrToken: text,
    };
  }
  return {
    valid: false,
    reason: 'UNRECOGNISED_QR',
    message: 'Unrecognised QR code. Scan a signed campus Bill QR or a standard UPI payment QR (upi://pay?... ).',
  };
}

route('GET', '/api/ledger/me', ({ res, user }) => {
  requireUser(user, ['student', 'admin']);
  sendJson(res, 200, ledgerPayloadForRef(ledgerTargetForUser(user)));
});

route('POST', '/api/ledger/bill-qr', async ({ req, res, user }) => {
  requireUser(user, ['student', 'canteen', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const title = str(body.title, 80) || 'Campus Canteen Bill';
  const amount = round2(Number(body.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) {
    throw new ApiError(400, 'INVALID_AMOUNT', 'Enter a valid bill amount between ₹1 and ₹100,000.');
  }
  const merchant = str(body.merchant, 60) || `${d.institution.name} Canteen`;
  const billId = `BILL-${String(nextSeq('bill', 100)).padStart(4, '0')}`;
  const ref = str(body.ref, 40) || billId;
  const ttlSec = Math.min(7 * 86400, Math.max(60, Number(body.ttlSec) || 24 * 3600));
  const signed = signBillToken(d.keys, { billId, title, amount, merchant, ref, cycleKey: d.ledger.cycle.key, ttlSec });
  if (!d.billRegistry) d.billRegistry = {};
  d.billRegistry[signed.jti] = { jti: signed.jti, billId, title, amount, merchant, ref, issuedBy: user.id, createdAt: Date.now(), exp: signed.payload.exp };
  const keys = Object.keys(d.billRegistry);
  if (keys.length > 300) {
    keys.sort((a, b) => d.billRegistry[a].createdAt - d.billRegistry[b].createdAt);
    for (const k of keys.slice(0, keys.length - 300)) delete d.billRegistry[k];
  }
  audit('ledger.bill_qr', `Signed bill QR issued · ${billId} · ${formatInr(amount)} · ${title}`, actor(user));
  saveDb();
  sendJson(res, 200, {
    ok: true,
    token: signed.token,
    bill: { billId, title, amount, merchant, ref, jti: signed.jti, expiresAt: signed.expiresAt, cycleKey: d.ledger.cycle.key },
  });
});

route('POST', '/api/ledger/bill-qr/verify', async ({ req, res, user }) => {
  requireUser(user, ['student', 'canteen', 'admin']);
  const body = await jsonBody(req);
  const target = ledgerTargetForUser(user);
  const result = inspectScannedBill(body.qrText || body.token || '', target);
  audit('ledger.bill_scan', result.valid ? `Bill QR verified (${result.kind}) · ${result.bill.title} · ${formatInr(result.bill.amount)}` : `Bill QR rejected · ${result.reason}`, { ...actor(user), status: result.valid ? 'ok' : 'warn' });
  saveDb();
  sendJson(res, result.valid ? 200 : 400, result);
});

const BILL_CATEGORIES = ['Canteen', 'Library', 'Lab / Store', 'Transport', 'Hostel', 'Other'];

route('POST', '/api/ledger/bills', async ({ req, res, user }) => {
  requireUser(user, ['student', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const target = ledgerTargetForUser(user);
  const led = ledgerObjForRef(target);

  let billJti = null;
  let billVerified = false;
  let billSource = 'upload';
  let title = str(body.title, 80);
  let amount = round2(Number(body.amount));
  let ref = str(body.ref, 40);
  let merchant = str(body.merchant, 60);

  if (body.qrToken) {
    const inspected = inspectScannedBill(body.qrToken, target);
    if (!inspected.valid) throw new ApiError(400, inspected.reason || 'INVALID_BILL_QR', inspected.message);
    if (inspected.alreadyRecorded) throw new ApiError(409, 'BILL_ALREADY_RECORDED', 'This bill has already been recorded in your ledger.');
    billJti = inspected.bill.jti || null;
    billVerified = !!inspected.verified;
    billSource = inspected.kind;
    if (!title) title = inspected.bill.title;
    if (!Number.isFinite(amount) || amount <= 0) amount = round2(inspected.bill.amount);
    if (!ref) ref = inspected.bill.ref || inspected.bill.billId;
    if (!merchant) merchant = inspected.bill.merchant || '';
  }

  if (title.length < 2) throw new ApiError(400, 'INVALID_TITLE', 'Enter a bill title (at least 2 characters).');
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) {
    throw new ApiError(400, 'INVALID_AMOUNT', 'Enter a valid bill amount between ₹1 and ₹100,000.');
  }
  const category = BILL_CATEGORIES.includes(body.category) ? body.category : 'Canteen';
  const note = str(body.note, 140);
  let entryAt = Date.now();
  if (body.date) {
    const parsedDate = Date.parse(String(body.date));
    if (Number.isFinite(parsedDate)) {
      const dt = new Date(parsedDate);
      const nowD = new Date();
      dt.setHours(nowD.getHours(), nowD.getMinutes(), nowD.getSeconds(), 0);
      entryAt = dt.getTime();
    }
  }

  let billFile = null;
  if (body.file && body.file.dataBase64) {
    const rawName = path.basename(str(body.file.name, 140) || 'bill');
    const ext = (rawName.split('.').pop() || '').toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) throw new ApiError(400, 'UNSUPPORTED_FILE', 'Bill attachment must be a PDF, PNG, JPG or JPEG file.');
    let buf;
    try { buf = Buffer.from(String(body.file.dataBase64), 'base64'); } catch (_) { buf = Buffer.alloc(0); }
    if (!buf.length) throw new ApiError(400, 'EMPTY_FILE', 'The attached bill file is empty.');
    if (buf.length > MAX_FILE) throw new ApiError(413, 'FILE_TOO_LARGE', 'Bill file must be 6 MB or smaller.');
    const storedName = `bill_${nextSeq('billfile', 100)}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, storedName), buf);
    const mime = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg';
    billFile = {
      name: rawName, storedName, mime, size: buf.length, uploadedAt: Date.now(),
      ...(process.env.VERCEL ? { dataBase64: buf.toString('base64') } : {}),
    };
  }

  const iconMap = { Canteen: 'restaurant', Library: 'menu_book', 'Lab / Store': 'science', Transport: 'directions_bus', Hostel: 'apartment', Other: 'receipt_long' };
  const entryId = slugId('led');
  const detailParts = [category];
  if (merchant) detailParts.push(merchant);
  if (note) detailParts.push(note);
  const entry = {
    id: entryId,
    type: 'debit',
    title,
    detail: str(detailParts.join(' · '), 180),
    amount,
    at: entryAt,
    method: null,
    ref: ref || `BILL/${String(Math.floor(1000 + Math.random() * 9000))}`,
    icon: iconMap[category] || 'receipt_long',
    billSource,
    billVerified,
    billJti,
    billFile,
    recordedBy: user.name,
  };
  led.entries.push(entry);

  let receipt = null;
  if (body.status === 'paid') {
    const payRes = addPayment({
      target,
      amount,
      method: body.method || 'UPI',
      note: `Bill settled: ${title}`,
      req,
    });
    receipt = payRes.receipt;
  } else if (target.kind === 'live') {
    activity('ledger', `Bill added · ${title} (${formatInr(amount)})`, 'ledger');
  }

  audit(
    billSource === 'upload' ? 'ledger.bill_upload' : 'ledger.bill_scan',
    `${billVerified ? 'Verified bill QR' : billSource === 'upi' ? 'UPI bill QR' : 'Uploaded bill'} recorded · ${title} · ${formatInr(amount)} · ${body.status === 'paid' ? 'Paid' : 'Unpaid'}`,
    actor(user),
  );
  saveDb();
  sendJson(res, 200, {
    ok: true,
    entry,
    receipt,
    ledger: ledgerPayloadForRef(target),
  });
});

route('POST', '/api/ledger/bills/:entryId/download', ({ res, user, params }) => {
  requireUser(user, ['student', 'admin']);
  const target = ledgerTargetForUser(user);
  const led = ledgerObjForRef(target);
  const entry = led.entries.find((e) => e.id === params.entryId);
  if (!entry || !entry.billFile) throw new ApiError(404, 'BILL_FILE_NOT_FOUND', 'No bill attachment found for this entry.');
  const exp = Math.floor(Date.now() / 1000) + 120;
  const grant = `${user.role}:${user.id}`;
  const sig = billUrlSignature(entry.id, exp, grant);
  sendJson(res, 200, {
    url: `/api/ledger/bills/${encodeURIComponent(entry.id)}/file?exp=${exp}&grant=${encodeURIComponent(grant)}&sig=${sig}&owner=${encodeURIComponent(target.id)}`,
    expiresAt: exp * 1000,
    expiresIn: 120,
    name: entry.billFile.name,
  });
});

route('GET', '/api/ledger/bills/:entryId/file', ({ res, params, query }) => {
  const d = getDb();
  const exp = Number(query.exp);
  const grant = String(query.grant || '');
  const sig = String(query.sig || '');
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) {
    throw new ApiError(410, 'URL_EXPIRED', 'This bill link has expired. Open it again from Cafe Ledger.');
  }
  const expected = billUrlSignature(params.entryId, exp, grant);
  if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    throw new ApiError(403, 'INVALID_SIGNATURE', 'This bill download link is invalid.');
  }
  let entry = d.ledger.entries.find((e) => e.id === params.entryId);
  if (!entry && query.owner) {
    const c = d.cohort.find((s) => s.id === query.owner);
    entry = c?.ledger?.entries?.find((e) => e.id === params.entryId);
  }
  if (!entry || !entry.billFile) throw new ApiError(404, 'BILL_FILE_NOT_FOUND', 'Bill file not found.');
  const fullPath = path.join(UPLOAD_DIR, entry.billFile.storedName);
  let buf;
  if (fs.existsSync(fullPath)) {
    buf = fs.readFileSync(fullPath);
  } else if (entry.billFile.dataBase64) {
    buf = Buffer.from(entry.billFile.dataBase64, 'base64');
  } else {
    throw new ApiError(404, 'BILL_FILE_MISSING', 'Stored bill file is missing.');
  }
  const safeName = entry.billFile.name.replace(/[^\w.\- ]+/g, '_');
  send(res, 200, buf, {
    'Content-Type': entry.billFile.mime || 'application/octet-stream',
    'Content-Disposition': `inline; filename="${safeName}"`,
    'Cache-Control': 'private, max-age=60',
  });
});

function buildBillPayload(target) {
  const d = getDb();
  const payload = ledgerPayloadForRef(target);
  const paid = payload.running_balance <= 0.001;
  return {
    bill: {
      number: `STMT-${d.ledger.cycle.key.replace('-', '')}-${target.roll.slice(-3)}`,
      cycle: d.ledger.cycle,
      generatedAt: Date.now(),
      dueDate: d.ledger.cycle.dueDate,
      status: paid ? 'PAID' : payload.running_balance > 0 ? 'OUTSTANDING' : 'PAID',
      institution: d.institution.name,
      student: { name: target.name, roll: target.roll },
      opening: payload.opening_balance,
      purchases: payload.monthly_purchases,
      payments: payload.payments_allocated,
      closing: payload.running_balance,
      entries: payload.entries,
      receipts: payload.receipts,
    },
  };
}

function findTargetForLedgerRead(user, idOrMe) {
  if (user.role === 'student') {
    const own = ledgerTargetForUser(user);
    if (!idOrMe || idOrMe === 'me' || idOrMe === own.id || idOrMe === own.roll) return own;
    throw new ApiError(403, 'FORBIDDEN', 'Students can only view their own ledger.');
  }
  if (user.role === 'admin' || user.role === 'canteen') {
    const t = resolveStudent(idOrMe || 'me', user);
    if (!t) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
    return t;
  }
  throw new ApiError(403, 'FORBIDDEN', 'Your role cannot access ledger data.');
}

route('GET', '/api/ledger/me/bill', ({ res, user, query }) => {
  requireUser(user, ['student', 'admin', 'canteen']);
  const target = user.role === 'student' ? ledgerTargetForUser(user) : findTargetForLedgerRead(user, 'me');
  const payload = buildBillPayload(target);
  if (query.month && query.month !== payload.bill.cycle.key) {
    payload.bill.note = `Only the current cycle (${payload.bill.cycle.label}) is available in this simulation.`;
  }
  sendJson(res, 200, { ...payload, ledger: ledgerPayloadForRef(target) });
});

route('GET', '/api/ledger/me/bill.pdf', ({ res, user }) => {
  requireUser(user, ['student']);
  const d = getDb();
  const { bill } = buildBillPayload(ledgerTargetForUser(user));
  const lines = [
    `**Statement of Account · ${bill.cycle.label}**`,
    '',
    `Bill number : ${bill.number}`,
    `Student     : ${bill.student.name} (${bill.student.roll})`,
    `Generated   : ${fmtDateTime(bill.generatedAt)}`,
    `Due date    : ${fmtDate(bill.cycle.dueDate)}`,
    `Status      : ${bill.status}`,
    '',
    '**Summary**',
    `Opening balance      : ${formatInr(bill.opening)}`,
    `Purchases this cycle : ${formatInr(bill.purchases)}`,
    `Payments allocated   : ${formatInr(bill.payments)}`,
    `Closing amount due   : ${formatInr(bill.closing)}`,
    '',
    '**Entries**',
    ...bill.entries.slice().reverse().map((e) => `${fmtDate(e.at)}  ${e.type === 'credit' ? '+' : '-'}${formatInr(e.amount).padEnd(12)} ${e.title}`),
    '',
    'Payments can be made in full or in part at the canteen counter or in the Cafe Ledger screen.',
  ];
  const pdf = Buffer.from(makeSimplePdf(`${d.institution.name} — Cafe Ledger`, lines, {
    subtitle: 'Monthly statement generated by DIGITAL SMART ID (local simulation)',
    footer: `${d.institution.name} · DIGITAL SMART ID · Statement ${bill.number}`,
  }), 'latin1');
  audit('ledger.statement', `Monthly statement ${bill.number} downloaded`, actor(user));
  saveDb();
  send(res, 200, pdf, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${bill.number}.pdf"`,
  });
});

route('GET', '/api/ledger/:studentId', ({ res, user, params }) => {
  requireUser(user, ['student', 'admin', 'canteen']);
  const target = findTargetForLedgerRead(user, params.studentId);
  sendJson(res, 200, ledgerPayloadForRef(target));
});

route('POST', '/api/payment', async ({ req, res, user }) => {
  requireUser(user, ['student', 'canteen', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  let target;
  if (user.role === 'student') target = ledgerTargetForUser(user);
  else {
    target = resolveStudent(body.studentId, user);
    if (!target) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Select a valid student before recording a payment.');
  }
  const { receipt, newBalance, entry } = addPayment({ target, amount: body.amount, method: body.method, note: body.note, req });
  audit('ledger.payment', `Payment of ${formatInr(entry.amount)} via ${entry.method} recorded for ${target.roll} · ${receipt.number}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, receipt, ledger: ledgerPayloadForRef(target), balance: newBalance });
});
route('POST', '/api/ledger/pay', async (ctx) => {
  return routes.find((r) => r.method === 'POST' && r.regex.test('/api/payment')).handler(ctx);
});

route('GET', '/api/receipts/:id/pdf', ({ res, user, params }) => {
  requireUser(user, ['student', 'canteen', 'admin']);
  const d = getDb();
  let receipt = null;
  let owner = null;
  const liveR = d.ledger.receipts.find((r) => r.id === params.id || r.number === params.id);
  let ownerId = null;
  if (liveR) { receipt = liveR; owner = 'live'; ownerId = d.student.id; }
  if (!receipt) {
    for (const c of d.cohort) {
      const r = (c.ledger?.receipts || []).find((x) => x.id === params.id || x.number === params.id);
      if (r) { receipt = r; owner = 'cohort'; ownerId = c.id; break; }
    }
  }
  if (!receipt) throw new ApiError(404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
  if (user.role === 'student') {
    const own = ledgerTargetForUser(user);
    if (ownerId !== own.id) throw new ApiError(403, 'FORBIDDEN', 'You can only download your own receipts.');
  }
  const lines = [
    '**Payment Receipt**',
    '',
    `Receipt number : ${receipt.number}`,
    `Student        : ${receipt.studentName || d.student.name} (${receipt.studentRoll || d.student.roll_number})`,
    `Date           : ${fmtDateTime(receipt.at)}`,
    `Cycle          : ${receipt.cycleLabel || d.ledger.cycle.label}`,
    `Payment method : ${receipt.method}`,
    `Reference      : ${receipt.ref || '—'}`,
    '',
    `**Amount paid : ${formatInr(receipt.amount)}**`,
    `Balance after payment : ${formatInr(receipt.balanceAfter)}`,
    '',
    `Note: ${receipt.note || 'Allocated to outstanding dues'}`,
    '',
    'This is a computer-generated receipt from the local DIGITAL SMART ID simulation.',
  ];
  const pdf = Buffer.from(makeSimplePdf(`${d.institution.name} — Cafe Ledger`, lines, {
    subtitle: `Receipt ${receipt.number}`,
    footer: `${d.institution.name} · DIGITAL SMART ID · ${receipt.number}`,
  }), 'latin1');
  audit('ledger.receipt', `Receipt ${receipt.number} downloaded`, actor(user));
  saveDb();
  send(res, 200, pdf, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${receipt.number}.pdf"`,
  });
});

/* ---- canteen (POS, purchase, dues, lookup) ---- */

route('GET', '/api/canteen/items', ({ res, user }) => {
  requireUser(user);
  const d = getDb();
  sendJson(res, 200, { items: d.canteen.items });
});

route('GET', '/api/students/lookup', ({ res, user, query }) => {
  requireUser(user, ['faculty', 'canteen', 'admin']);
  const d = getDb();
  const q = str(query.q, 60).toLowerCase();
  const all = listStudents();
  const matches = (q ? all.filter((s) => s.roll.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.deptCode.toLowerCase().includes(q)) : all).slice(0, 8);
  const includeAttendance = user.role !== 'canteen';
  sendJson(res, 200, {
    results: matches.map((s) => {
      const copy = { ...s };
      if (!includeAttendance) delete copy.attendancePct;
      if (!includeAttendance) delete copy.belowThreshold;
      return copy;
    }),
  });
});

route('POST', '/api/purchase', async ({ req, res, user }) => {
  requireUser(user, ['canteen', 'admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const target = resolveStudent(body.studentId, user);
  if (!target) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Select a valid student before recording a purchase.');
  const requested = Array.isArray(body.items) ? body.items : [];
  if (!requested.length) throw new ApiError(400, 'NO_ITEMS', 'Add at least one canteen item to the bill.');
  const lines = [];
  let total = 0;
  for (const r of requested) {
    const item = d.canteen.items.find((i) => i.id === r.itemId);
    if (!item) throw new ApiError(400, 'UNKNOWN_ITEM', 'One of the selected items no longer exists.');
    if (!item.available) throw new ApiError(400, 'ITEM_UNAVAILABLE', `${item.name} is currently unavailable.`);
    const qty = Math.min(20, Math.max(1, parseInt(r.qty, 10) || 1));
    total += item.price * qty;
    lines.push({ itemId: item.id, name: item.name, price: item.price, qty, category: item.category, icon: item.icon });
  }
  const now = Date.now();
  const led = ledgerObjForRef(target);
  const first = lines[0];
  const title = lines.length === 1 ? (first.qty > 1 ? `${first.name} × ${first.qty}` : first.name) : `${first.name} + ${lines.length - 1} more`;
  const detail = lines.map((l) => `${l.qty} × ${l.name} (${formatInr(l.price)})`).join(' · ');
  const entry = {
    id: slugId('led'), type: 'debit', title, detail: str(detail, 180), amount: round2(total), at: now,
    method: null, icon: first.icon || 'restaurant', lines, recordedBy: user.name,
  };
  led.entries.push(entry);
  const balance = ledgerBalanceForRef(target);
  if (target.kind === 'live') {
    activity('ledger', `Canteen purchase · ${formatInr(entry.amount)}`, 'ledger');
    notify({
      title: 'Canteen purchase recorded',
      body: `${formatInr(entry.amount)} added to your cafe ledger for ${title}. Outstanding balance ${formatInr(balance)}.`,
      tone: 'info', icon: 'restaurant', kind: 'ledger',
    });
  }
  audit('ledger.purchase', `Purchase of ${formatInr(entry.amount)} recorded for ${target.roll} · ${title}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, entry, balance, student: studentLookupRow(target, user.role !== 'canteen'), ledger: ledgerPayloadForRef(target) });
});

route('GET', '/api/canteen/dues', ({ res, user }) => {
  requireUser(user, ['canteen', 'admin']);
  const all = listStudents().filter((s) => s.dues > 0.001).sort((a, b) => b.dues - a.dues);
  sendJson(res, 200, {
    totalOutstanding: totalCanteenDues(),
    count: all.length,
    students: all.slice(0, 60),
    generatedAt: Date.now(),
  });
});

/* ---- admin ---- */

route('GET', '/api/admin/dashboard', ({ res, user }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  const students = listStudents();
  const att = attendancePayload();
  sendJson(res, 200, {
    stats: {
      students_count: students.length,
      departments_count: new Set(students.map((s) => s.deptCode)).size,
      below_threshold_count: belowThresholdCount(),
      canteen_dues_total: totalCanteenDues(),
      at_risk_subjects: att.atRisk.length,
      threshold: att.threshold,
      dues_accounts: students.filter((s) => s.dues > 0.001).length,
      users_count: d.users.length,
    },
    institution: d.institution,
    settings: d.settings,
    recent_audit: d.audit.slice(0, 6),
    notices: d.notices.slice(0, 3),
    audit_chain: verifyAuditChain(),
    attendance_overview: att.overall,
    qrPublicKey: { alg: 'EdDSA', kid: d.keys.kid, fingerprint: d.keys.fingerprint },
  });
});

route('GET', '/api/admin/students', ({ res, user }) => {
  requireUser(user, ['admin']);
  const students = listStudents();
  const T = getDb().settings.minAttendancePercent;
  sendJson(res, 200, {
    students,
    total: students.length,
    belowThreshold: students.filter((s) => s.belowThreshold).length,
    withDues: students.filter((s) => s.dues > 0.001).length,
    departments: DEPARTMENTS,
    threshold: T,
  });
});

function sanitizeCohortFields(body, { partial = false } = {}) {
  const out = {};
  if (body.name !== undefined || !partial) {
    const name = str(body.name, 60);
    if (name.length < 2) throw new ApiError(400, 'INVALID_NAME', 'Student name is required (2–60 characters).');
    out.name = name;
  }
  if (body.deptCode !== undefined || !partial) {
    const dept = DEPARTMENTS.find((x) => x.code === String(body.deptCode || '').toUpperCase());
    if (!dept) throw new ApiError(400, 'INVALID_DEPARTMENT', 'Choose a valid department.');
    out.deptCode = dept.code;
    out.deptName = dept.name;
  }
  if (body.year !== undefined || !partial) {
    const year = ['First Year', 'Second Year', 'Third Year', 'Fourth Year'].includes(body.year) ? body.year : 'Second Year';
    out.year = year;
  }
  if (body.attendancePct !== undefined || !partial) {
    const pct = Number(body.attendancePct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new ApiError(400, 'INVALID_ATTENDANCE', 'Attendance must be between 0 and 100.');
    out.attendancePct = Math.round(pct * 10) / 10;
  }
  if (body.dues !== undefined || !partial) {
    const dues = Number(body.dues || 0);
    if (!Number.isFinite(dues) || dues < 0 || dues > 100000) throw new ApiError(400, 'INVALID_DUES', 'Opening dues must be between 0 and 100000.');
    out.dues = Math.round(dues * 100) / 100;
  }
  return out;
}

route('POST', '/api/admin/students', async ({ req, res, user }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const fields = sanitizeCohortFields(body);
  const roll = str(body.roll, 24).toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(roll)) throw new ApiError(400, 'INVALID_ROLL', 'Roll number must be 4–20 letters/digits.');
  if (listStudents().some((s) => s.roll.toUpperCase() === roll)) throw new ApiError(409, 'ROLL_EXISTS', 'A student with this roll number already exists.');
  const id = `coh_${nextSeq('student', 1)}`;
  const email = str(body.email, 120).toLowerCase();
  const st = {
    id, roll, ...fields, openingDues: fields.dues,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
    joinedAt: Date.now(), ledger: { entries: [], receipts: [] },
  };
  d.cohort.push(st);
  audit('student.create', `Student ${st.name} (${st.roll}) added to ${st.deptCode} · ${st.year}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, student: st, students: listStudents() });
});

route('PUT', '/api/admin/students/:id', async ({ req, res, user, params }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  if (!d.student.placeholder && params.id === d.student.id) throw new ApiError(400, 'LIVE_RECORD', 'The live student record is synced from the modules and cannot be edited here.');
  const st = d.cohort.find((s) => s.id === params.id);
  if (!st) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
  const body = await jsonBody(req);
  const fields = sanitizeCohortFields(body, { partial: true });
  Object.assign(st, fields);
  if (fields.dues !== undefined) st.openingDues = fields.dues;
  audit('student.update', `Student ${st.name} (${st.roll}) updated · ${Object.keys(fields).join(', ') || 'no changes'}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, student: st, students: listStudents() });
});

route('DELETE', '/api/admin/students/:id', ({ res, user, params }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  if (!d.student.placeholder && params.id === d.student.id) throw new ApiError(400, 'LIVE_RECORD', 'The live student record cannot be removed.');
  const idx = d.cohort.findIndex((s) => s.id === params.id);
  if (idx === -1) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
  const [st] = d.cohort.splice(idx, 1);
  audit('student.delete', `Student ${st.name} (${st.roll}) removed from the registry`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, students: listStudents() });
});

route('POST', '/api/admin/students/:id/remind', async ({ req, res, user, params }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const target = resolveStudent(params.id, user);
  if (!target) throw new ApiError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
  const type = body.type === 'attendance' ? 'attendance' : 'dues';
  let detail;
  if (type === 'dues') {
    const bal = ledgerBalanceForRef(target);
    if (bal <= 0.001) throw new ApiError(400, 'NO_DUES', `${target.name} has no outstanding dues.`);
    detail = `Fee reminder sent to ${target.roll} for ${formatInr(bal)} dues`;
    if (target.kind === 'live') {
      notify({
        title: 'Fee payment reminder',
        body: `Your cafe ledger has ${formatInr(bal)} outstanding. Please clear it at the counter or in Cafe Ledger before the due date.`,
        tone: 'warn', icon: 'campaign', kind: 'ledger',
      });
      activity('ledger', `Fee reminder sent by ${user.name}`, 'ledger');
    }
  } else {
    const pct = target.kind === 'live' ? attendancePayload().overall.pct : target.ref.attendancePct;
    const T = d.settings.minAttendancePercent;
    detail = `Attendance advisory sent to ${target.roll} (${pct}% vs ${T}% required)`;
    if (target.kind === 'live') {
      notify({
        title: 'Attendance advisory',
        body: `Your overall attendance is ${pct}% against the required ${T}%. Use the Bunk Manager to plan recovery classes.`,
        tone: 'warn', icon: 'campaign', kind: 'attendance',
      });
    }
  }
  audit('student.remind', detail, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, message: detail });
});

/* ---- admin: subjects ---- */

route('POST', '/api/admin/subjects', async ({ req, res, user }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const code = str(body.code, 12).toUpperCase();
  const name = str(body.name, 80);
  if (!/^[A-Z0-9]{2,10}$/.test(code)) throw new ApiError(400, 'INVALID_CODE', 'Subject code must be 2–10 letters/digits.');
  if (name.length < 3) throw new ApiError(400, 'INVALID_NAME', 'Subject name is required.');
  if (d.attendance.subjects.some((s) => s.code === code)) throw new ApiError(409, 'CODE_EXISTS', 'A subject with this code already exists.');
  const credits = Math.min(6, Math.max(1, parseInt(body.credits, 10) || 3));
  const subj = { id: `sub_${nextSeq('subject', 500)}`, code, name, faculty: str(body.faculty, 60) || 'To be assigned', credits, attended: 0, held: 0 };
  d.attendance.subjects.push(subj);
  audit('subject.create', `Subject ${code} ${name} added (${credits} credits)`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, subject: subj, attendance: attendancePayload() });
});

route('PUT', '/api/admin/subjects/:id', async ({ req, res, user, params }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const subj = d.attendance.subjects.find((s) => s.id === params.id);
  if (!subj) throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
  if (body.code !== undefined) {
    const code = str(body.code, 12).toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(code)) throw new ApiError(400, 'INVALID_CODE', 'Subject code must be 2–10 letters/digits.');
    if (d.attendance.subjects.some((s) => s.id !== subj.id && s.code === code)) throw new ApiError(409, 'CODE_EXISTS', 'Another subject already uses this code.');
    subj.code = code;
  }
  if (body.name !== undefined) {
    const name = str(body.name, 80);
    if (name.length < 3) throw new ApiError(400, 'INVALID_NAME', 'Subject name is required.');
    subj.name = name;
  }
  if (body.faculty !== undefined) subj.faculty = str(body.faculty, 60) || subj.faculty;
  if (body.credits !== undefined) subj.credits = Math.min(6, Math.max(1, parseInt(body.credits, 10) || subj.credits));
  if (body.attended !== undefined || body.held !== undefined) {
    const attended = Number(body.attended ?? subj.attended);
    const held = Number(body.held ?? subj.held);
    if (!Number.isInteger(attended) || !Number.isInteger(held) || attended < 0 || held < 0 || attended > held || held > 300) {
      throw new ApiError(400, 'INVALID_COUNTS', 'Counts must be whole numbers with 0 ≤ attended ≤ held ≤ 300.');
    }
    subj.attended = attended;
    subj.held = held;
  }
  audit('subject.update', `Subject ${subj.code} ${subj.name} updated`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, attendance: attendancePayload() });
});

route('DELETE', '/api/admin/subjects/:id', ({ res, user, params }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  const idx = d.attendance.subjects.findIndex((s) => s.id === params.id);
  if (idx === -1) throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
  const [subj] = d.attendance.subjects.splice(idx, 1);
  d.timetable.slots = d.timetable.slots.filter((slot) => slot.subjectId !== subj.id);
  audit('subject.delete', `Subject ${subj.code} ${subj.name} removed along with its timetable slots`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, attendance: attendancePayload() });
});

/* ---- admin: canteen items ---- */

route('POST', '/api/admin/canteen/items', async ({ req, res, user }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const name = str(body.name, 50);
  const price = Number(body.price);
  if (name.length < 2) throw new ApiError(400, 'INVALID_NAME', 'Item name is required.');
  if (!Number.isFinite(price) || price <= 0 || price > 5000) throw new ApiError(400, 'INVALID_PRICE', 'Price must be between ₹1 and ₹5000.');
  const category = ['Meals', 'Snacks', 'Beverages', 'Other'].includes(body.category) ? body.category : 'Snacks';
  const iconMap = { Meals: 'lunch_dining', Snacks: 'bakery_dining', Beverages: 'local_cafe', Other: 'restaurant' };
  const item = { id: `item_${nextSeq('item', 20)}`, name, price: round2(price), category, icon: iconMap[category], available: true };
  d.canteen.items.push(item);
  audit('canteen.item.create', `Canteen item ${name} added at ${formatInr(item.price)}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, item, items: d.canteen.items });
});

route('PUT', '/api/admin/canteen/items/:id', async ({ req, res, user, params }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const item = d.canteen.items.find((i) => i.id === params.id);
  if (!item) throw new ApiError(404, 'ITEM_NOT_FOUND', 'Canteen item not found.');
  if (body.name !== undefined) {
    const name = str(body.name, 50);
    if (name.length < 2) throw new ApiError(400, 'INVALID_NAME', 'Item name is required.');
    item.name = name;
  }
  if (body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0 || price > 5000) throw new ApiError(400, 'INVALID_PRICE', 'Price must be between ₹1 and ₹5000.');
    item.price = round2(price);
  }
  if (body.category !== undefined && ['Meals', 'Snacks', 'Beverages', 'Other'].includes(body.category)) item.category = body.category;
  if (body.available !== undefined) item.available = !!body.available;
  audit('canteen.item.update', `Canteen item ${item.name} updated · ${formatInr(item.price)} · ${item.available ? 'available' : 'unavailable'}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, item, items: d.canteen.items });
});

route('DELETE', '/api/admin/canteen/items/:id', ({ res, user, params }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  const idx = d.canteen.items.findIndex((i) => i.id === params.id);
  if (idx === -1) throw new ApiError(404, 'ITEM_NOT_FOUND', 'Canteen item not found.');
  const [item] = d.canteen.items.splice(idx, 1);
  audit('canteen.item.delete', `Canteen item ${item.name} removed from the menu`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, items: d.canteen.items });
});

/* ---- admin: users, logs, notices, settings ---- */

route('GET', '/api/admin/users', ({ res, user }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  sendJson(res, 200, { users: d.users.map(userPublic), roles: ROLE_LABELS });
});

route('POST', '/api/admin/users', async ({ req, res, user }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const name = str(body.name, 60);
  const email = str(body.email, 120).toLowerCase();
  const role = str(body.role, 20);
  const password = String(body.password || '');
  if (name.length < 2) throw new ApiError(400, 'INVALID_NAME', 'Full name is required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
  if (!ROLE_LABELS[role]) throw new ApiError(400, 'INVALID_ROLE', 'Choose a valid role.');
  if (password.length < 6) throw new ApiError(400, 'WEAK_PASSWORD', 'Password must be at least 6 characters.');
  if (d.users.some((u) => (u.identifiers || []).some((id) => id.toLowerCase() === email))) throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
  const newUser = {
    id: slugId('u'), role, name, title: `${ROLE_LABELS[role]} · ${d.institution.name}`,
    identifiers: [email], password: hashPassword(password), core: false,
  };
  d.users.push(newUser);
  audit('user.create', `${ROLE_LABELS[role]} account created for ${name} (${email})`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, user: userPublic(newUser), users: d.users.map(userPublic) });
});

route('DELETE', '/api/admin/users/:id', ({ res, user, params }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  if (params.id === user.id) throw new ApiError(400, 'SELF_DELETE', 'You cannot remove the account you are signed in with.');
  const target = d.users.find((u) => u.id === params.id);
  if (!target) throw new ApiError(404, 'USER_NOT_FOUND', 'Account not found.');
  if (target.core) throw new ApiError(400, 'CORE_ACCOUNT', 'The primary administrator account cannot be removed.');
  d.users = d.users.filter((u) => u.id !== params.id);
  for (const [sid, sess] of Object.entries(d.sessions)) {
    if (sess.userId === params.id) delete d.sessions[sid];
  }
  audit('user.delete', `${ROLE_LABELS[target.role]} account removed for ${target.name}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, users: d.users.map(userPublic) });
});

const LOG_CATEGORIES = {
  auth: ['auth.'],
  id: ['id.'],
  attendance: ['attendance.'],
  ledger: ['ledger.', 'canteen.purchase'],
  vault: ['doc.', 'apaar.'],
  admin: ['admin.', 'settings.', 'student.', 'subject.', 'canteen.item', 'user.', 'profile.'],
};

function filterLogs(d, { category, q, status } = {}) {
  let logs = d.audit;
  if (category && category !== 'all') {
    const prefixes = LOG_CATEGORIES[category] || [category];
    logs = logs.filter((l) => prefixes.some((p) => l.action.startsWith(p)));
  }
  if (status && status !== 'all') logs = logs.filter((l) => l.status === status);
  if (q) {
    const needle = String(q).toLowerCase();
    logs = logs.filter((l) => [l.actor, l.action, l.detail, l.ref, l.id].join(' ').toLowerCase().includes(needle));
  }
  return logs;
}

route('GET', '/api/admin/logs', ({ res, user, query }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  const filtered = filterLogs(d, query);
  const limit = Math.min(300, Math.max(1, parseInt(query.limit, 10) || 80));
  sendJson(res, 200, { logs: filtered.slice(0, limit), total: filtered.length, audit_chain: verifyAuditChain() });
});

route('GET', '/api/admin/logs/export', ({ res, user, query }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  const logs = filterLogs(d, query);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['id', 'timestamp', 'actor', 'role', 'action', 'status', 'ref', 'detail', 'prev_hash', 'hash'];
  const rows = logs.map((l) => [l.id, new Date(l.at).toISOString(), l.actor, l.role, l.action, l.status, l.ref, l.detail, l.prev, l.hash].map(esc).join(','));
  const csv = `\uFEFF${header.map(esc).join(',')}\r\n${rows.join('\r\n')}\r\n`;
  audit('admin.export', `Audit logs exported · ${logs.length} entries`, actor(user));
  saveDb();
  send(res, 200, csv, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="audit-logs-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
});

route('POST', '/api/admin/notice', async ({ req, res, user }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const title = str(body.title, 70);
  const message = str(body.message, 320);
  if (title.length < 3) throw new ApiError(400, 'INVALID_TITLE', 'Notice title must be at least 3 characters.');
  if (message.length < 5) throw new ApiError(400, 'INVALID_MESSAGE', 'Notice message must be at least 5 characters.');
  const notice = { id: slugId('notice'), title, message, at: Date.now(), by: user.name };
  d.notices.unshift(notice);
  if (d.notices.length > 20) d.notices.length = 20;
  notify({ title: `Notice · ${title}`, body: message, tone: 'info', icon: 'campaign', kind: 'notice' });
  audit('admin.notice', `Notice broadcast: "${title}"`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, notice, notices: d.notices });
});

route('GET', '/api/admin/settings', ({ res, user }) => {
  requireUser(user, ['admin']);
  const d = getDb();
  sendJson(res, 200, { settings: d.settings, institution: d.institution, departments: DEPARTMENTS, roles: ROLE_LABELS, qrPublicKey: { alg: 'EdDSA', kid: d.keys.kid, fingerprint: d.keys.fingerprint } });
});

route('PUT', '/api/admin/settings', async ({ req, res, user }) => {
  requireUser(user, ['admin']);
  const body = await jsonBody(req);
  const d = getDb();
  const changes = [];
  if (body.minAttendancePercent !== undefined) {
    const v = Number(body.minAttendancePercent);
    if (!Number.isFinite(v) || v < 50 || v > 95) throw new ApiError(400, 'INVALID_THRESHOLD', 'Minimum attendance must be between 50% and 95%.');
    if (d.settings.minAttendancePercent !== Math.round(v)) {
      d.settings.minAttendancePercent = Math.round(v);
      changes.push(`threshold → ${d.settings.minAttendancePercent}%`);
    }
  }
  if (body.qrTtlSeconds !== undefined) {
    const v = Number(body.qrTtlSeconds);
    if (!Number.isFinite(v) || v < 30 || v > 600) throw new ApiError(400, 'INVALID_TTL', 'QR validity must be between 30 and 600 seconds.');
    if (d.settings.qrTtlSeconds !== Math.round(v)) {
      d.settings.qrTtlSeconds = Math.round(v);
      changes.push(`QR TTL → ${d.settings.qrTtlSeconds}s`);
    }
  }
  if (body.academicYear !== undefined) {
    const v = str(body.academicYear, 16);
    if (v.length < 4) throw new ApiError(400, 'INVALID_YEAR', 'Academic year is required.');
    if (d.settings.academicYear !== v) { d.settings.academicYear = v; changes.push(`academic year → ${v}`); }
  }
  if (body.currentSemester !== undefined) {
    const v = str(body.currentSemester, 30);
    if (v.length < 3) throw new ApiError(400, 'INVALID_SEMESTER', 'Semester is required.');
    if (d.settings.currentSemester !== v) {
      d.settings.currentSemester = v;
      d.attendance.semester = v;
      d.student.semester = v;
      changes.push(`semester → ${v}`);
    }
  }
  if (body.institution && typeof body.institution === 'object') {
    const inst = body.institution;
    if (inst.name !== undefined) {
      const v = str(inst.name, 80);
      if (v.length < 3) throw new ApiError(400, 'INVALID_INSTITUTION', 'Institution name is required.');
      if (d.institution.name !== v) { d.institution.name = v; d.student.institution = v; changes.push('institution name'); }
    }
    if (inst.short !== undefined) d.institution.short = str(inst.short, 10).toUpperCase() || d.institution.short;
    if (inst.city !== undefined) d.institution.city = str(inst.city, 60) || d.institution.city;
    if (inst.motto !== undefined) d.institution.motto = str(inst.motto, 90) || d.institution.motto;
  }
  if (!changes.length) {
    sendJson(res, 200, { ok: true, changed: false, settings: d.settings, institution: d.institution });
    return;
  }
  audit('settings.update', `System settings updated · ${changes.join(' · ')}`, actor(user));
  saveDb();
  sendJson(res, 200, { ok: true, changed: true, settings: d.settings, institution: d.institution, changes });
});

/* ---- workspace reset (admin only) ---- */

route('POST', '/api/demo/reset', async ({ res, user }) => {
  requireUser(user, ['admin']);
  resetDb();
  audit('workspace.reset', 'Workspace cleared to clean initial state', actor(user));
  saveDb();
  // wait for the snapshot to land in Supabase before confirming (best-effort)
  try { await flushSync(); } catch (_) { /* local cache is already saved */ }
  sendJson(res, 200, { ok: true, seededAt: getDb().meta.seededAt, persistence: persistenceInfo() });
});

/* --------------------------- static files -------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, urlPath) {
  let rel = urlPath;
  if (rel === '/' || rel === '' || rel === '/index.html') {
    res.writeHead(302, { Location: '/app/index.html' });
    res.end();
    return;
  }
  if (rel === '/app' || rel === '/app/') {
    rel = '/app/index.html';
  }
  if (rel === '/app/login' || rel === '/app/login.html') {
    res.writeHead(302, { Location: '/app/index.html' });
    res.end();
    return;
  }
  if (rel === '/verify' || rel === '/verify/') {
    res.writeHead(302, { Location: '/app/verify.html' });
    res.end();
    return;
  }
  // pretty URL: /app/dashboard → /app/dashboard.html
  if (/^\/app\/[a-z0-9-]+$/i.test(rel)) rel = `${rel}.html`;

  let decoded;
  try { decoded = decodeURIComponent(rel); } catch (_) { sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Malformed URL.' }); return; }
  const filePath = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    sendJson(res, 403, { error: 'FORBIDDEN', message: 'Forbidden path.' });
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      const accept = String(req.headers.accept || '');
      if (accept.includes('text/html')) {
        const notFound = path.join(PUBLIC_DIR, 'app', '404.html');
        if (fs.existsSync(notFound)) { send(res, 404, fs.readFileSync(notFound), { 'Content-Type': 'text/html; charset=utf-8' }); return; }
      }
      sendJson(res, 404, { error: 'NOT_FOUND', message: 'Resource not found.' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.woff2' ? 'public, max-age=86400' : 'no-cache',
    };
    res.writeHead(200, { 'Content-Length': stat.size, 'X-Content-Type-Options': 'nosniff', ...headers });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

/* --------------------------- HTTP handler -------------------------- */

let bootPromise = null;
let bootInfo = null;

export async function ensureBoot() {
  if (!bootPromise) {
    bootPromise = (async () => {
      ensureDirs();
      bootInfo = await initPersistence();
      ensureConfiguredAccounts();
      return bootInfo;
    })().catch((err) => {
      bootPromise = null;
      throw err;
    });
  }
  return bootPromise;
}

export async function handleRequest(req, res) {
  try {
    await ensureBoot();
  } catch (err) {
    console.error('[boot] failed to initialise server:', err);
    if (!res.writableEnded) {
      sendJson(res, 500, {
        error: 'BOOT_FAILED',
        message: 'Server failed to initialize. Check environment variables and database configuration.',
      });
    }
    return;
  }
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (_) {
    sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Malformed request.' });
    return;
  }
  const pathname = url.pathname;
  const method = req.method === 'HEAD' ? 'GET' : req.method;

  if (!pathname.startsWith('/api/')) {
    if (method !== 'GET') { sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }); return; }
    serveStatic(req, res, pathname);
    return;
  }

  if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }

  // On serverless (Vercel), pull fresh state if another instance wrote to Supabase.
  if (process.env.VERCEL) {
    await refreshPersistenceIfRemote();
  }

  // On serverless (Vercel), flush Supabase sync before ending the response so writes aren't lost on freeze.
  let pendingEnd = null;
  if (process.env.VERCEL && method !== 'GET') {
    const origEnd = res.end.bind(res);
    res.end = (...args) => {
      pendingEnd = Promise.race([flushSync(), new Promise((r) => setTimeout(r, 4000))])
        .catch(() => {})
        .finally(() => origEnd(...args));
      return res;
    };
  }

  const ctx = { req, res, method, pathname, query: Object.fromEntries(url.searchParams.entries()), params: {}, body: null, user: null, sid: null };
  try {
    const session = getSession(req);
    if (session) { ctx.user = session.user; ctx.sid = session.sid; }
    let matched = null;
    let matchedParams = null;
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.regex.exec(pathname);
      if (m) {
        matched = r;
        matchedParams = {};
        r.keys.forEach((k, i) => { matchedParams[k] = decodeURIComponent(m[i + 1]); });
        break;
      }
    }
    if (!matched) throw new ApiError(404, 'NOT_FOUND', `No API route for ${method} ${pathname}.`);
    ctx.params = matchedParams;
    await matched.handler(ctx);
    if (method !== 'GET' && ctx.user && !ctx.res.writableEnded) saveDb();
  } catch (err) {
    if (!res.writableEnded) {
      if (err instanceof ApiError) {
        sendJson(res, err.status, { error: err.code, message: err.message, ...err.extra });
      } else {
        console.error(`[api] ${method} ${pathname} failed:`, err);
        sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' });
      }
    }
  } finally {
    if (pendingEnd) await pendingEnd;
    const ms = Date.now() - started;
    if (process.env.LOG_REQUESTS) console.log(`${method} ${pathname} → ${res.statusCode} (${ms}ms)`);
  }
}

/* ------------------------------ boot ------------------------------- */

const isMain = !process.env.VERCEL && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const server = http.createServer(handleRequest);
  const boot = await ensureBoot();
  server.listen(PORT, HOST, () => {
    const d = getDb();
    const p = persistenceInfo();
    console.log('');
    console.log('  DIGITAL SMART ID — campus identity platform backend');
    console.log(`  App       : http://localhost:${PORT}/ (redirects to /app/index.html)`);
    console.log(`  API       : http://localhost:${PORT}/api/health`);
    console.log(`  Storage   : ${path.relative(process.cwd(), DATA_DIR) || DATA_DIR} (local cache + uploads)`);
    console.log(`  Database  : ${p.mode}${p.projectRef ? ` · Supabase project ${p.projectRef}` : ''}${boot.source ? ` · ${boot.source}` : ''}`);
    console.log(`  Ed25519   : kid ${d.keys.kid} · fingerprint ${d.keys.fingerprint}`);
    console.log('');
  });
}

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    saveDb();
    await Promise.race([flushSync(), new Promise((r) => setTimeout(r, 2500))]);
  } catch (_) { /* ignore */ }
  process.exit(0);
}
if (isMain) {
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
