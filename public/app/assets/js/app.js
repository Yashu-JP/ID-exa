/* ==================================================================
   DIGITAL SMART ID — shared front-end runtime (Aurora Ledger)
   Classic script: exposes window.DS with API, theme, chrome, sheets,
   toasts and formatting helpers. No build step, no dependencies.
   ================================================================== */
(function () {
  'use strict';

  const DS = (window.DS = {});
  const THEME_KEY = 'dsid-theme';
  const themeListeners = [];

  /* ----------------------------- formatting ----------------------------- */
  DS.esc = function (value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  };
  DS.icon = function (name, cls = '') {
    return `<span class="icon ${cls}" aria-hidden="true">${name}</span>`;
  };
  DS.fmtMoney = function (n) {
    const v = Number(n) || 0;
    return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  DS.fmtNum = function (n) { return (Number(n) || 0).toLocaleString('en-IN'); };
  DS.fmtDate = function (ts, opts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-GB', opts || { day: '2-digit', month: 'short', year: 'numeric' });
  };
  DS.fmtDateTime = function (ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  DS.timeAgo = function (ts) {
    const diff = Date.now() - Number(ts || 0);
    if (diff < 0) return 'just now';
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    if (d === 1) return 'yesterday';
    if (d < 30) return `${d}d ago`;
    return DS.fmtDate(ts, { day: 'numeric', month: 'short' });
  };
  DS.fmtBytes = function (bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  };
  DS.toneFor = function (tone) {
    const map = { info: 'indigo', success: 'mint', warn: 'amber', danger: 'coral', ok: 'mint', deny: 'coral', error: 'coral' };
    return map[tone] || tone || 'indigo';
  };
  DS.initials = function (name) {
    const words = String(name || '')
      .replace(/^(dr|mr|mrs|ms|prof|shri|smt)\.?\s+/i, '')
      .split(/\s+/).filter(Boolean);
    return ((words[0]?.[0] || 'U') + (words[1]?.[0] || '')).toUpperCase();
  };
  DS.ordinalDay = function (ts) {
    const d = new Date(ts || Date.now());
    return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  };

  /* ------------------------------- theme -------------------------------- */
  DS.getTheme = function () {
    try { return localStorage.getItem(THEME_KEY) === 'midnight' ? 'midnight' : 'daylight'; } catch (_) { return 'daylight'; }
  };
  DS.applyTheme = function (theme) {
    const next = theme === 'midnight' ? 'midnight' : 'daylight';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch (_) { /* ignore */ }
    themeListeners.forEach((fn) => { try { fn(next); } catch (_) { /* ignore */ } });
    return next;
  };
  DS.toggleTheme = function () {
    const next = DS.getTheme() === 'midnight' ? 'daylight' : 'midnight';
    DS.applyTheme(next);
    DS.toast(next === 'midnight' ? 'Midnight grade applied' : 'Daylight grade applied', 'info', next === 'midnight' ? 'dark_mode' : 'light_mode');
    return next;
  };
  DS.onTheme = function (fn) { themeListeners.push(fn); fn(DS.getTheme()); };
  DS.themeIcon = function (theme) { return theme === 'midnight' ? 'light_mode' : 'dark_mode'; };

  /* -------------------------------- API --------------------------------- */
  DS.api = async function (path, opts = {}) {
    const { method = 'GET', body, allow401 = false } = opts;
    const init = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch(path, init); }
    catch (_) { throw Object.assign(new Error('Cannot reach the local server. Is it running on port 4173?'), { code: 'NETWORK' }); }
    if (res.status === 401 && !allow401) {
      location.replace('/app/login.html');
      throw Object.assign(new Error('Your session has expired. Redirecting to sign in…'), { code: 'UNAUTHENTICATED', status: 401 });
    }
    const ct = res.headers.get('content-type') || '';
    let data = null;
    if (ct.includes('application/json')) { try { data = await res.json(); } catch (_) { data = null; } }
    else { try { data = await res.text(); } catch (_) { data = ''; } }
    if (!res.ok) {
      const message = (data && data.message) || `Request failed (${res.status})`;
      throw Object.assign(new Error(message), { status: res.status, code: data && data.error, data });
    }
    return data;
  };

  DS.download = async function (path, fallbackName = 'download.pdf') {
    let res;
    try { res = await fetch(path, { credentials: 'same-origin' }); }
    catch (_) { throw new Error('Cannot reach the local server.'); }
    if (!res.ok) {
      let data = null; try { data = await res.json(); } catch (_) { /* ignore */ }
      throw new Error((data && data.message) || 'Download failed.');
    }
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename="?([^";]+)"?/i);
    const name = (m && m[1]) || fallbackName;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return name;
  };

  DS.setBusy = function (btn, busy) {
    if (!btn) return;
    if (busy) { btn.dataset.wasDisabled = btn.disabled ? '1' : ''; btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
    else { btn.removeAttribute('aria-busy'); btn.disabled = btn.dataset.wasDisabled === '1'; delete btn.dataset.wasDisabled; }
  };

  /* ------------------------------- toasts ------------------------------- */
  DS.toast = function (message, tone = 'info', icon = null) {
    let host = document.querySelector('.toasts');
    if (!host) { host = document.createElement('div'); host.className = 'toasts'; document.body.appendChild(host); }
    const ic = icon || ({ success: 'check_circle', warn: 'warning', danger: 'error', info: 'info' }[tone] || 'info');
    const el = document.createElement('div');
    el.className = `toast ${tone}`;
    el.setAttribute('role', 'status');
    el.innerHTML = `${DS.icon(ic)}<span>${DS.esc(message)}</span>`;
    host.appendChild(el);
    while (host.children.length > 3) host.firstElementChild.remove();
    setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 280); }, tone === 'danger' ? 4800 : 3200);
  };

  /* ------------------------------- modals ------------------------------- */
  let activeModal = null;

  DS.closeModal = function () {
    if (!activeModal) return;
    const { el, onClose } = activeModal;
    activeModal = null;
    document.body.style.overflow = '';
    el.classList.remove('open');
    setTimeout(() => el.remove(), 280);
    if (typeof onClose === 'function') { try { onClose(); } catch (_) { /* ignore */ } }
  };

  DS.modal = function ({ title = '', subtitle = '', body = '', footer = '', onOpen = null, onClose = null } = {}) {
    // close any existing sheet without firing its callbacks twice
    if (activeModal) {
      const prev = activeModal; activeModal = null;
      prev.el.classList.remove('open');
      setTimeout(() => prev.el.remove(), 250);
    }
    const wrap = document.createElement('div');
    wrap.className = 'sheet-backdrop';
    wrap.id = 'dsModal';
    wrap.innerHTML = `
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${DS.esc(title || 'Dialog')}">
        <div class="sheet-grip"></div>
        <div class="sheet-head">
          <div class="grow"><div class="sheet-title">${DS.esc(title)}</div>${subtitle ? `<div class="sheet-sub">${DS.esc(subtitle)}</div>` : ''}</div>
          <button type="button" class="sheet-close" data-close aria-label="Close">${DS.icon('close')}</button>
        </div>
        <div class="sheet-body">${body}</div>
        ${footer ? `<div class="sheet-foot">${footer}</div>` : ''}
      </div>`;
    document.body.appendChild(wrap);
    document.body.style.overflow = 'hidden';
    activeModal = { el: wrap, onClose };
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) DS.closeModal();
      const closer = e.target.closest('[data-close]');
      if (closer && wrap.contains(closer)) DS.closeModal();
    });
    requestAnimationFrame(() => wrap.classList.add('open'));
    if (typeof onOpen === 'function') { try { onOpen(wrap.querySelector('.sheet')); } catch (err) { console.error(err); } }
    return wrap.querySelector('.sheet');
  };

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && activeModal) DS.closeModal(); });

  DS.confirm = function ({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'danger', icon = 'help' } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
      DS.modal({
        title,
        body: `<div class="row" style="align-items:flex-start;gap:12px">
            <span class="bubble ${tone === 'danger' ? 'coral' : tone === 'warn' ? 'amber' : 'indigo'} lg">${DS.icon(icon)}</span>
            <p class="body" style="padding-top:4px">${message}</p>
          </div>`,
        footer: `<button type="button" class="btn ghost grow" data-cancel>${DS.esc(cancelLabel)}</button>
          <button type="button" class="btn ${tone === 'danger' ? 'danger' : tone === 'warn' ? 'primary' : 'dark'} grow" data-confirm>${DS.esc(confirmLabel)}</button>`,
        onOpen: (m) => {
          m.querySelector('[data-cancel]').addEventListener('click', () => { finish(false); DS.closeModal(); });
          m.querySelector('[data-confirm]').addEventListener('click', () => { finish(true); DS.closeModal(); });
        },
        onClose: () => finish(false),
      });
    });
  };

  /* --------------------------- account & notifications ------------------ */
  const ROLE_CAPS = {
    student: ['View Digital ID & refresh signed QR', 'Plan bunks and mark timetable attendance', 'Upload documents, link APAAR (simulated)', 'Pay cafe dues in full or in part'],
    faculty: ['Scan and verify signed QR credentials', 'View verified identity certificate', 'Search students (academic info only)', 'No APAAR, documents or financial data'],
    canteen: ['Record cafe purchases to ledgers', 'Collect full or partial payments', 'View dues only (no attendance or ID)', 'Print / download payment receipts'],
    admin: ['Institution dashboard & full CRUD', 'Manage students, subjects, menu, users', 'Broadcast notices & export audit trail', 'Never sees raw APAAR numbers'],
  };

  DS.openAccount = function (user, opts = {}) {
    const caps = ROLE_CAPS[user.role] || [];
    const modal = DS.modal({
      title: 'Account & settings',
      subtitle: `${user.roleLabel} · session secured by HttpOnly cookie`,
      body: `
        <div class="row" style="gap:12px">
          <span class="avatar lg">${DS.esc(user.initials)}</span>
          <div class="grow">
            <div class="headline">${DS.esc(user.name)}</div>
            <div class="small muted" style="margin-top:2px">${DS.esc(user.email || '')}</div>
            <div class="chip-row" style="margin-top:6px"><span class="tag indigo">${DS.icon('verified_user')}${DS.esc(user.roleLabel)}</span></div>
          </div>
        </div>
        <div class="card flat" style="padding:12px;border-radius:15px;background:var(--well)">
          <div class="label" style="margin-bottom:7px">What this role can do</div>
          <div class="stack" style="gap:6px">
            ${caps.map((c) => `<div class="row" style="align-items:flex-start;gap:7px"><span class="icon sm" style="color:var(--mint)">check_circle</span><span class="small muted" style="line-height:1.4">${DS.esc(c)}</span></div>`).join('')}
          </div>
        </div>
        <div>
          <div class="label" style="margin-bottom:6px">Colour grade</div>
          <div class="seg fill" id="acctThemeSeg">
            <button type="button" data-theme-choice="daylight">${DS.icon('light_mode')}Daylight</button>
            <button type="button" data-theme-choice="midnight">${DS.icon('dark_mode')}Midnight</button>
          </div>
        </div>
        <div class="grid-2">
          <button type="button" class="btn outline sm" id="acctVerifyBtn">${DS.icon('qr_code_scanner')}Public verifier</button>
          <a class="btn outline sm" href="/" target="_blank" rel="noopener">${DS.icon('deployed_code')}Showcase console</a>
        </div>
        <button type="button" class="btn ghost sm" id="acctResetBtn">${DS.icon('restart_alt')}Reset demo data to seed</button>
      `,
      footer: `<button type="button" class="btn ghost grow" data-close>Close</button><button type="button" class="btn danger grow" id="acctLogoutBtn">${DS.icon('logout')}Sign out</button>`,
      onOpen: (m) => {
        const syncSeg = () => m.querySelectorAll('[data-theme-choice]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.themeChoice === DS.getTheme())));
        DS.onTheme(syncSeg);
        m.querySelectorAll('[data-theme-choice]').forEach((b) => b.addEventListener('click', () => { DS.applyTheme(b.dataset.themeChoice); syncSeg(); }));
        m.querySelector('#acctVerifyBtn').addEventListener('click', () => window.open('/app/verify.html', '_blank', 'noopener'));
        m.querySelector('#acctResetBtn').addEventListener('click', async () => {
          const yes = await DS.confirm({ title: 'Reset demo data?', message: 'Uploaded files, payments, attendance edits, notices and audit history return to the seeded state. You stay signed in.', confirmLabel: 'Reset demo', icon: 'restart_alt' });
          if (!yes) return;
          try {
            await DS.api('/api/demo/reset', { method: 'POST', body: {} });
            DS.toast('Demo data restored — reloading…', 'success', 'restart_alt');
            setTimeout(() => location.reload(), 800);
          } catch (err) { DS.toast(err.message, 'danger'); }
        });
        m.querySelector('#acctLogoutBtn').addEventListener('click', async () => {
          try { await DS.api('/api/auth/logout', { method: 'POST', body: {} }); } catch (_) { /* ignore */ }
          location.replace('/app/login.html');
        });
      },
    });
    return modal;
  };

  DS.setUnread = function (n) {
    const dot = document.getElementById('notifDot');
    if (!dot) return;
    if (n > 0) { dot.hidden = false; dot.textContent = n > 9 ? '9+' : String(n); } else { dot.hidden = true; }
  };

  DS.refreshUnread = async function () {
    if (!document.getElementById('notifBtn')) return;
    try { const data = await DS.api('/api/notifications'); DS.setUnread(data.unread || 0); } catch (_) { /* ignore */ }
  };

  DS.openNotifications = async function () {
    const modal = DS.modal({
      title: 'Notifications',
      subtitle: 'Campus updates addressed to you',
      body: `<div id="notifBody"><div class="stack" style="gap:8px"><div class="skeleton" style="height:58px"></div><div class="skeleton" style="height:58px"></div><div class="skeleton" style="height:58px"></div></div></div>`,
      footer: `<button type="button" class="btn ghost grow" data-close>Close</button><button type="button" class="btn soft" id="notifReadAll">${DS.icon('done_all')}Mark all read</button>`,
      onOpen: (m) => {
        const body = m.querySelector('#notifBody');
        const readAll = m.querySelector('#notifReadAll');
        const render = (list) => {
          if (!list.length) { body.innerHTML = `<div class="empty"><span class="bubble lg indigo">${DS.icon('notifications_none')}</span><div class="title">You're all caught up</div><div class="body">Alerts about attendance, payments, documents and ID checks will appear here.</div></div>`; return; }
          body.innerHTML = `<div class="list">${list.map((n) => `
            <button type="button" class="list-item w-full" data-nid="${DS.esc(n.id)}" style="text-align:left;background:none;border-left:0;border-right:0;border-top:0;cursor:${n.read ? 'default' : 'pointer'}">
              <span class="bubble ${DS.toneFor(n.tone)} sm">${DS.icon(n.icon || 'notifications')}</span>
              <span class="grow">
                <span class="title" style="display:block">${DS.esc(n.title)} ${n.read ? '' : '<span class="dot-live" style="margin-left:3px;background:var(--indigo);box-shadow:none"></span>'}</span>
                <span class="sub" style="display:block">${DS.esc(n.body)}</span>
                <span class="tiny dim" style="display:block;margin-top:3px">${DS.esc(DS.timeAgo(n.at))}</span>
              </span>
            </button>`).join('')}</div>`;
          body.querySelectorAll('[data-nid]').forEach((btn) => btn.addEventListener('click', async () => {
            const id = btn.dataset.nid;
            try {
              await DS.api(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', body: {} });
              btn.querySelector('.dot-live')?.remove();
              btn.style.cursor = 'default';
              DS.refreshUnread();
            } catch (_) { /* ignore */ }
          }));
        };
        (async () => {
          try {
            const data = await DS.api('/api/notifications');
            render(data.notifications || []);
            DS.setUnread(data.unread || 0);
          } catch (err) {
            body.innerHTML = `<div class="notice danger">${DS.icon('error')}<span>${DS.esc(err.message)}</span></div>`;
          }
        })();
        readAll.addEventListener('click', async () => {
          DS.setBusy(readAll, true);
          try {
            await DS.api('/api/notifications/read-all', { method: 'POST', body: {} });
            DS.setUnread(0);
            const data = await DS.api('/api/notifications');
            render((data.notifications || []).map((n) => ({ ...n, read: true })));
            DS.toast('All notifications marked read', 'success', 'done_all');
          } catch (err) { DS.toast(err.message, 'danger'); }
          finally { DS.setBusy(readAll, false); }
        });
      },
    });
    return modal;
  };

  /* ------------------------------- chrome ------------------------------- */
  const DOCKS = {
    student: [
      { id: 'dashboard', href: 'dashboard.html', icon: 'space_dashboard', label: 'Home' },
      { id: 'digital-id', href: 'digital-id.html', icon: 'id_card', label: 'Digital ID' },
      { id: 'attendance', href: 'attendance.html', icon: 'calculate', label: 'Bunk' },
      { id: 'documents', href: 'documents.html', icon: 'folder_managed', label: 'Vault' },
      { id: 'ledger', href: 'ledger.html', icon: 'restaurant', label: 'Ledger' },
    ],
    faculty: [
      { id: 'scanner', href: 'scanner.html', icon: 'qr_code_scanner', label: 'Verify' },
      { id: 'lookup', href: 'scanner.html#lookup', icon: 'groups', label: 'Students' },
    ],
    canteen: [
      { id: 'counter', href: 'canteen.html', icon: 'point_of_sale', label: 'Counter' },
      { id: 'dues', href: 'canteen.html#dues', icon: 'account_balance_wallet', label: 'Dues' },
    ],
    admin: [
      { id: 'overview', href: 'admin.html', icon: 'space_dashboard', label: 'Overview' },
      { id: 'students', href: 'admin.html#students', icon: 'groups', label: 'Students' },
      { id: 'academics', href: 'admin.html#academics', icon: 'menu_book', label: 'Academics' },
      { id: 'canteen', href: 'admin.html#canteen', icon: 'storefront', label: 'Canteen' },
      { id: 'audit', href: 'admin.html#audit', icon: 'policy', label: 'Audit' },
    ],
  };

  DS.setDockActive = function (activeId) {
    document.querySelectorAll('#dock [data-dock]').forEach((a) => {
      const on = a.dataset.dock === activeId;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  };

  DS.mountChrome = function (user, { active = '', showNotif = true } = {}) {
    const top = document.getElementById('topbar');
    if (top) {
      top.innerHTML = `
        <div class="brand">
          <span class="brand-mark">${DS.icon('badge', 'fill')}</span>
          <span class="brand-copy">
            <span class="brand-title">DIGITAL SMART ID</span>
            <span class="brand-sub">${DS.esc(user.title || user.roleLabel)}</span>
          </span>
        </div>
        <div class="topbar-actions">
          <button type="button" class="icon-btn" id="themeBtn" aria-label="Switch colour theme" title="Switch colour grade">${DS.icon(DS.themeIcon(DS.getTheme()))}</button>
          ${showNotif ? `<button type="button" class="icon-btn" id="notifBtn" aria-label="Notifications" title="Notifications">${DS.icon('notifications')}<span class="dot" id="notifDot" hidden>0</span></button>` : ''}
          <button type="button" class="avatar-chip" id="accountBtn" aria-label="Account and settings" title="${DS.esc(user.name)}">${DS.esc(user.initials)}</button>
        </div>`;
      top.querySelector('#themeBtn').addEventListener('click', DS.toggleTheme);
      if (showNotif) top.querySelector('#notifBtn').addEventListener('click', DS.openNotifications);
      top.querySelector('#accountBtn').addEventListener('click', () => DS.openAccount(user));
      DS.onTheme((t) => {
        const btn = document.getElementById('themeBtn');
        if (btn) { btn.innerHTML = DS.icon(DS.themeIcon(t)); btn.title = t === 'midnight' ? 'Switch to Daylight grade' : 'Switch to Midnight grade'; }
      });
      if (showNotif) DS.refreshUnread();
    }
    const dock = document.getElementById('dock');
    if (dock) {
      const items = DOCKS[user.role] || [];
      dock.innerHTML = items.map((it) => `<a href="${it.href}" data-dock="${it.id}" class="${it.id === active ? 'active' : ''}" ${it.id === active ? 'aria-current="page"' : ''}>${DS.icon(it.icon)}<span>${DS.esc(it.label)}</span></a>`).join('');
    }
    // periodically keep unread badge fresh while the tab is open
    if (showNotif && !DS._unreadTimer) {
      DS._unreadTimer = setInterval(() => { if (!document.hidden) DS.refreshUnread(); }, 30000);
    }
  };

  /* ------------------------------- session ------------------------------ */
  DS.session = async function () {
    try {
      const data = await DS.api('/api/auth/session', { allow401: true });
      return data.authenticated ? data.user : null;
    } catch (_) { return null; }
  };

  DS.requireSession = async function (allowedRoles = null) {
    const user = await DS.session();
    if (!user) {
      location.replace('/app/login.html');
      return new Promise(() => {});
    }
    if (Array.isArray(allowedRoles) && !allowedRoles.includes(user.role)) {
      DS.toast('Your role cannot open that screen — taking you home.', 'warn', 'lock');
      setTimeout(() => location.replace(user.home || '/app/login.html'), 1000);
      return new Promise(() => {});
    }
    return user;
  };

  /* ----------------------------- small helpers -------------------------- */
  DS.debounce = function (fn, ms = 250) {
    let t; return function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
  };
  DS.emptyState = function ({ icon = 'inbox', tone = 'indigo', title = 'Nothing here yet', text = '' }) {
    return `<div class="empty"><span class="bubble lg ${tone}">${DS.icon(icon)}</span><div class="title">${DS.esc(title)}</div>${text ? `<div class="body">${DS.esc(text)}</div>` : ''}</div>`;
  };
  DS.skeletonList = function (n = 3, h = 64) {
    return `<div class="stack" style="gap:8px">${Array.from({ length: n }).map(() => `<div class="skeleton" style="height:${h}px;border-radius:15px"></div>`).join('')}</div>`;
  };
  DS.errorCard = function (message, retryId = null) {
    return `<div class="card"><div class="notice danger">${DS.icon('error')}<span class="grow">${DS.esc(message)}</span>${retryId ? `<button type="button" class="btn xs outline" id="${retryId}">Retry</button>` : ''}</div></div>`;
  };
  DS.ringSvg = function (pct, { size = 104, stroke = 9, color = 'url(#ringGrad)' } = {}) {
    const r = (size - stroke) / 2 - 2;
    const c = 2 * Math.PI * r;
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    const offset = c * (1 - p / 100);
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
      <defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#34D399"/><stop offset="55%" stop-color="#2DD4BF"/><stop offset="100%" stop-color="#38BDF8"/></linearGradient></defs>
      <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"/>
      <circle class="ring-fg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${color}" stroke-width="${stroke}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" stroke-linecap="round"/>
    </svg>`;
  };
})();
