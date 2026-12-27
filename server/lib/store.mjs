/* ------------------------------------------------------------------
   DIGITAL SMART ID — simulated backend data store
   A JSON file acts as the database. Every write is persisted to disk.

   Security notes (demo-scale but real mechanics):
   - Passwords are salted + PBKDF2-hashed (never stored in plain text).
   - APAAR numbers are encrypted at rest with AES-256-GCM.
   - Audit entries are chained with SHA-256 (each entry commits to the
     previous entry's hash, so edits break the chain).
   ------------------------------------------------------------------ */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import './env.mjs';
import { createKeyMaterial } from './credential.mjs';
import { makeSimplePdf } from './pdf.mjs';
import {
  supabaseConfig, pullState, pullStateIfNewer, hasPendingSync, pushState, configureSync, scheduleSync, flushSync, markLocalMode, markSupabaseMode,
} from './supabase.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_DIR = path.resolve(__dirname, '..');
export const IS_VERCEL = Boolean(process.env.VERCEL);
export const DATA_DIR = IS_VERCEL ? path.join('/tmp', 'dsid-data') : path.join(SERVER_DIR, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const DB_FILE = path.join(DATA_DIR, 'db.json');

export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

const DB_VERSION = 5;
let db = null;

/* ----------------------------- helpers ----------------------------- */

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 32, 'sha256').toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, record) {
  if (!record) return false;
  const candidate = crypto.pbkdf2Sync(String(password), record.salt, 120000, 32, 'sha256');
  const expected = Buffer.from(record.hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function encryptSecret(plain, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

export function decryptSecret(enc, keyHex) {
  try {
    const key = Buffer.from(keyHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(enc.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(enc.ct, 'base64')), decipher.final()]).toString('utf8');
  } catch (_) {
    return null;
  }
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function nextSeq(key, start = 1) {
  const d = getDb();
  d.sequence[key] = (d.sequence[key] || start) + 1;
  return d.sequence[key];
}

export function slugId(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

/* --------------------------- audit chain --------------------------- */

function auditHash(prev, e) {
  return crypto
    .createHash('sha256')
    .update([prev, e.id, e.at, e.actor, e.role, e.action, e.status, e.ref, e.detail].join('|'))
    .digest('hex');
}

function appendAudit(d, entry) {
  const prev = d.auditHead || 'GENESIS';
  entry.prev = prev;
  entry.hash = auditHash(prev, entry);
  d.auditHead = entry.hash;
  d.audit.unshift(entry);
  if (d.audit.length > 500) d.audit.length = 500;
  return entry;
}

export function audit(action, detail, opts = {}) {
  const d = getDb();
  return appendAudit(d, {
    id: `aud_${nextSeq('audit', 1000)}`,
    at: Date.now(),
    actor: opts.actor || 'System',
    role: opts.role || 'system',
    action,
    detail,
    status: opts.status || 'ok',
    ref: crypto.randomBytes(4).toString('hex'),
  });
}

export function verifyAuditChain(d = getDb()) {
  // walk newest → oldest checking each entry's prev pointer
  const list = d.audit;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const expectedPrev = i === list.length - 1 ? 'GENESIS' : list[i + 1].hash;
    if (e.prev !== expectedPrev) return { ok: false, brokenAt: e.id };
    if (auditHash(e.prev, e) !== e.hash) return { ok: false, brokenAt: e.id };
  }
  if (list.length && d.auditHead !== list[0].hash) return { ok: false, brokenAt: 'head' };
  return { ok: true, count: list.length, head: d.auditHead || 'GENESIS' };
}

export function activity(type, text, page = 'dashboard') {
  const d = getDb();
  const entry = { id: slugId('act'), type, text, page, at: Date.now() };
  d.activity.unshift(entry);
  if (d.activity.length > 40) d.activity.length = 40;
  return entry;
}

export function notify({ title, body, tone = 'info', icon = 'notifications', kind = 'general' }) {
  const d = getDb();
  const entry = { id: slugId('ntf'), title, body, tone, icon, kind, at: Date.now(), read: false };
  d.notifications.unshift(entry);
  if (d.notifications.length > 60) d.notifications.length = 60;
  return entry;
}

/* ------------------------------ seed ------------------------------- */

const DEPARTMENTS = [
  { code: 'CSE', name: 'Computer Science & Engineering' },
  { code: 'ECE', name: 'Electronics & Communication Engineering' },
  { code: 'ME', name: 'Mechanical Engineering' },
  { code: 'CIVIL', name: 'Civil Engineering' },
  { code: 'EEE', name: 'Electrical & Electronics Engineering' },
  { code: 'IT', name: 'Information Technology' },
];

const FIRST_NAMES = [
  'Aditi', 'Rohan', 'Ishita', 'Kabir', 'Ananya', 'Vivaan', 'Diya', 'Arjun', 'Saanvi', 'Reyansh',
  'Myra', 'Advait', 'Kiara', 'Dhruv', 'Tara', 'Aryan', 'Navya', 'Ishaan', 'Riya', 'Karan',
  'Meera', 'Yash', 'Sara', 'Om', 'Nisha', 'Pranav', 'Kavya', 'Siddharth', 'Aisha', 'Rahul',
  'Tanvi', 'Varun', 'Pooja', 'Nikhil', 'Sneha', 'Harsh', 'Riddhi', 'Manav', 'Anjali', 'Dev',
  'Shreya', 'Aman', 'Bhavya', 'Rohit', 'Nandini', 'Sahil', 'Ira', 'Kunal', 'Lavanya', 'Neel',
];

const LAST_NAMES = [
  'Sharma', 'Verma', 'Iyer', 'Nair', 'Patel', 'Deshmukh', 'Kulkarni', 'Reddy', 'Menon', 'Gupta',
  'Joshi', 'Rao', 'Choudhary', 'Pillai', 'Mehta', 'Bhatt', 'Singh', 'Das', 'Kapoor', 'Sengupta',
];

export const ROLE_LABELS = {
  student: 'Student',
  faculty: 'Faculty / Verifier',
  canteen: 'Canteen Staff',
  admin: 'Administrator',
};

const CATEGORIES = [
  { id: 'passport_photo', label: 'Passport / ID Photograph', short: 'Photograph', icon: 'account_box', essential: true },
  { id: 'admission_receipt', label: 'Admission / Fee Receipt', short: 'Fee Receipt', icon: 'receipt_long', essential: true },
  { id: 'marksheet_tc', label: 'Previous Marksheet / Transfer Certificate', short: 'Marksheet / TC', icon: 'history_edu', essential: true },
  { id: 'govt_id_apaar', label: 'Government ID / Aadhaar / APAAR Proof', short: 'Govt ID / APAAR', icon: 'fingerprint', essential: true },
  { id: 'blood_medical', label: 'Blood Group / Medical Certificate', short: 'Medical Record', icon: 'health_and_safety', essential: false },
  { id: 'signature', label: 'Signature Specimen', short: 'Signature', icon: 'draw', essential: false },
  { id: 'other', label: 'Other Supporting Document', short: 'Supporting Doc', icon: 'description', essential: false },
];

export { CATEGORIES as categories, DEPARTMENTS };

export function categoryLabel(id) {
  return (CATEGORIES.find((c) => c.id === id) || CATEGORIES[CATEGORIES.length - 1]).label;
}

function buildCohort(now) {
  const rand = mulberry32(20261227);
  const cohort = [];
  const used = new Set();
  for (let i = 0; i < 127; i++) {
    let first;
    let last;
    let name;
    let guard = 0;
    do {
      first = FIRST_NAMES[Math.floor(rand() * FIRST_NAMES.length)];
      last = LAST_NAMES[Math.floor(rand() * LAST_NAMES.length)];
      name = `${first} ${last}`;
      guard++;
    } while (used.has(name) && guard < 60);
    used.add(name);

    const dept = DEPARTMENTS[Math.floor(rand() * DEPARTMENTS.length)];
    const pct = Math.round((56 + rand() * 42) * 10) / 10;
    const r = rand();
    let dues = 0;
    if (r > 0.42) dues = Math.round(r > 0.86 ? 320 + rand() * 580 : 30 + rand() * 290);
    const year = ['Second Year', 'Third Year', 'Fourth Year'][i % 3];
    cohort.push({
      id: `coh_${String(i + 1).padStart(3, '0')}`,
      name,
      roll: `AIT22${dept.code}${String(101 + i)}`,
      deptCode: dept.code,
      deptName: dept.name,
      year,
      attendancePct: pct,
      dues,
      openingDues: dues,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${i % 7}@aurora.edu.in`,
      joinedAt: now - (120 + i * 3) * DAY,
      ledger: { entries: [], receipts: [] },
    });
  }
  return cohort;
}

function buildTimetable() {
  const slots = [
    ['mon', '09:00', '09:55', 'sub_cs501', 'LH-204', 'present'],
    ['mon', '10:00', '10:55', 'sub_cs502', 'LH-204', 'present'],
    ['mon', '11:15', '12:10', 'sub_cs503', 'LH-102', null],
    ['mon', '12:15', '13:10', 'sub_cs504', 'LH-102', null],
    ['tue', '09:00', '09:55', 'sub_cs502', 'LH-204', 'present'],
    ['tue', '10:00', '10:55', 'sub_cs504', 'LH-204', 'absent'],
    ['tue', '11:15', '12:10', 'sub_cs501', 'LH-201', 'present'],
    ['tue', '14:00', '15:30', 'sub_cs505', 'Lab-3', null],
    ['wed', '09:00', '09:55', 'sub_cs503', 'LH-102', 'present'],
    ['wed', '10:00', '10:55', 'sub_cs501', 'LH-102', null],
    ['wed', '11:15', '12:10', 'sub_cs502', 'LH-204', null],
    ['wed', '12:15', '13:10', 'sub_cs504', 'LH-204', 'absent'],
    ['thu', '09:00', '09:55', 'sub_cs504', 'LH-201', 'present'],
    ['thu', '10:00', '10:55', 'sub_cs503', 'LH-201', 'present'],
    ['thu', '11:15', '12:10', 'sub_cs501', 'LH-204', 'present'],
    ['thu', '14:00', '15:30', 'sub_cs505', 'Lab-3', null],
    ['fri', '09:00', '09:55', 'sub_cs502', 'LH-102', null],
    ['fri', '10:00', '10:55', 'sub_cs503', 'LH-102', null],
    ['fri', '11:15', '12:10', 'sub_cs504', 'LH-102', 'present'],
    ['fri', '12:15', '13:10', 'sub_cs501', 'LH-204', null],
    ['sat', '09:00', '10:30', 'sub_cs505', 'Lab-3', null],
    ['sat', '10:45', '11:40', 'sub_cs502', 'LH-204', null],
  ];
  return {
    days: [
      { id: 'mon', label: 'Monday', short: 'Mon' },
      { id: 'tue', label: 'Tuesday', short: 'Tue' },
      { id: 'wed', label: 'Wednesday', short: 'Wed' },
      { id: 'thu', label: 'Thursday', short: 'Thu' },
      { id: 'fri', label: 'Friday', short: 'Fri' },
      { id: 'sat', label: 'Saturday', short: 'Sat' },
    ],
    slots: slots.map((s, i) => ({
      id: `slot_${String(i + 1).padStart(2, '0')}`,
      day: s[0],
      start: s[1],
      end: s[2],
      subjectId: s[3],
      room: s[4],
      status: s[5],
    })),
  };
}

function currentCycle(now) {
  const d = new Date(now);
  const monthLabel = d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const shortLabel = d.toLocaleString('en-US', { month: 'short' });
  const due = new Date(d.getFullYear(), d.getMonth() + 1, 10, 23, 59, 0);
  return {
    key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    label: monthLabel,
    shortLabel,
    dueDate: due.toISOString(),
  };
}

function seedAuditHistory(now) {
  // oldest → newest, then reversed for storage
  const rows = [
    { id: 'aud_seed_01', at: now - 4 * DAY, actor: 'Dr. Meera Nair', role: 'admin', action: 'auth.login', detail: 'Signed in to the administration console', status: 'ok', ref: 'd41c9a02' },
    { id: 'aud_seed_02', at: now - 3 * DAY - 4 * HOUR, actor: 'Dr. Meera Nair', role: 'admin', action: 'settings.update', detail: 'Attendance policy set · minimum 75% for B.Tech Semester V', status: 'ok', ref: '7c41a9e2' },
    { id: 'aud_seed_03', at: now - 2 * DAY - 3 * HOUR, actor: 'Aarav Sharma', role: 'student', action: 'auth.login', detail: 'Signed in with institutional credentials', status: 'ok', ref: '9f0b6e37' },
    { id: 'aud_seed_04', at: now - 2 * DAY - 2 * HOUR, actor: 'Aarav Sharma', role: 'student', action: 'doc.upload', detail: 'Uploaded Admission Fee Receipt.pdf · category admission_receipt', status: 'ok', ref: '41d8c2ab' },
    { id: 'aud_seed_05', at: now - 2 * DAY, actor: 'Aarav Sharma', role: 'student', action: 'attendance.mark', detail: 'Operating Systems marked Present via timetable', status: 'ok', ref: '58f2e7c1' },
    { id: 'aud_seed_06', at: now - 1 * DAY - 1 * HOUR, actor: 'Aarav Sharma', role: 'student', action: 'ledger.payment', detail: 'UPI payment of ₹150.00 allocated · RCPT-0042', status: 'ok', ref: 'b28e5d10' },
    { id: 'aud_seed_07', at: now - 20 * HOUR, actor: 'Dr. Meera Nair', role: 'admin', action: 'id.verify', detail: 'Credential verified for AIT22CS042 · signature valid', status: 'ok', ref: 'e93c7f54' },
  ];
  let prev = 'GENESIS';
  const chained = rows.map((r) => {
    const e = { ...r, prev };
    e.hash = auditHash(prev, e);
    prev = e.hash;
    return e;
  });
  return { audit: chained.reverse(), auditHead: prev };
}

function buildEmptyTimetable() {
  return {
    days: [
      { id: 'mon', label: 'Monday', short: 'Mon' },
      { id: 'tue', label: 'Tuesday', short: 'Tue' },
      { id: 'wed', label: 'Wednesday', short: 'Wed' },
      { id: 'thu', label: 'Thursday', short: 'Thu' },
      { id: 'fri', label: 'Friday', short: 'Fri' },
      { id: 'sat', label: 'Saturday', short: 'Sat' },
    ],
    slots: [],
  };
}

function buildSeed() {
  const now = Date.now();
  const keys = createKeyMaterial();
  const secrets = {
    apaarKey: crypto.randomBytes(32).toString('hex'),
    docUrlKey: crypto.randomBytes(32).toString('hex'),
  };
  const cycle = currentCycle(now);

  const adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = String(process.env.ADMIN_PASSWORD || '');
  const adminName = String(process.env.ADMIN_NAME || 'Administrator').trim() || 'Administrator';
  const adminIdentifiers = adminEmail ? [adminEmail, 'admin'] : ['admin'];
  if (!adminEmail || !adminPassword) {
    throw new Error('Missing ADMIN_EMAIL or ADMIN_PASSWORD in .env (copy .env.example to .env and configure them).');
  }

  return {
    meta: {
      version: DB_VERSION,
      createdAt: now,
      seededAt: now,
      demo: false,
      app: 'DIGITAL SMART ID',
    },
    keys,
    secrets,
    sessions: {},
    users: [
      {
        id: 'u_admin', role: 'admin', name: adminName, title: 'System Administrator',
        identifiers: adminIdentifiers,
        password: hashPassword(adminPassword), core: true,
      },
    ],
    institution: {
      name: 'Your Institution',
      short: 'CAMPUS',
      city: '',
      motto: '',
    },
    settings: {
      minAttendancePercent: 75,
      academicYear: '2026–27',
      currentSemester: 'Semester I',
      qrTtlSeconds: 120,
      digilocker: { enabled: false, clientId: '', mode: 'simulated-consent' },
      payments: { mode: 'simulated', gateway: 'Campus Wallet' },
    },
    student: {
      id: 'stu_001',
      placeholder: true,
      user_id: null,
      name: 'Unassigned',
      roll_number: 'UNASSIGNED',
      year: '',
      semester: 'Semester I',
      department_code: '',
      department_name: '',
      degree: '',
      institution: 'Your Institution',
      email: '',
      phone: '',
      photo: null,
      blood_group: '',
      valid_till: '',
      issued_on: '',
      mentor: '',
      apaar: {
        linked: false,
        enc: null,
        lastSyncedAt: null,
        provider: null,
      },
    },
    attendance: {
      degree: '',
      semester: 'Semester I',
      syncedAt: null,
      syncedFrom: [],
      subjects: [],
    },
    timetable: buildEmptyTimetable(),
    documents: [],
    ledger: {
      cycle,
      entries: [],
      receipts: [],
    },
    canteen: {
      items: [],
    },
    notices: [],
    notifications: [],
    activity: [],
    audit: [],
    auditHead: 'GENESIS',
    credentials: {},
    cohort: [],
    sequence: { audit: 1, receipt: 1, document: 1, item: 1, student: 1, subject: 1 },
  };
}

/* --------------------------- persistence --------------------------- */

export function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export function saveDb() {
  if (!db) return;
  ensureDirs();
  // Local cache first (fast, atomic) …
  try {
    const tmp = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('[store] could not write local cache:', e.message);
  }
  // … then queue the write-through sync to Supabase Postgres.
  scheduleSync(db);
}

export function getDb() {
  if (!db) loadDb();
  return db;
}

/**
 * Boot-time persistence initialisation (async).
 *  - Supabase configured  → pull the snapshot; seed + push when the project has none yet.
 *  - Supabase disabled    → local db.json only.
 *  - Supabase unreachable → keep the local cache/seed and run in "local-fallback" mode.
 */
export async function initPersistence() {
  ensureDirs();
  configureSync({ getState: () => db });
  if (!supabaseConfig.configured) {
    loadDb();
    markLocalMode(supabaseConfig.disabled ? 'disabled' : 'unconfigured');
    return { mode: 'local' };
  }
  try {
    const remote = await pullState();
    if (remote && remote.meta && remote.meta.version === DB_VERSION) {
      db = remote;
      if (!db.sessions) db.sessions = {};
      markSupabaseMode();
      // refresh the local cache to mirror what we pulled
      const tmp = `${DB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, DB_FILE);
      return { mode: 'supabase', source: 'remote' };
    }
    // Project is reachable but empty (or from an older schema version): seed and push.
    loadDb();
    markSupabaseMode();
    await pushState(db);
    return { mode: 'supabase', source: 'seed' };
  } catch (e) {
    console.error('[supabase] unavailable at boot, using local store:', e.message);
    loadDb();
    markLocalMode(e.message);
    return { mode: 'local-fallback', error: e.message };
  }
}

/** Persist immediately and wait for Supabase to acknowledge (used by /api/demo/reset). */
export async function persistNow() {
  saveDb();
  return flushSync();
}

/**
 * Refresh the in-memory database snapshot if another serverless instance
 * wrote a newer version to Supabase. Prevents stale reads and lost writes.
 */
export async function refreshPersistenceIfRemote() {
  if (!supabaseConfig.configured) return false;
  if (hasPendingSync()) return false;
  try {
    const { changed, data } = await pullStateIfNewer();
    if (changed && data && data.meta && data.meta.version === DB_VERSION) {
      const localSessions = db?.sessions || {};
      db = data;
      db.sessions = { ...(db.sessions || {}), ...localSessions };
      markSupabaseMode();
      return true;
    }
  } catch (e) {
    console.warn('[supabase] refresh failed, keeping cached state:', e.message);
  }
  return false;
}

function buildStudentUserFromEnv() {
  const email = String(process.env.STUDENT_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.STUDENT_PASSWORD || '');
  const name = String(process.env.STUDENT_NAME || 'Student').trim() || 'Student';
  if (!email || !password) return null;
  return { email, password, name };
}

function generateUniqueRoll(d, prefix = 'STU') {
  const taken = new Set();
  if (d.student && d.student.roll_number) taken.add(String(d.student.roll_number).toUpperCase());
  for (const c of d.cohort || []) {
    if (c.roll) taken.add(String(c.roll).toUpperCase());
  }
  for (const u of d.users || []) {
    for (const id of u.identifiers || []) {
      if (id && !id.includes('@')) taken.add(String(id).toUpperCase());
    }
  }
  let n = 1;
  while (taken.has(`${prefix}${String(n).padStart(3, '0')}`)) n++;
  return `${prefix}${String(n).padStart(3, '0')}`;
}

export function ensureCohortWorkspace(st, d = getDb()) {
  if (!st.ledger) st.ledger = { entries: [], receipts: [] };
  if (!st.workspace) st.workspace = {};
  const ws = st.workspace;
  if (ws.phone === undefined) ws.phone = '';
  if (ws.photo === undefined) ws.photo = null;
  if (ws.blood_group === undefined) ws.blood_group = '';
  if (ws.mentor === undefined) ws.mentor = '';
  if (ws.dob === undefined) ws.dob = '';
  if (ws.gender === undefined) ws.gender = '';
  if (ws.address === undefined) ws.address = '';
  if (ws.guardian_name === undefined) ws.guardian_name = '';
  if (ws.guardian_phone === undefined) ws.guardian_phone = '';
  if (ws.bio === undefined) ws.bio = '';
  if (!ws.degree) ws.degree = 'B.Tech';
  if (!ws.semester) ws.semester = d.settings.currentSemester || 'Semester I';
  if (!ws.valid_till) ws.valid_till = '31 May 2028';
  if (!ws.issued_on) {
    ws.issued_on = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  if (!Array.isArray(ws.subjects)) ws.subjects = [];
  if (!ws.timetable) ws.timetable = buildEmptyTimetable();
  if (!Array.isArray(ws.documents)) ws.documents = [];
  if (!Array.isArray(ws.notifications)) ws.notifications = [];
  if (!Array.isArray(ws.activity)) ws.activity = [];
  if (!ws.apaar) ws.apaar = { linked: false, enc: null, lastSyncedAt: null, provider: null };
  return ws;
}

/**
 * Idempotently ensure the configured student account from .env exists
 * and repair duplicate user IDs / colliding identifiers / missing cohort workspaces
 * without overwriting any existing admin/student records.
 */
export function ensureConfiguredAccounts() {
  const d = getDb();
  let changed = false;

  // 1. Deduplicate any duplicate user IDs
  const seenIds = new Set();
  for (const user of d.users) {
    if (seenIds.has(user.id)) {
      const oldId = user.id;
      user.id = slugId('u');
      if (d.student && d.student.user_id === oldId && d.student.email && (user.identifiers || []).includes(d.student.email.toLowerCase())) {
        d.student.user_id = user.id;
      }
      changed = true;
    }
    seenIds.add(user.id);
  }

  // 2. Deduplicate colliding login identifiers across different user accounts.
  //    The primary live student (d.student.user_id) and admin keep their identifiers first.
  const ownerPriority = (u) => {
    if (u.id === 'u_admin' || u.role === 'admin') return 0;
    if (d.student && u.id === d.student.user_id) return 1;
    if (u.studentId) return 2;
    return 3;
  };
  const sortedUsers = [...d.users].sort((a, b) => ownerPriority(a) - ownerPriority(b));
  const claimedIds = new Set();
  for (const user of sortedUsers) {
    if (!Array.isArray(user.identifiers)) { user.identifiers = []; changed = true; }
    const nextIds = [];
    for (const raw of user.identifiers) {
      const norm = String(raw || '').trim().toLowerCase();
      if (!norm) continue;
      if (claimedIds.has(norm)) {
        changed = true;
        continue;
      }
      claimedIds.add(norm);
      nextIds.push(norm);
    }
    if (nextIds.length !== user.identifiers.length) {
      user.identifiers = nextIds;
      changed = true;
    }
  }

  // 3. Ensure every cohort student linked to a user has a full isolated workspace
  for (const c of d.cohort) {
    if (c.ownerUserId) {
      const before = JSON.stringify(c.workspace || null);
      ensureCohortWorkspace(c, d);
      if (JSON.stringify(c.workspace) !== before) changed = true;
      // Make sure the owning user points to this cohort record
      const owner = d.users.find((u) => u.id === c.ownerUserId);
      if (owner && !owner.studentId) {
        owner.studentId = c.id;
        changed = true;
      }
      // Make sure the owning user's identifiers include their cohort roll (if unclaimed)
      if (owner && c.roll) {
        const rollNorm = c.roll.toLowerCase();
        if (!owner.identifiers.includes(rollNorm) && !claimedIds.has(rollNorm)) {
          owner.identifiers.push(rollNorm);
          claimedIds.add(rollNorm);
          changed = true;
        }
      }
    }
  }

  // 4. Ensure configured student account from .env exists with a UNIQUE roll & workspace
  const stuCfg = buildStudentUserFromEnv();
  if (stuCfg) {
    let u = d.users.find((x) => (x.identifiers || []).some((id) => id.toLowerCase() === stuCfg.email));
    if (!u) {
      const hasLiveOwner = d.student && !d.student.placeholder && d.student.user_id && d.users.some((x) => x.id === d.student.user_id);
      const roll = hasLiveOwner ? generateUniqueRoll(d, 'STU') : (d.student && !d.student.placeholder && d.student.roll_number ? d.student.roll_number : 'STU001');
      const newId = d.users.some((x) => x.id === 'u_student') ? slugId('u') : 'u_student';
      u = {
        id: newId,
        role: 'student',
        name: stuCfg.name,
        title: `Student · ${d.institution.name || 'Campus'}`,
        identifiers: [stuCfg.email, roll.toLowerCase()],
        password: hashPassword(stuCfg.password),
        emailVerified: true,
        core: true,
      };
      d.users.push(u);
      claimedIds.add(stuCfg.email);
      claimedIds.add(roll.toLowerCase());
      changed = true;
    } else if (u.emailVerified === undefined) {
      u.emailVerified = true;
      changed = true;
    }

    if (!d.student || d.student.placeholder) {
      const roll = (u.identifiers || []).find((x) => x && !x.includes('@'))?.toUpperCase() || generateUniqueRoll(d, 'STU');
      d.student = {
        id: 'stu_001',
        placeholder: false,
        user_id: u.id,
        name: u.name,
        roll_number: roll,
        year: 'First Year',
        semester: d.settings.currentSemester || 'Semester I',
        department_code: 'CSE',
        department_name: 'Computer Science & Engineering',
        degree: 'B.Tech',
        institution: d.institution.name || 'Your Institution',
        email: stuCfg.email,
        phone: '',
        photo: null,
        blood_group: '',
        valid_till: '31 May 2028',
        issued_on: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        mentor: '',
        apaar: {
          linked: false,
          enc: null,
          lastSyncedAt: null,
          provider: null,
        },
      };
      changed = true;
    } else if (u.id !== d.student.user_id) {
      // Configured student is a distinct student from the primary live record:
      // ensure they have their own isolated cohort student record & unique roll.
      let c = d.cohort.find((s) => s.ownerUserId === u.id || s.id === u.studentId);
      if (!c) {
        const existingRoll = (u.identifiers || []).find((x) => x && !x.includes('@'));
        const roll = existingRoll ? existingRoll.toUpperCase() : generateUniqueRoll(d, 'STU');
        const stuId = `coh_${nextSeq('student', 1)}`;
        c = {
          id: stuId,
          ownerUserId: u.id,
          name: u.name,
          roll,
          deptCode: 'CSE',
          deptName: 'Computer Science & Engineering',
          year: 'First Year',
          email: stuCfg.email,
          attendancePct: 0,
          dues: 0,
          openingDues: 0,
          joinedAt: Date.now(),
          ledger: { entries: [], receipts: [] },
        };
        ensureCohortWorkspace(c, d);
        d.cohort.push(c);
        u.studentId = stuId;
        if (!u.identifiers.includes(roll.toLowerCase())) u.identifiers.push(roll.toLowerCase());
        changed = true;
      } else {
        ensureCohortWorkspace(c, d);
        if (!u.studentId) { u.studentId = c.id; changed = true; }
      }
    }
  }

  // 5. Ensure any other non-live student account also has a cohort workspace
  for (const user of d.users) {
    if (user.role !== 'student') continue;
    if (d.student && user.id === d.student.user_id) continue;
    let c = d.cohort.find((s) => s.ownerUserId === user.id || s.id === user.studentId);
    if (!c) {
      const email = (user.identifiers || []).find((x) => x.includes('@')) || '';
      const roll = generateUniqueRoll(d, 'STU');
      const stuId = `coh_${nextSeq('student', 1)}`;
      c = {
        id: stuId,
        ownerUserId: user.id,
        name: user.name,
        roll,
        deptCode: 'CSE',
        deptName: 'Computer Science & Engineering',
        year: 'First Year',
        email,
        attendancePct: 0,
        dues: 0,
        openingDues: 0,
        joinedAt: Date.now(),
        ledger: { entries: [], receipts: [] },
      };
      ensureCohortWorkspace(c, d);
      d.cohort.push(c);
      user.studentId = stuId;
      if (!user.identifiers.includes(roll.toLowerCase())) user.identifiers.push(roll.toLowerCase());
      changed = true;
    }
  }

  if (changed) saveDb();
  return changed;
}

export function hashVerificationCode(code, salt = crypto.randomBytes(12).toString('hex')) {
  const hash = crypto.createHash('sha256').update(`${salt}:${String(code).trim()}`).digest('hex');
  return { salt, hash };
}

export function verifyVerificationCode(code, record) {
  if (!record || !record.hash || !record.salt) return false;
  const candidate = Buffer.from(crypto.createHash('sha256').update(`${record.salt}:${String(code).trim()}`).digest('hex'), 'hex');
  const expected = Buffer.from(record.hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function emptyTimetable() {
  return buildEmptyTimetable();
}

export function initPersistenceSyncHook() { /* no-op placeholder */ }

export function loadDb() {
  ensureDirs();
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && parsed.meta && parsed.meta.version === DB_VERSION) {
        db = parsed;
        return db;
      }
    }
  } catch (e) {
    console.error('[store] could not read db.json, reseeding:', e.message);
  }
  db = buildSeed();
  saveDb();
  return db;
}

/** Restore the seeded demo state. Uploaded files are removed. */
export function resetDb() {
  ensureDirs();
  try {
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (f !== '.gitkeep') fs.rmSync(path.join(UPLOAD_DIR, f), { force: true });
    }
  } catch (_) { /* ignore */ }
  const sessions = db && db.sessions ? db.sessions : {};
  db = buildSeed();
  db.sessions = sessions || {};
  saveDb();
  return db;
}

/* ------------------------- domain utilities ------------------------ */

export function computeSubject(subj, thresholdPercent = 75) {
  const T = Number(thresholdPercent) / 100;
  const { attended, held } = subj;
  const pct = held ? Math.round((attended / held) * 1000) / 10 : 0;
  let safe = 0;
  let need = 0;
  if (held > 0) {
    const rawSafe = Math.floor((attended - T * held) / T);
    if (rawSafe >= 0) safe = rawSafe;
    else need = Math.ceil((T * held - attended) / (1 - T));
  }
  let status = 'safe';
  if (held === 0) status = 'nodata';
  else if (pct < thresholdPercent) status = pct < thresholdPercent - 8 ? 'critical' : 'risk';
  else if (pct < thresholdPercent + 5) status = 'watch';
  return { ...subj, pct, safe, need, status };
}

export function overall(subjects, thresholdPercent = 75) {
  const attended = subjects.reduce((s, x) => s + x.attended, 0);
  const held = subjects.reduce((s, x) => s + x.held, 0);
  const T = Number(thresholdPercent) / 100;
  const pct = held ? Math.round((attended / held) * 1000) / 10 : 0;
  const rawSafe = held ? Math.floor((attended - T * held) / T) : 0;
  const safe = Math.max(0, rawSafe);
  const need = rawSafe < 0 ? Math.ceil((T * held - attended) / (1 - T)) : 0;
  const status = held === 0 ? 'nodata' : pct < thresholdPercent ? (pct < thresholdPercent - 8 ? 'critical' : 'risk') : pct < thresholdPercent + 5 ? 'watch' : 'safe';
  return { attended, held, pct, safe, need, status };
}

export function attendancePayload() {
  const d = getDb();
  const T = d.settings.minAttendancePercent;
  const subjects = d.attendance.subjects.map((s) => computeSubject(s, T));
  const ov = overall(d.attendance.subjects, T);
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

export function ledgerSummary(ledger, opening = 0) {
  const purchases = ledger.entries.filter((e) => e.type === 'debit').reduce((s, e) => s + e.amount, 0);
  const payments = ledger.entries.filter((e) => e.type === 'credit').reduce((s, e) => s + e.amount, 0);
  const balance = round2(opening + purchases - payments);
  return {
    cycle: ledger.cycle,
    opening_balance: round2(opening),
    running_balance: Math.max(0, balance),
    raw_balance: balance,
    monthly_purchases: round2(purchases + opening),
    payments_allocated: round2(payments),
    entries: [...ledger.entries].sort((a, b) => b.at - a.at),
    receipts: [...ledger.receipts].sort((a, b) => b.at - a.at),
  };
}

export function liveLedgerPayload() {
  const d = getDb();
  return {
    ...ledgerSummary(d.ledger, 0),
    student: { id: d.student.id, name: d.student.name, roll: d.student.roll_number },
  };
}

export function liveBalance() {
  const d = getDb();
  return ledgerSummary(d.ledger, 0).raw_balance;
}

export function cohortBalance(st) {
  const led = st.ledger || { entries: [] };
  const debits = led.entries.filter((e) => e.type === 'debit').reduce((s, e) => s + e.amount, 0);
  const credits = led.entries.filter((e) => e.type === 'credit').reduce((s, e) => s + e.amount, 0);
  return Math.max(0, round2((st.dues || 0) + debits - credits));
}

export function totalCanteenDues() {
  const d = getDb();
  const cohortDues = d.cohort.reduce((s, st) => s + cohortBalance(st), 0);
  const live = d.student && !d.student.placeholder ? liveBalance() : 0;
  return round2(cohortDues + live);
}

export function belowThresholdCount() {
  const d = getDb();
  const T = d.settings.minAttendancePercent;
  const hasLive = d.student && !d.student.placeholder && d.attendance.subjects.length > 0;
  const livePct = hasLive ? overall(d.attendance.subjects, T).pct : 100;
  return d.cohort.filter((s) => s.attendancePct < T).length + (hasLive && livePct < T ? 1 : 0);
}

export function listStudents() {
  const d = getDb();
  const live = d.student;
  const T = d.settings.minAttendancePercent;
  const cohortRows = d.cohort.map((s) => ({
    id: s.id,
    kind: 'cohort',
    name: s.name,
    roll: s.roll,
    deptCode: s.deptCode,
    deptName: s.deptName,
    year: s.year,
    email: s.email,
    attendancePct: s.attendancePct,
    dues: cohortBalance(s),
    belowThreshold: s.attendancePct < T,
    ledgerBalance: cohortBalance(s),
  }));
  if (!live || live.placeholder) return cohortRows;
  const liveAtt = overall(d.attendance.subjects, T);
  const liveRow = {
    id: live.id,
    kind: 'live',
    name: live.name,
    roll: live.roll_number,
    deptCode: live.department_code,
    deptName: live.department_name,
    year: live.year,
    email: live.email,
    attendancePct: liveAtt.pct,
    dues: Math.max(0, liveBalance()),
    belowThreshold: liveAtt.pct < T,
    ledgerBalance: Math.max(0, liveBalance()),
  };
  return [liveRow, ...cohortRows];
}

/* --------------------------- APAAR helpers -------------------------- */

export function getApaarPlain() {
  const d = getDb();
  const a = d.student.apaar;
  if (!a || !a.enc) return null;
  return decryptSecret(a.enc, d.secrets.apaarKey);
}

export function maskApaar(number) {
  if (!number) return 'XXXX-XXXX-XXXX';
  const digits = String(number).replace(/\D/g, '');
  if (digits.length < 4) return 'XXXX-XXXX-XXXX';
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

export function apaarPublic() {
  const d = getDb();
  const a = d.student.apaar;
  const plain = a.linked ? getApaarPlain() : null;
  return {
    linked: !!a.linked,
    masked: plain ? maskApaar(plain) : 'XXXX-XXXX-XXXX',
    full: plain, // callers decide whether the viewer may see it
    lastSyncedAt: a.lastSyncedAt,
    provider: a.provider,
  };
}

/* ------------------------- documents payload ----------------------- */

export function documentsPayload() {
  const d = getDb();
  const docs = [...d.documents].sort((a, b) => b.uploadedAt - a.uploadedAt);
  const essentials = CATEGORIES.filter((c) => c.essential);
  const have = essentials.filter((c) => docs.some((doc) => doc.category === c.id)).length;
  const a = d.student.apaar;
  const plain = a.linked ? getApaarPlain() : null;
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
    categories: CATEGORIES,
    readiness: {
      have,
      total: essentials.length,
      essentials: essentials.map((c) => ({
        id: c.id, label: c.short, icon: c.icon, have: docs.some((doc) => doc.category === c.id),
      })),
    },
    apaar: {
      linked: !!a.linked,
      masked: plain ? maskApaar(plain) : 'XXXX-XXXX-XXXX',
      full: plain,
      lastSyncedAt: a.lastSyncedAt,
      provider: a.provider,
    },
  };
}

/** Create a placeholder PDF for seeded documents so downloads work. */
export function placeholderDocumentBuffer(doc) {
  const d = getDb();
  return Buffer.from(
    makeSimplePdf(`${d.institution.name}`, [
      'DIGITAL SMART ID - VERIFIED DOCUMENT (DEMO COPY)',
      '',
      `Document : ${doc.name}`,
      `Category : ${categoryLabel(doc.category)}`,
      `Holder   : ${d.student.name} (${d.student.roll_number})`,
      `Issued   : ${new Date(doc.uploadedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}`,
      '',
      'This placeholder was generated by the local simulation backend.',
      'Uploaded documents are stored privately and served through',
      'short-lived signed URLs that expire after a few minutes.',
    ]),
    'latin1',
  );
}
