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
import { createKeyMaterial } from './credential.mjs';
import { makeSimplePdf } from './pdf.mjs';
import {
  supabaseConfig, pullState, pushState, configureSync, scheduleSync, flushSync, markLocalMode, markSupabaseMode,
} from './supabase.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SERVER_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(SERVER_DIR, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const DB_FILE = path.join(DATA_DIR, 'db.json');

export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

const DB_VERSION = 4;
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

function buildSeed() {
  const now = Date.now();
  const keys = createKeyMaterial();
  const secrets = {
    apaarKey: crypto.randomBytes(32).toString('hex'),
    docUrlKey: crypto.randomBytes(32).toString('hex'),
  };
  const cohort = buildCohort(now);
  const cycle = currentCycle(now);
  const auditSeed = seedAuditHistory(now);

  const ledgerEntries = [
    {
      id: 'led_0001', type: 'debit', title: 'Canteen — Executive Thali', detail: 'Lunch · Counter 2',
      amount: 120, at: now - 3 * DAY - 2 * HOUR, method: null, icon: 'lunch_dining',
    },
    {
      id: 'led_0002', type: 'debit', title: 'Cold Coffee & Veg Sandwich', detail: 'Snacks · Counter 1',
      amount: 60, at: now - 1 * DAY - 4 * HOUR, method: null, icon: 'local_cafe',
    },
    {
      id: 'led_0003', type: 'credit', title: 'UPI Payment', detail: 'Auto-allocated to oldest dues',
      amount: 150, at: now - 1 * DAY - 1 * HOUR, method: 'UPI', ref: 'UPI/8842/PAY', icon: 'payments',
      receiptId: 'rcpt_seed_1',
    },
    {
      id: 'led_0004', type: 'debit', title: 'Evening Snacks — Samosa & Chai', detail: 'Snacks · Counter 1',
      amount: 40, at: now - 3 * HOUR, method: null, icon: 'bakery_dining',
    },
  ];

  return {
    meta: {
      version: DB_VERSION,
      createdAt: now,
      seededAt: now,
      demo: true,
      app: 'DIGITAL SMART ID',
    },
    keys,
    secrets,
    sessions: {},
    users: [
      {
        id: 'u_student', role: 'student', name: 'Aarav Sharma', title: 'Student · CSE, Third Year',
        identifiers: ['aarav.sharma@aurora.edu.in', 'ait22cs042'],
        password: hashPassword('student123'), core: true,
      },
      {
        id: 'u_faculty', role: 'faculty', name: 'Dr. R. Iyer', title: 'Associate Professor · CSE',
        identifiers: ['r.iyer@aurora.edu.in', 'faculty'],
        password: hashPassword('faculty123'), core: true,
      },
      {
        id: 'u_canteen', role: 'canteen', name: 'Mr. S. Pawar', title: 'Canteen Supervisor · Counter 1',
        identifiers: ['canteen@aurora.edu.in', 'canteen'],
        password: hashPassword('canteen123'), core: true,
      },
      {
        id: 'u_admin', role: 'admin', name: 'Dr. Meera Nair', title: 'Registrar & System Administrator',
        identifiers: ['admin@aurora.edu.in', 'admin'],
        password: hashPassword('admin123'), core: true,
      },
    ],
    institution: {
      name: 'Aurora Institute of Technology',
      short: 'AIT',
      city: 'Pune, Maharashtra',
      motto: 'Lumen · Scientia · Integritas',
    },
    settings: {
      minAttendancePercent: 75,
      academicYear: '2026–27',
      currentSemester: 'Semester V',
      qrTtlSeconds: 120,
      digilocker: { enabled: false, clientId: '', mode: 'simulated-consent' },
      payments: { mode: 'simulated', gateway: 'Campus Wallet (demo)' },
    },
    student: {
      id: 'stu_001',
      user_id: 'u_student',
      name: 'Aarav Sharma',
      roll_number: 'AIT22CS042',
      year: 'Third Year',
      semester: 'Semester V',
      department_code: 'CSE',
      department_name: 'Computer Science & Engineering',
      degree: 'B.Tech',
      institution: 'Aurora Institute of Technology',
      email: 'aarav.sharma@aurora.edu.in',
      phone: '+91 98765 43210',
      photo: null,
      blood_group: 'O+',
      valid_till: '31 May 2027',
      issued_on: '01 Aug 2023',
      mentor: 'Dr. R. Iyer',
      apaar: {
        linked: false,
        enc: encryptSecret('1234-5678-9012', secrets.apaarKey),
        lastSyncedAt: null,
        provider: null,
      },
    },
    attendance: {
      degree: 'B.Tech',
      semester: 'Semester V',
      syncedAt: now - 2 * DAY,
      syncedFrom: ['Semester V Marksheet.pdf'],
      subjects: [
        { id: 'sub_cs501', code: 'CS501', name: 'Theory of Computation', faculty: 'Dr. R. Iyer', credits: 4, attended: 16, held: 22 },
        { id: 'sub_cs502', code: 'CS502', name: 'Database Management Systems', faculty: 'Prof. S. Kulkarni', credits: 4, attended: 21, held: 24 },
        { id: 'sub_cs503', code: 'CS503', name: 'Computer Networks', faculty: 'Dr. A. Deshmukh', credits: 4, attended: 17, held: 23 },
        { id: 'sub_cs504', code: 'CS504', name: 'Operating Systems', faculty: 'Prof. N. Joshi', credits: 4, attended: 19, held: 22 },
        { id: 'sub_cs505', code: 'CS505', name: 'Software Engineering Lab', faculty: 'Ms. P. Rao', credits: 2, attended: 14, held: 16 },
      ],
    },
    timetable: buildTimetable(),
    documents: [
      {
        id: 'doc_seed_photo', name: 'Passport Photograph.jpg', category: 'passport_photo',
        size: 184320, mime: 'image/jpeg', uploadedAt: now - 9 * DAY, status: 'verified',
        source: 'seed', storedName: null,
      },
      {
        id: 'doc_seed_marksheet', name: 'Semester V Marksheet.pdf', category: 'marksheet_tc',
        size: 642112, mime: 'application/pdf', uploadedAt: now - 6 * DAY, status: 'verified',
        source: 'seed', storedName: null,
      },
      {
        id: 'doc_seed_receipt', name: 'Admission Fee Receipt.pdf', category: 'admission_receipt',
        size: 238400, mime: 'application/pdf', uploadedAt: now - 2 * DAY, status: 'verified',
        source: 'seed', storedName: null,
      },
    ],
    ledger: {
      cycle,
      entries: ledgerEntries,
      receipts: [
        {
          id: 'rcpt_seed_1', number: 'RCPT-0042', kind: 'payment', amount: 150, method: 'UPI',
          at: now - 1 * DAY - 1 * HOUR, ref: 'UPI/8842/PAY', note: 'Auto-allocated to oldest dues',
          balanceAfter: 70, cycleLabel: cycle.label, studentName: 'Aarav Sharma', studentRoll: 'AIT22CS042',
        },
      ],
    },
    canteen: {
      items: [
        { id: 'item_01', name: 'Masala Dosa', price: 70, category: 'Meals', icon: 'lunch_dining', available: true },
        { id: 'item_02', name: 'Veg Executive Thali', price: 120, category: 'Meals', icon: 'restaurant', available: true },
        { id: 'item_03', name: 'Cold Coffee', price: 55, category: 'Beverages', icon: 'local_cafe', available: true },
        { id: 'item_04', name: 'Masala Chai', price: 15, category: 'Beverages', icon: 'coffee', available: true },
        { id: 'item_05', name: 'Veg Grilled Sandwich', price: 45, category: 'Snacks', icon: 'lunch_dining', available: true },
        { id: 'item_06', name: 'Samosa (2 pc)', price: 20, category: 'Snacks', icon: 'bakery_dining', available: true },
        { id: 'item_07', name: 'Chocolate Muffin', price: 35, category: 'Snacks', icon: 'bakery_dining', available: true },
      ],
    },
    notices: [],
    notifications: [
      {
        id: 'ntf_seed_1', title: 'Low attendance alert', body: 'Theory of Computation is at 72.7% — attend the next 2 classes to cross the 75% threshold.',
        tone: 'warn', icon: 'warning', kind: 'attendance', at: now - 5 * HOUR, read: false,
      },
      {
        id: 'ntf_seed_2', title: 'Payment allocated', body: '₹150.00 UPI payment was allocated to your cafe dues.',
        tone: 'info', icon: 'payments', kind: 'ledger', at: now - 1 * DAY - 1 * HOUR, read: true,
      },
      {
        id: 'ntf_seed_3', title: 'Document verified', body: 'Semester V Marksheet.pdf was verified and linked to your credential.',
        tone: 'info', icon: 'folder_managed', kind: 'vault', at: now - 6 * DAY, read: true,
      },
      {
        id: 'ntf_seed_4', title: 'Digital ID active', body: 'Your Ed25519-signed credential is ready. Tap the QR to refresh it any time.',
        tone: 'success', icon: 'id_card', kind: 'id', at: now - 9 * DAY, read: true,
      },
    ],
    activity: [
      { id: 'act_seed_1', type: 'ledger', text: 'Canteen purchase · ₹40.00', page: 'ledger', at: now - 3 * HOUR },
      { id: 'act_seed_2', type: 'ledger', text: 'UPI payment of ₹150.00 allocated', page: 'ledger', at: now - 1 * DAY - 1 * HOUR },
      { id: 'act_seed_3', type: 'vault', text: 'Uploaded Admission Fee Receipt.pdf', page: 'vault', at: now - 2 * DAY },
      { id: 'act_seed_4', type: 'attendance', text: 'Attendance marked · Operating Systems (Present)', page: 'attendance', at: now - 2 * DAY - 3 * HOUR },
    ],
    audit: auditSeed.audit,
    auditHead: auditSeed.auditHead,
    credentials: {},
    cohort,
    sequence: { audit: 2000, receipt: 42, document: 100, item: 20, student: 1000, subject: 500 },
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
  return round2(cohortDues + liveBalance());
}

export function belowThresholdCount() {
  const d = getDb();
  const T = d.settings.minAttendancePercent;
  const livePct = overall(d.attendance.subjects, T).pct;
  return d.cohort.filter((s) => s.attendancePct < T).length + (livePct < T ? 1 : 0);
}

export function listStudents() {
  const d = getDb();
  const live = d.student;
  const T = d.settings.minAttendancePercent;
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
