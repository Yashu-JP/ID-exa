/* Admin console — core: tabs, overview, settings, notices, audit log, demo reset.
   Registry / academics / canteen CRUD live in admin-crud.js and register on window.ADMIN.crud. */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['admin']);
  const A = (window.ADMIN = window.ADMIN || {});
  A.user = user;
  A.crud = A.crud || {};

  const TABS = ['overview', 'students', 'academics', 'canteen', 'audit'];
  const HEADINGS = {
    overview: ['Control room', 'Registry, academics, canteen menu, accounts and a tamper-evident audit trail — all in one place.'],
    students: ['Students', 'Add, edit, nudge and remove student registry records.'],
    academics: ['Academics', 'Subjects and live attendance counters that drive the Bunk Manager.'],
    canteen: ['Canteen menu', 'Control what the counter sells — names, prices, categories and availability.'],
    audit: ['Audit trail', 'Every scan, login, payment and admin change — hash-chained so tampering is detectable.'],
  };

  const state = (A.state = {
    tab: 'overview',
    dashboard: null,
    log: { category: 'all', status: 'all', q: '', limit: 80 },
    logsLoaded: false,
    logsSeq: 0,
    notices: [],
  });

  /* ------------------------------- audit helpers ------------------------------ */
  const AUD_ICON = {
    'auth.login': 'login', 'auth.logout': 'logout', 'auth.failed': 'block', 'id.verify': 'qr_code_scanner', 'id.issue': 'badge',
    'attendance.mark': 'how_to_reg', 'attendance.sync': 'sync', 'doc.upload': 'cloud_upload', 'doc.delete': 'delete',
    'doc.download': 'download', 'apaar.link': 'fingerprint', 'ledger.payment': 'payments', 'ledger.purchase': 'restaurant',
    'ledger.receipt': 'receipt_long', 'ledger.statement': 'description', 'student.create': 'person_add', 'student.update': 'edit',
    'student.delete': 'person_remove', 'student.remind': 'campaign', 'subject.create': 'add_circle', 'subject.update': 'edit',
    'subject.delete': 'delete', 'canteen.item.create': 'add_circle', 'canteen.item.update': 'edit', 'canteen.item.delete': 'delete',
    'user.create': 'person_add', 'user.delete': 'person_remove', 'admin.notice': 'campaign', 'admin.export': 'download',
    'settings.update': 'tune', 'demo.reset': 'restart_alt', 'profile.update': 'badge',
  };
  function audCat(action) {
    const a = String(action || '');
    if (a.startsWith('auth.')) return 'auth';
    if (a.startsWith('id.')) return 'id';
    if (a.startsWith('attendance.')) return 'attendance';
    if (a.startsWith('doc.') || a.startsWith('apaar.')) return 'vault';
    if (a.startsWith('ledger.') || a === 'canteen.purchase') return 'ledger';
    return 'admin';
  }
  function auditRowHTML(e, { compact = false } = {}) {
    const cat = audCat(e.action);
    const deny = e.status === 'deny' || e.status === 'denied';
    const icon = AUD_ICON[e.action] || (deny ? 'block' : 'history');
    return `
      <div class="audit-row ${cat} ${deny ? 'deny' : ''}">
        <span class="audit-ico"><span class="icon">${icon}</span></span>
        <div class="audit-main">
          <div class="audit-top">
            <span class="audit-action">${DS.esc(e.action)}</span>
            <span class="tag ${deny ? 'coral' : 'mint'}" style="font-size:9px;padding:1px 6px;flex-shrink:0">${deny ? 'Denied' : 'OK'}</span>
          </div>
          <div class="audit-detail">${DS.esc(e.detail)}</div>
          <div class="audit-meta">${DS.esc(e.actor)} · ${DS.esc(e.role)} · ${DS.fmtDateTime(e.at)}${compact ? '' : ` · ref ${DS.esc(e.ref)}`}</div>
          ${compact ? '' : `<div class="audit-hash" title="prev: ${DS.esc(e.prev)}">hash ${DS.esc(String(e.hash).slice(0, 22))}… ← prev ${DS.esc(String(e.prev).slice(0, 12))}…</div>`}
        </div>
      </div>`;
  }
  A.auditRowHTML = auditRowHTML;
  A.timeAgo = DS.timeAgo;

  function chainBanner(chain) {
    const ok = chain && chain.ok;
    return `<div class="chain-banner ${ok ? '' : 'bad'}">${DS.icon(ok ? 'verified_user' : 'gpp_bad', 'fill')}${ok ? 'Audit chain intact — every entry links to the one before it' : `Audit chain broken at ${DS.esc(chain?.brokenAt || 'unknown')}`}<span>${chain ? `${DS.fmtNum(chain.count || 0)} entries` : ''}</span></div>`;
  }
  A.chainBanner = chainBanner;

  /* ---------------------------------- tabs ---------------------------------- */
  A.goto = function goto(tab, { updateHash = true, force = false } = {}) {
    if (!TABS.includes(tab)) tab = 'overview';
    if (state.tab === tab && !force) {
      // still sync hash / dock in case of direct call
    }
    state.tab = tab;
    $('adminTabs').querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    TABS.forEach((t) => {
      const el = $(`tab-${t}`);
      el.hidden = t !== tab;
      el.classList.toggle('on', t === tab);
    });
    const [title, sub] = HEADINGS[tab];
    $('adminTitle').textContent = title;
    $('adminSub').textContent = sub;
    DS.setDockActive(tab);
    if (updateHash) history.replaceState(null, '', tab === 'overview' ? location.pathname + location.search : `#${tab}`);
    onTabShown(tab);
  };

  let loadedOnce = { students: false, academics: false, canteen: false, audit: false };
  function onTabShown(tab) {
    if (tab === 'students') {
      if (!loadedOnce.students && A.crud.loadStudents) { loadedOnce.students = true; A.crud.loadStudents(); }
    } else if (tab === 'academics') {
      if (!loadedOnce.academics && A.crud.loadAcademics) { loadedOnce.academics = true; A.crud.loadAcademics(); }
    } else if (tab === 'canteen') {
      if (!loadedOnce.canteen && A.crud.loadCanteen) { loadedOnce.canteen = true; A.crud.loadCanteen(); }
    } else if (tab === 'audit') {
      if (!loadedOnce.audit) { loadedOnce.audit = true; loadLogs(); }
    }
  }
  A.resetLoadedFlags = function () { loadedOnce = { students: true, academics: true, canteen: true, audit: true }; };

  $('adminTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) A.goto(b.dataset.tab);
  });
  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').replace('#', '');
    A.goto(TABS.includes(h) ? h : 'overview', { updateHash: false });
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-goto]');
    if (b) A.goto(b.dataset.goto);
  });

  /* -------------------------------- dashboard -------------------------------- */
  function renderOverview() {
    const d = state.dashboard;
    if (!d) return;
    const s = d.stats;
    const inst = d.institution;
    const settings = d.settings;
    const att = d.attendance_overview || { pct: 0, attended: 0, held: 0 };
    const okAtt = att.pct >= s.threshold;

    $('ovHero').innerHTML = `
      <div class="card ink" style="padding:18px 17px 16px;border-radius:25px">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
          <div style="min-width:0">
            <div class="label">${DS.esc(inst.name)} · ${DS.esc(settings.academicYear)}</div>
            <div style="font-family:var(--font-display);font-size:36px;font-weight:800;letter-spacing:-0.04em;line-height:1.05;margin-top:8px">${DS.fmtNum(s.students_count)}<small style="font-size:13px;font-weight:600;opacity:.72;margin-left:6px;letter-spacing:0">students on roll</small></div>
            <div class="ledger-due">${DS.icon(okAtt ? 'trending_up' : 'warning', 'fill')}Demo attendance ${att.pct}% vs ${s.threshold}% required · ${s.at_risk_subjects} at-risk ${s.at_risk_subjects === 1 ? 'subject' : 'subjects'}</div>
          </div>
          <span class="tag glass" style="flex-shrink:0">${DS.icon('school', 'sm')}${DS.esc(inst.short || 'AIT')}</span>
        </div>
        <div class="ledger-stats">
          <div class="ledger-stat"><i style="background:#FBBF24"></i><div><span>Below threshold</span><b>${DS.fmtNum(s.below_threshold_count)} students</b></div></div>
          <div class="ledger-stat"><i style="background:#FB7185"></i><div><span>Dues accounts</span><b>${DS.fmtNum(s.dues_accounts)}</b></div></div>
          <div class="ledger-stat"><i style="background:#34D399"></i><div><span>Outstanding dues</span><b>${DS.fmtMoney(s.canteen_dues_total)}</b></div></div>
          <div class="ledger-stat"><i style="background:#7DD3FC"></i><div><span>Staff accounts</span><b>${DS.fmtNum(s.users_count)}</b></div></div>
        </div>
        <div class="ledger-actions">
          <button type="button" class="btn white" data-goto="students">${DS.icon('groups', 'fill')}Manage students</button>
          <button type="button" class="btn glass" data-goto="audit">${DS.icon('receipt_long')}Audit log</button>
        </div>
      </div>`;

    $('ovInstSub').textContent = `${inst.name} · ${inst.city || ''} · ${settings.currentSemester || ''}`.replace(/ · $/, '');
    const statRows = [
      { icon: 'account_balance', tone: 'indigo', label: 'Departments', value: `${s.departments_count} departments`, hint: 'CSE, ECE, ME, CIVIL, EEE, IT', tab: 'students' },
      { icon: 'rule', tone: 'teal', label: 'Attendance threshold', value: `${s.threshold}% minimum`, hint: 'Applied to every subject and the overall grade', tab: 'academics' },
      { icon: 'wallet', tone: 'rose', label: 'Canteen ledger', value: `${DS.fmtMoney(s.canteen_dues_total)} outstanding`, hint: `${s.dues_accounts} of ${DS.fmtNum(s.students_count)} accounts carry dues`, tab: 'canteen' },
      { icon: 'campaign', tone: 'amber', label: 'Notices published', value: `${state.notices.length} active`, hint: state.notices[0] ? `Latest: ${state.notices[0].title}` : 'No notices yet', tab: 'overview' },
    ];
    $('ovStats').innerHTML = statRows.map((r) => `
      <div class="list-item" role="button" tabindex="0" data-goto="${r.tab}">
        <span class="bubble ${r.tone}"><span class="icon">${r.icon}</span></span>
        <div class="grow" style="min-width:0">
          <div class="title">${DS.esc(r.label)}</div>
          <div class="sub">${DS.esc(r.hint)}</div>
        </div>
        <div class="side"><span class="tag ${r.tone}">${DS.esc(r.value)}</span></div>
      </div>`).join('');
    $('ovStats').querySelectorAll('[data-goto]').forEach((el) => {
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } });
    });

    // settings form
    $('setThreshold').value = settings.minAttendancePercent;
    $('setTtl').value = settings.qrTtlSeconds;
    $('setYear').value = settings.academicYear || '';
    $('setSemester').value = settings.currentSemester || '';
    $('setInstName').value = inst.name || '';
    $('setInstShort').value = inst.short || '';
    $('setInstCity').value = inst.city || '';
    $('setInstMotto').value = inst.motto || '';

    // notices
    renderNotices();

    // recent audit
    $('ovAudit').innerHTML = (d.recent_audit || []).length
      ? d.recent_audit.map((e) => auditRowHTML(e, { compact: true })).join('')
      : '<div class="recent-empty">No audit entries yet.</div>';

    // key + chain
    const k = d.qrPublicKey || {};
    const chain = d.audit_chain || {};
    $('ovKey').innerHTML = `
      ${chainBanner(chain)}
      <div class="key-box" style="margin-top:10px">
        <div class="key-row"><span>Alg</span><code>EdDSA · Ed25519 · JWS compact</code></div>
        <div class="key-row"><span>Key id</span><code>${DS.esc(k.kid || '—')}</code></div>
        <div class="key-row"><span>Public</span><code>${DS.esc(k.fingerprint || '—')}</code></div>
        <div class="key-row"><span>Head</span><code>${DS.esc(String(chain.head || 'GENESIS').slice(0, 40))}${chain.head ? '…' : ''}</code></div>
      </div>
      <div class="hint" style="margin-top:8px">${DS.icon('info', 'sm')} Verifiers fetch the public key from <code>/api/id/public-key</code>; private keys never leave the server.</div>`;
  }

  function renderNotices() {
    const host = $('ovNotices');
    if (!state.notices.length) {
      host.innerHTML = '<div class="recent-empty">No notices yet — broadcast one to reach every student.</div>';
      return;
    }
    host.innerHTML = state.notices.slice(0, 4).map((n) => `
      <div class="notice-item">
        <b>${DS.esc(n.title)}</b>
        <p>${DS.esc(n.message)}</p>
        <span>${DS.esc(n.by || 'Administrator')} · ${DS.timeAgo(n.at)}</span>
      </div>`).join('');
  }
  A.renderNotices = renderNotices;

  A.refreshDashboard = async function refreshDashboard({ silent = false } = {}) {
    try {
      const d = await DS.api('/api/admin/dashboard');
      state.dashboard = d;
      state.notices = d.notices || [];
      renderOverview();
      return d;
    } catch (err) {
      if (!silent) {
        DS.toast(err.message, 'danger');
        if (!state.dashboard) $('ovHero').innerHTML = `<div class="card"><div class="notice danger">${DS.icon('error')}<span>${DS.esc(err.message)}</span></div></div>`;
      }
      return null;
    }
  };

  /* -------------------------------- settings -------------------------------- */
  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveSettingsBtn');
    const errEl = $('setError');
    const showErr = (msg) => { errEl.hidden = !msg; errEl.innerHTML = msg ? `${DS.icon('error')}<span>${DS.esc(msg)}</span>` : ''; };
    showErr('');
    const payload = {
      minAttendancePercent: Number($('setThreshold').value),
      qrTtlSeconds: Number($('setTtl').value),
      academicYear: $('setYear').value.trim(),
      currentSemester: $('setSemester').value.trim(),
      institution: {
        name: $('setInstName').value.trim(),
        short: $('setInstShort').value.trim(),
        city: $('setInstCity').value.trim(),
        motto: $('setInstMotto').value.trim(),
      },
    };
    if (!Number.isFinite(payload.minAttendancePercent) || payload.minAttendancePercent < 50 || payload.minAttendancePercent > 95) { showErr('Minimum attendance must be between 50% and 95%.'); $('setThreshold').focus(); return; }
    if (!Number.isFinite(payload.qrTtlSeconds) || payload.qrTtlSeconds < 30 || payload.qrTtlSeconds > 600) { showErr('QR validity must be between 30 and 600 seconds.'); $('setTtl').focus(); return; }
    if (payload.academicYear.length < 4) { showErr('Academic year is required (e.g. 2026–27).'); $('setYear').focus(); return; }
    if (payload.currentSemester.length < 3) { showErr('Semester is required (e.g. Semester 5).'); $('setSemester').focus(); return; }
    if (payload.institution.name.length < 3) { showErr('Institution name is required.'); $('setInstName').focus(); return; }
    DS.setBusy(btn, true);
    try {
      const res = await DS.api('/api/admin/settings', { method: 'PUT', body: payload });
      await A.refreshDashboard({ silent: true });
      if (A.crud.reloadAll) A.crud.reloadAll();
      if (res.changed) DS.toast(`Settings saved · ${(res.changes || []).join(' · ')}`, 'success', 'tune');
      else DS.toast('No changes to save — settings already up to date.', 'info', 'info');
    } catch (err) {
      showErr(err.message);
      DS.toast(err.message, 'danger');
    } finally {
      DS.setBusy(btn, false);
    }
  });

  /* --------------------------------- notices -------------------------------- */
  A.openNoticeModal = function openNoticeModal() {
    DS.modal({
      title: 'Broadcast notice',
      subtitle: 'Appears in every student’s notification tray',
      body: `
        <div class="field">
          <label for="ntTitle">Title</label>
          <input class="input" id="ntTitle" type="text" maxlength="70" placeholder="e.g. Canteen closed on Friday" autocomplete="off">
        </div>
        <div class="field">
          <label for="ntMsg">Message</label>
          <textarea class="input" id="ntMsg" rows="4" maxlength="320" placeholder="Keep it short and actionable — up to 320 characters."></textarea>
        </div>
        <div class="modal-error" id="ntError" hidden></div>`,
      footer: `<button type="button" class="btn primary grow" id="ntSend"><span class="icon">campaign</span>Send notice</button>`,
      onOpen(sheet) {
        const titleEl = sheet.querySelector('#ntTitle');
        const msgEl = sheet.querySelector('#ntMsg');
        const errEl = sheet.querySelector('#ntError');
        const sendBtn = sheet.querySelector('#ntSend');
        const showErr = (m) => { errEl.hidden = !m; errEl.innerHTML = m ? `${DS.icon('error')}<span>${DS.esc(m)}</span>` : ''; };
        titleEl.focus();
        sendBtn.addEventListener('click', async () => {
          showErr('');
          const title = titleEl.value.trim(); const message = msgEl.value.trim();
          if (title.length < 3) { showErr('Notice title must be at least 3 characters.'); titleEl.focus(); return; }
          if (message.length < 5) { showErr('Notice message must be at least 5 characters.'); msgEl.focus(); return; }
          DS.setBusy(sendBtn, true);
          try {
            const res = await DS.api('/api/admin/notice', { method: 'POST', body: { title, message } });
            state.notices = res.notices || [];
            if (state.dashboard) state.dashboard.notices = state.notices;
            renderNotices();
            DS.closeModal();
            DS.toast('Notice broadcast to all students', 'success', 'campaign');
            A.refreshDashboard({ silent: true });
          } catch (err) { showErr(err.message); DS.setBusy(sendBtn, false); }
        });
      },
    });
  };

  /* ---------------------------------- audit ---------------------------------- */
  function logQuery() {
    const l = state.log;
    const p = new URLSearchParams();
    p.set('category', l.category); p.set('status', l.status); p.set('limit', String(l.limit));
    if (l.q) p.set('q', l.q);
    return p.toString();
  }

  async function loadLogs() {
    const seq = ++state.logsSeq;
    try {
      const res = await DS.api(`/api/admin/logs?${logQuery()}`);
      if (seq !== state.logsSeq) return;
      state.logsLoaded = true;
      renderLogs(res);
    } catch (err) {
      if (seq !== state.logsSeq) return;
      $('logList').innerHTML = DS.errorCard(err.message, 'retryLogs');
      const retry = $('retryLogs');
      if (retry) retry.addEventListener('click', loadLogs);
    }
  }
  A.loadLogs = loadLogs;

  function renderLogs(res) {
    const logs = res.logs || [];
    $('chainHost').innerHTML = chainBanner(res.audit_chain || {});
    $('logCount').innerHTML = `<span>Showing ${logs.length} of ${DS.fmtNum(res.total || 0)} matching ${res.total === 1 ? 'entry' : 'entries'}</span><span class="tag">${DS.icon('lock', 'sm')}Append-only</span>`;
    $('logList').innerHTML = logs.length
      ? logs.map((e) => auditRowHTML(e)).join('')
      : DS.emptyState({ icon: 'search_off', tone: 'indigo', title: 'No audit entries match', text: 'Clear the filters or search for something else.' });
    const hint = $('logMoreHint');
    const total = res.total || 0;
    if (logs.length < total && state.log.limit < 300) {
      hint.innerHTML = `<button type="button" class="btn soft sm w-full" id="logMoreBtn">${DS.icon('expand_more')}Load more (${DS.fmtNum(total - logs.length)} older entries)</button>`;
      const btn = $('logMoreBtn');
      if (btn) btn.addEventListener('click', () => { state.log.limit = Math.min(300, state.log.limit + 120); loadLogs(); });
    } else {
      hint.innerHTML = total > 300 ? 'Newest 300 entries shown — export the CSV for the complete history.' : '';
    }
  }

  $('logFilters').addEventListener('click', (e) => {
    const c = e.target.closest('[data-cat]');
    if (!c) return;
    state.log.category = c.dataset.cat; state.log.limit = 80;
    $('logFilters').querySelectorAll('.fchip').forEach((x) => x.classList.toggle('on', x === c));
    loadLogs();
  });
  $('logStatus').addEventListener('click', (e) => {
    const c = e.target.closest('[data-status]');
    if (!c) return;
    state.log.status = c.dataset.status; state.log.limit = 80;
    $('logStatus').querySelectorAll('.fchip').forEach((x) => x.classList.toggle('on', x === c));
    loadLogs();
  });
  $('logSearch').addEventListener('input', DS.debounce(() => {
    state.log.q = $('logSearch').value.trim(); state.log.limit = 80;
    loadLogs();
  }, 260));

  async function exportCsv(btn) {
    if (btn) DS.setBusy(btn, true);
    try {
      const name = await DS.download(`/api/admin/logs/export?${logQuery()}`, 'audit-logs.csv');
      DS.toast(`Audit CSV exported · ${name}`, 'success', 'download_done');
      refreshAfterAuditWrite();
    } catch (err) { DS.toast(err.message, 'danger'); }
    finally { if (btn) DS.setBusy(btn, false); }
  }
  $('exportLogsBtn').addEventListener('click', (e) => exportCsv(e.currentTarget));

  function refreshAfterAuditWrite() {
    // Export/reset write audit rows — refresh whichever audit views are visible.
    if (loadedOnce.audit) loadLogs();
    A.refreshDashboard({ silent: true });
  }

  /* -------------------------------- demo reset ------------------------------- */
  A.resetDemo = async function resetDemo() {
    const ok = await DS.confirm({
      title: 'Reset demo data?',
      message: 'Students, subjects, the canteen menu, ledger entries, notifications, audit log and settings return to the seeded state. Signing keys are regenerated. Accounts you added are removed.',
      confirmLabel: 'Reset everything', tone: 'danger', icon: 'restart_alt',
    });
    if (!ok) return;
    try {
      DS.toast('Resetting demo data…', 'info', 'restart_alt');
      const res = await DS.api('/api/demo/reset', { method: 'POST', body: {} });
      state.log = { category: 'all', status: 'all', q: '', limit: 80 };
      state.logsLoaded = false;
      loadedOnce.audit = false;
      $('logSearch').value = '';
      $('logFilters').querySelectorAll('.fchip').forEach((x) => x.classList.toggle('on', x.dataset.cat === 'all'));
      $('logStatus').querySelectorAll('.fchip').forEach((x) => x.classList.toggle('on', x.dataset.status === 'all'));
      await A.refreshDashboard({ silent: true });
      if (A.crud.reloadAll) await A.crud.reloadAll();
      if (state.tab === 'audit') { loadedOnce.audit = true; loadLogs(); }
      const mode = res.persistence && res.persistence.mode === 'supabase' ? 'synced to Supabase' : 'saved locally';
      DS.toast(`Demo data restored · ${mode}`, 'success', 'restart_alt');
      DS.refreshUnread();
    } catch (err) { DS.toast(err.message, 'danger'); }
  };

  /* ------------------------------- quick actions ------------------------------ */
  $('quickGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const act = b.dataset.action;
    if (act === 'add-student') {
      A.goto('students');
      if (!loadedOnce.students && A.crud.loadStudents) { loadedOnce.students = true; A.crud.loadStudents().then(() => A.crud.openStudentModal && A.crud.openStudentModal(null)); }
      else if (A.crud.openStudentModal) A.crud.openStudentModal(null);
    } else if (act === 'add-subject') {
      A.goto('academics');
      if (!loadedOnce.academics && A.crud.loadAcademics) { loadedOnce.academics = true; A.crud.loadAcademics().then(() => A.crud.openSubjectModal && A.crud.openSubjectModal(null)); }
      else if (A.crud.openSubjectModal) A.crud.openSubjectModal(null);
    } else if (act === 'notice') A.openNoticeModal();
    else if (act === 'export') exportCsv(b);
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action="notice"]');
    if (b && !b.closest('#quickGrid')) A.openNoticeModal();
  });

  /* ---------------------------------- boot ---------------------------------- */
  DS.mountChrome(user, { active: 'overview' });
  const bootHash = (location.hash || '').replace('#', '');
  const initial = TABS.includes(bootHash) ? bootHash : 'overview';

  // Register CRUD modules (admin-crud.js loads before this file and queues its init).
  if (A.crud.init) {
    try { A.crud.init(); } catch (err) { console.error('CRUD init failed', err); }
  }

  const dash = await A.refreshDashboard();
  if (dash) {
    // After the dashboard arrives the threshold / semester shown on lazy tabs is known.
    A.goto(initial, { updateHash: false, force: true });
  }
})();
