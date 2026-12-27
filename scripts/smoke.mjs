/* API smoke test for the DIGITAL SMART ID simulation backend */
const BASE = process.env.BASE || 'http://127.0.0.1:4173';
let pass = 0; let fail = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); }
}
class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    let payload;
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(BASE + path, { method, headers, body: payload, redirect: 'manual' });
    const setc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (setc.length) this.cookie = setc.map((c) => c.split(';')[0]).join('; ');
    const ct = res.headers.get('content-type') || '';
    let data;
    if (ct.includes('application/json')) data = await res.json();
    else if (ct.includes('application/pdf') || ct.includes('text/csv')) data = Buffer.from(await res.arrayBuffer());
    else data = await res.text();
    return { status: res.status, data, headers: res.headers };
  }
}

const anon = new Client();
console.log('\n[health & public]');
let r = await anon.req('GET', '/api/health');
ok(r.status === 200 && r.data.ok === true, 'health ok', r.data);
const health = r.data;
r = await anon.req('GET', '/api/id/public-key');
ok(r.data.alg === 'EdDSA' && r.data.kid, 'public key exposes EdDSA kid', r.data.kid);

console.log('\n[student auth & profile]');
const stu = new Client();
r = await stu.req('POST', '/api/auth/login', { identifier: 'AIT22CS042', password: 'wrong' });
ok(r.status === 401 && r.data.error === 'INVALID_CREDENTIALS', 'wrong password rejected', r.status);
r = await stu.req('POST', '/api/auth/login', { identifier: 'aarav.sharma@aurora.edu.in', password: 'student123' });
ok(r.status === 200 && r.data.user.role === 'student' && r.data.redirectUrl === '/app/dashboard.html', 'student login', r.data);
r = await stu.req('GET', '/api/students/me');
ok(r.status === 200 && r.data.profile.roll_number === 'AIT22CS042', 'me profile');
ok(r.data.summary.attendancePct === 81.3 && r.data.summary.safeBunks === 9, 'seed attendance overall 81.3% / 9 safe', r.data.summary);
ok(r.data.summary.dues === 70 && r.data.profile.apaar.linked === false && r.data.profile.apaar.full === null, 'seed dues 70 & APAAR locked', { dues: r.data.summary.dues, apaar: r.data.profile.apaar });
r = await stu.req('GET', '/api/ledger/me');
ok(r.data.running_balance === 70 && r.data.monthly_purchases === 220 && r.data.payments_allocated === 150, 'ledger math', { b: r.data.running_balance, p: r.data.monthly_purchases, a: r.data.payments_allocated });
ok(r.data.entries.length === 4, 'ledger entries count');
r = await anon.req('GET', '/api/students/me');
ok(r.status === 401, 'unauthenticated /me blocked', r.status);

console.log('\n[QR credential signing & verification]');
r = await stu.req('POST', '/api/qr-token', {});
ok(r.status === 200 && r.data.token.split('.').length === 3 && r.data.alg === 'EdDSA', 'token issued as 3-part JWS', r.data.alg);
const validToken = r.data.token;
ok(r.data.qrData.includes('/app/verify.html?t=') && r.data.expiresIn > 60, 'QR encodes verification URL');
const payload = JSON.parse(Buffer.from(validToken.split('.')[1], 'base64url').toString());
ok(!validToken.includes('AIT22CS042') && !validToken.includes('Aarav') && !('sub' in payload), 'token payload has NO personal data', payload);
r = await stu.req('POST', '/api/verify-qr', { token: validToken });
ok(r.data.valid === true && r.data.certificate.subject.roll === 'AIT22CS042', 'valid token verifies', r.data.reason);
ok(r.data.certificate.documents.length === 3 && r.data.certificate.documentsVerified === 3, 'certificate lists verified documents');
ok(r.data.certificate.apaar.linked === false && !JSON.stringify(r.data.certificate).includes('1234-5678'), 'certificate never leaks APAAR');

r = await stu.req('POST', '/api/qr-token', { scenario: 'expired' });
r = await stu.req('POST', '/api/verify-qr', { token: r.data.token });
ok(r.data.valid === false && r.data.reason === 'EXPIRED', 'expired token rejected as EXPIRED', r.data);
r = await stu.req('POST', '/api/qr-token', { scenario: 'unknown_subject' });
r = await stu.req('POST', '/api/verify-qr', { token: r.data.token });
ok(r.data.valid === false && r.data.reason === 'NOT_REGISTERED', 'unknown subject rejected', r.data.reason);
// tamper payload
const parts = validToken.split('.');
const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
p.exp += 3600;
const tampered = parts[0] + '.' + Buffer.from(JSON.stringify(p)).toString('base64url') + '.' + parts[2];
r = await anon.req('POST', '/api/verify-qr', { token: tampered });
ok(r.data.valid === false && r.data.reason === 'BAD_SIGNATURE', 'tampered token rejected with BAD_SIGNATURE', r.data.reason);
r = await anon.req('POST', '/api/verify-qr', { token: 'not.a.token' });
ok(r.data.valid === false && r.data.reason === 'MALFORMED', 'garbage token rejected', r.data.reason);
// anonymous verify of valid token
r = await anon.req('POST', '/api/verify-qr', { token: validToken });
ok(r.data.valid === true && r.data.viewer.role === 'public', 'public verification works');
// student cannot access admin api
r = await stu.req('GET', '/api/admin/dashboard');
ok(r.status === 403, 'student blocked from admin API', r.status);

console.log('\n[attendance, timetable & sync]');
r = await stu.req('GET', '/api/attendance/me');
ok(r.data.threshold === 75 && r.data.subjects.length === 5, 'attendance payload');
const toc = r.data.subjects.find((s) => s.code === 'CS501');
ok(toc.pct === 72.7 && toc.status === 'risk' && toc.need === 2, 'CS501 72.7% risk, needs 2', toc);
ok(r.data.timetable.slots.length === 22, 'timetable slots seeded');
const slot = r.data.timetable.slots.find((s) => s.status === null);
r = await stu.req('PATCH', `/api/attendance/timetable/${slot.id}`, { status: 'present' });
const subjAfter = r.data.attendance.subjects.find((s) => s.id === slot.subjectId);
ok(r.status === 200 && r.data.slot.status === 'present' && r.data.attendance.overall.attended === 88, 'timetable present +1 attended/held', r.data.attendance.overall);
r = await stu.req('PATCH', `/api/attendance/timetable/${slot.id}`, { status: 'cancelled' });
ok(r.data.attendance.overall.attended === 87 && r.data.attendance.overall.held === 107, 'present → cancelled reverses both', r.data.attendance.overall);
r = await stu.req('PATCH', `/api/attendance/timetable/${slot.id}`, { status: null });
ok(r.data.attendance.overall.attended === 87 && r.data.attendance.overall.held === 107, 'cancelled → none leaves counts unchanged');
r = await stu.req('PATCH', `/api/attendance/subjects/${toc.id}`, { attended: 17, held: 22 });
ok(r.data.subject.pct === 77.3 && r.data.subject.status === 'watch', 'CS501 updated to 77.3% (watch: within 5% of threshold)', r.data.subject);
r = await stu.req('PATCH', `/api/attendance/subjects/${toc.id}`, { attended: 99, held: 22 });
ok(r.status === 400, 'attended > held rejected', r.status);
r = await stu.req('POST', '/api/attendance/sync-from-documents');
ok(r.status === 200 && r.data.attendance.syncedFrom.length >= 1, 'sync from documents works', r.data.message);

console.log('\n[documents, APAAR, signed URLs]');
r = await stu.req('GET', '/api/documents');
ok(r.data.documents.length === 3 && r.data.readiness.have === 3 && r.data.apaar.linked === false, 'documents payload');
r = await stu.req('POST', '/api/apaar/link', { consent: false });
ok(r.status === 400, 'APAAR link requires consent');
r = await stu.req('POST', '/api/apaar/link', { consent: true });
ok(r.data.apaar.linked === true && r.data.apaar.full === '1234-5678-9012' && r.data.apaar.masked === 'XXXX-XXXX-9012', 'APAAR linked: owner sees full, mask kept', r.data.apaar);
ok(r.data.documents.length === 4 && r.data.readiness.have === 4, 'DigiLocker doc added');
// certificate still masks APAAR
r = await stu.req('POST', '/api/verify-qr', { token: validToken });
ok(r.data.certificate.apaar.masked === 'XXXX-XXXX-9012' && r.data.certificate.apaar.full === undefined, 'verifier certificate masks APAAR after linking', r.data.certificate.apaar);
// upload
const fakePdf = Buffer.from('%PDF-1.4\n% test\n').toString('base64');
r = await stu.req('POST', '/api/documents', { files: [{ name: 'test-upload.pdf', category: 'signature', dataBase64: fakePdf, size: 16 }] });
ok(r.status === 200 && r.data.documents.length === 5 && r.data.uploaded[0].name === 'test-upload.pdf', 'upload works', r.status);
const upId = r.data.uploaded[0].id;
r = await stu.req('POST', '/api/documents', { files: [{ name: 'bad.exe', category: 'other', dataBase64: fakePdf }] });
ok(r.status === 400 && r.data.error === 'UNSUPPORTED_FILE', 'unsupported ext rejected');
r = await stu.req('POST', `/api/documents/${upId}/download`, {});
ok(r.status === 200 && r.data.url.includes('/file?exp=') && r.data.expiresIn === 120, 'signed URL issued');
let fileRes = await fetch(BASE + r.data.url);
ok(fileRes.status === 200 && (fileRes.headers.get('content-type') || '').includes('pdf'), 'signed URL serves file without cookie', fileRes.status);
const expiredUrl = r.data.url.replace(/exp=(\d+)/, (m, e) => 'exp=' + (Number(e) - 500));
fileRes = await fetch(BASE + expiredUrl);
ok(fileRes.status === 410, 'expired signed URL rejected (410)', fileRes.status);
const badSig = r.data.url.replace(/sig=([0-9a-f]+)/, (m, s) => 'sig=' + '0'.repeat(s.length));
fileRes = await fetch(BASE + badSig);
ok(fileRes.status === 403, 'bad signature rejected (403)', fileRes.status);
r = await stu.req('DELETE', `/api/documents/${upId}`);
ok(r.status === 200 && r.data.documents.length === 4, 'delete works');

console.log('\n[payments, partial payment & bill]');
r = await stu.req('POST', '/api/payment', { amount: 500, method: 'UPI' });
ok(r.status === 400 && r.data.error === 'AMOUNT_EXCEEDS_DUE', 'overpayment rejected');
r = await stu.req('POST', '/api/payment', { amount: 20, method: 'UPI', note: 'Partial test' });
ok(r.status === 200 && r.data.balance === 50 && r.data.receipt.number.startsWith('RCPT-'), 'partial payment 20 → balance 50', r.data.balance);
ok(r.data.ledger.running_balance === 50 && r.data.ledger.payments_allocated === 170, 'ledger updated after partial payment');
const rcptId = r.data.receipt.id;
r = await stu.req('GET', '/api/receipts/' + rcptId + '/pdf');
ok(r.status === 200 && r.data.length > 500 && r.data.slice(0, 5).toString() === '%PDF-', 'receipt PDF generated', r.data.length);
r = await stu.req('GET', '/api/ledger/me/bill');
ok(r.data.bill.closing === 50 && r.data.bill.status === 'OUTSTANDING', 'bill statement closing 50', { c: r.data.bill.closing, s: r.data.bill.status });
r = await stu.req('GET', '/api/ledger/me/bill.pdf');
ok(r.status === 200 && r.data.slice(0, 5).toString() === '%PDF-', 'bill PDF generated', r.data.length);
r = await stu.req('POST', '/api/payment', { amount: 50, method: 'Cash' });
ok(r.status === 200 && r.data.balance === 0 && r.data.ledger.running_balance === 0, 'full settlement works', r.data.balance);
r = await stu.req('POST', '/api/payment', { amount: 1, method: 'Cash' });
ok(r.status === 400, 'payment on zero balance rejected');

console.log('\n[notifications & activity]');
r = await stu.req('GET', '/api/notifications');
ok(r.data.notifications.length >= 4, 'notifications present', r.data.notifications.length);
r = await stu.req('POST', '/api/notifications/read-all');
ok(r.data.unread === 0, 'mark all read');
r = await stu.req('GET', '/api/activity');
ok(r.data.items.length > 0 && r.data.items[0].at, 'activity feed');

console.log('\n[faculty / verifier]');
const fac = new Client();
r = await fac.req('POST', '/api/auth/login', { identifier: 'r.iyer@aurora.edu.in', password: 'faculty123' });
ok(r.status === 200 && r.data.user.role === 'faculty' && r.data.redirectUrl === '/app/scanner.html', 'faculty login → scanner');
r = await fac.req('POST', '/api/qr-token', {});
const facToken = r.status === 200 ? r.data.token : '';
r = await fac.req('POST', '/api/verify-qr', { token: facToken });
ok(r.data.valid === true && r.data.viewer.role === 'faculty', 'faculty verifies credential');
r = await fac.req('GET', '/api/admin/dashboard');
ok(r.status === 403, 'faculty blocked from admin API');
r = await fac.req('GET', '/api/documents');
ok(r.status === 403, 'faculty blocked from vault documents');

console.log('\n[canteen staff: POS, purchase, payment, dues]');
const can = new Client();
r = await can.req('POST', '/api/auth/login', { identifier: 'canteen@aurora.edu.in', password: 'canteen123' });
ok(r.status === 200 && r.data.user.role === 'canteen' && r.data.redirectUrl === '/app/canteen.html', 'canteen login → canteen POS');
r = await can.req('GET', '/api/canteen/items');
const items = r.data.items;
ok(items.length === 7, 'canteen items');
r = await can.req('GET', '/api/students/lookup?q=AIT22CS042');
ok(r.data.results.length >= 1 && r.data.results[0].kind === 'live', 'lookup finds live student');
ok(r.data.results[0].attendancePct === undefined, 'canteen cannot see attendance');
r = await can.req('POST', '/api/purchase', { studentId: 'stu_001', items: [{ itemId: 'item_03', qty: 2 }, { itemId: 'item_06', qty: 1 }] });
ok(r.status === 200 && r.data.entry.amount === 130 && r.data.balance === 130, 'purchase 2×coffee + samosa = ₹130 on live ledger', { amt: r.data.entry?.amount, bal: r.data.balance });
r = await can.req('POST', '/api/payment', { studentId: 'stu_001', amount: 30, method: 'Cash', note: 'Counter payment' });
ok(r.status === 200 && r.data.balance === 100, 'canteen records partial cash payment → 100', r.data.balance);
// cohort student flow
r = await can.req('GET', '/api/students/lookup?q=Aditi');
let cohort = r.data.results.find((s) => s.kind === 'cohort' && s.dues > 50);
if (!cohort) {
  r = await can.req('GET', '/api/students/lookup?q=');
  cohort = r.data.results.find((s) => s.kind === 'cohort' && s.dues > 50);
}
ok(!!cohort, 'found cohort student with dues', cohort);
if (cohort) {
  const before = cohort.dues;
  r = await can.req('POST', '/api/purchase', { studentId: cohort.id, items: [{ itemId: 'item_04', qty: 2 }] });
  ok(r.status === 200 && r.data.balance === before + 30, 'cohort purchase adds ₹30', { before, after: r.data.balance });
  r = await can.req('POST', '/api/payment', { studentId: cohort.id, amount: 10, method: 'Cash' });
  ok(r.status === 200 && r.data.balance === before + 20, 'cohort partial payment', r.data.balance);
  r = await can.req('GET', '/api/ledger/' + cohort.id);
  ok(r.status === 200 && r.data.student.id === cohort.id, 'canteen can read cohort ledger');
  ok(r.data.entries.length >= 2 && r.data.receipts.length >= 1, 'cohort ledger has entries + receipt');
}
r = await can.req('GET', '/api/canteen/dues');
ok(r.status === 200 && r.data.totalOutstanding > 0 && r.data.count > 0, 'dues report', { total: r.data.totalOutstanding, count: r.data.count });
r = await can.req('GET', '/api/attendance/me');
ok(r.status === 403, 'canteen blocked from attendance');
r = await can.req('GET', '/api/documents');
ok(r.status === 403, 'canteen blocked from documents');

console.log('\n[admin]');
const adm = new Client();
r = await adm.req('POST', '/api/auth/login', { identifier: 'admin@aurora.edu.in', password: 'admin123' });
ok(r.status === 200 && r.data.user.role === 'admin' && r.data.redirectUrl === '/app/admin.html', 'admin login → admin');
r = await adm.req('GET', '/api/admin/dashboard');
const ds = r.data.stats;
ok(ds.students_count === 128 && ds.departments_count === 6, 'stats: 128 students / 6 departments', ds);
ok(ds.canteen_dues_total > 0 && ds.below_threshold_count > 0, 'dues + below threshold computed', { dues: ds.canteen_dues_total, below: ds.below_threshold_count });
ok(r.data.audit_chain.ok === true, 'audit chain intact');
r = await adm.req('GET', '/api/admin/students');
ok(r.data.students.length === 128, 'students list 128', r.data.students.length);
r = await adm.req('POST', '/api/admin/students', { name: 'Test Student', roll: 'AIT26CS999', deptCode: 'CSE', year: 'First Year', attendancePct: 68.5, dues: 150 });
ok(r.status === 200 && r.data.students.length === 129, 'create student', r.status);
const newId = r.data.student.id;
r = await adm.req('PUT', '/api/admin/students/' + newId, { attendancePct: 80, dues: 50 });
ok(r.status === 200 && r.data.student.attendancePct === 80, 'update student');
r = await adm.req('POST', '/api/admin/students/' + newId + '/remind', { type: 'dues' });
ok(r.status === 200, 'remind student');
r = await adm.req('DELETE', '/api/admin/students/' + newId);
ok(r.status === 200 && r.data.students.length === 128, 'delete student');
r = await adm.req('POST', '/api/admin/students', { name: 'Test Student', roll: 'AIT22CS042', deptCode: 'CSE', year: 'First Year', attendancePct: 68, dues: 0 });
ok(r.status === 409, 'duplicate roll rejected');
// subjects
r = await adm.req('POST', '/api/admin/subjects', { code: 'CS599', name: 'Cloud Computing Lab', faculty: 'Dr. K. Menon', credits: 2 });
ok(r.status === 200 && r.data.attendance.subjects.length === 6, 'create subject');
const subId = r.data.subject.id;
r = await adm.req('PUT', '/api/admin/subjects/' + subId, { name: 'Cloud Native Lab', credits: 3 });
ok(r.status === 200 && r.data.attendance.subjects.find((s) => s.id === subId).name === 'Cloud Native Lab', 'update subject');
r = await adm.req('DELETE', '/api/admin/subjects/' + subId);
ok(r.status === 200 && r.data.attendance.subjects.length === 5, 'delete subject');
// canteen items
r = await adm.req('POST', '/api/admin/canteen/items', { name: 'Fresh Lime Soda', price: 30, category: 'Beverages' });
ok(r.status === 200 && r.data.items.length === 8, 'create item');
const itemId = r.data.item.id;
r = await adm.req('PUT', '/api/admin/canteen/items/' + itemId, { price: 35, available: false });
ok(r.status === 200 && r.data.item.price === 35 && r.data.item.available === false, 'update item');
r = await adm.req('DELETE', '/api/admin/canteen/items/' + itemId);
ok(r.status === 200 && r.data.items.length === 7, 'delete item');
// users
r = await adm.req('POST', '/api/admin/users', { name: 'New Faculty', email: 'new.faculty@aurora.edu.in', password: 'secret123', role: 'faculty' });
ok(r.status === 200 && r.data.users.length === 5, 'create user');
const newUserId = r.data.user.id;
r = await adm.req('DELETE', '/api/admin/users/u_student');
ok(r.status === 400, 'cannot delete core user');
r = await adm.req('DELETE', '/api/admin/users/' + newUserId);
ok(r.status === 200 && r.data.users.length === 4, 'delete added user');
// notice
r = await adm.req('POST', '/api/admin/notice', { title: 'Canteen closed on Sunday', message: 'The main canteen will remain closed this Sunday for maintenance.' });
ok(r.status === 200 && r.data.notice.title.includes('Canteen'), 'notice broadcast');
// settings: threshold + qr ttl
r = await adm.req('PUT', '/api/admin/settings', { minAttendancePercent: 80, qrTtlSeconds: 90 });
ok(r.status === 200 && r.data.settings.minAttendancePercent === 80, 'settings threshold → 80');
r = await stu.req('GET', '/api/attendance/me');
ok(r.data.threshold === 80 && r.data.subjects.find((s) => s.code === 'CS501').status === 'risk', 'threshold propagates to attendance', { t: r.data.threshold, st: r.data.subjects.find((s) => s.code === 'CS501').status });
r = await adm.req('PUT', '/api/admin/settings', { minAttendancePercent: 75, qrTtlSeconds: 120 });
ok(r.status === 200 && r.data.settings.minAttendancePercent === 75, 'settings reset to 75');
r = await adm.req('PUT', '/api/admin/settings', { minAttendancePercent: 120 });
ok(r.status === 400, 'invalid threshold rejected');
// logs + export
r = await adm.req('GET', '/api/admin/logs?limit=200');
ok(r.status === 200 && r.data.total > 20 && r.data.audit_chain.ok === true, 'logs list & chain ok', { total: r.data.total, chain: r.data.audit_chain });
r = await adm.req('GET', '/api/admin/logs?category=id');
ok(r.data.logs.length > 0 && r.data.logs.every((l) => l.action.startsWith('id.')), 'category filter id.*', r.data.logs.length);
r = await adm.req('GET', '/api/admin/logs/export');
ok(r.status === 200 && r.data.toString('utf8').replace('\uFEFF', '').startsWith('"id",'), 'CSV export', r.data.slice(0, 20).toString());
ok(r.data.toString().includes('id.verify'), 'CSV export contains verify rows');

console.log('\n[logout & reset]');
r = await stu.req('POST', '/api/auth/logout', {});
ok(r.status === 200, 'logout');
r = await stu.req('GET', '/api/students/me');
ok(r.status === 401, 'session invalid after logout');
r = await adm.req('POST', '/api/demo/reset', {});
ok(r.status === 200, 'demo reset');
r = await adm.req('GET', '/api/admin/dashboard');
ok(r.status === 200 && r.data.stats.students_count === 128 && r.data.stats.canteen_dues_total === 22189, 'session survives reset; data restored (dues 22189)', r.data.stats);
r = await anon.req('GET', '/api/health');
ok(r.data.auditChain === true, 'audit chain intact after reset');

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`);
process.exit(fail ? 1 : 0);
