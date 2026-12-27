/* Admin CRUD — students, academics (subjects) and canteen menu. Registers on window.ADMIN.crud. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const A = (window.ADMIN = window.ADMIN || {});
  const crud = (A.crud = A.crud || {});

  const YEARS = ['First Year', 'Second Year', 'Third Year', 'Fourth Year'];
  const ITEM_CATS = ['Meals', 'Snacks', 'Beverages', 'Other'];

  let students = [];
  let meta = { departments: [], threshold: 80 };
  let stuFilter = 'all';
  let stuQuery = '';
  let subjects = [];
  let attMeta = { threshold: 80, semester: '', overall: { pct: 0, attended: 0, held: 0 }, atRisk: [] };
  let items = [];

  const fld = (label, control, hint = '', forId = '') => `
    <div class="field" style="margin:0 0 10px">
      <label ${forId ? `for="${forId}"` : ''}>${label}</label>
      ${control}
      ${hint ? `<div class="hint">${hint}</div>` : ''}
    </div>`;
  const errBox = (id) => `<div class="modal-error" id="${id}" hidden></div>`;
  const showErrIn = (sheet, id) => (msg) => {
    const el = sheet.querySelector(`#${id}`);
    if (!el) return;
    el.hidden = !msg;
    el.innerHTML = msg ? `${DS.icon('error')}<span>${DS.esc(msg)}</span>` : '';
  };
  const closeThen = (fn) => { DS.closeModal(); if (fn) setTimeout(fn, 60); };

  /* =========================================================================
     STUDENTS
     ========================================================================= */
  async function loadStudents() {
    try {
      const res = await DS.api('/api/admin/students');
      students = res.students || [];
      meta = { departments: res.departments || [], threshold: res.threshold || 80 };
      renderStudents();
    } catch (err) {
      $('stuList').innerHTML = DS.errorCard(err.message, 'retryStudents');
      const r = $('retryStudents');
      if (r) r.addEventListener('click', loadStudents);
    }
  }
  crud.loadStudents = loadStudents;

  function attTone(pct, below) {
    if (below) return 'coral';
    if (pct < 80) return 'amber';
    return 'mint';
  }

  function renderStudents() {
    const T = meta.threshold;
    const q = stuQuery.toLowerCase();
    const filtered = students.filter((s) => {
      if (stuFilter === 'risk' && !s.belowThreshold) return false;
      if (stuFilter === 'dues' && !(Number(s.dues) > 0.001)) return false;
      if (!q) return true;
      return [s.name, s.roll, s.deptCode, s.deptName, s.year, s.email].join(' ').toLowerCase().includes(q);
    });
    const below = students.filter((s) => s.belowThreshold).length;
    const withDues = students.filter((s) => Number(s.dues) > 0.001).length;
    $('stuCount').innerHTML = `<span>${filtered.length} of ${DS.fmtNum(students.length)} students${q ? ` matching “${DS.esc(stuQuery)}”` : ''}</span><span class="tag">${DS.icon('rule', 'sm')}Threshold ${T}%</span>`;
    const host = $('stuList');
    if (!filtered.length) {
      host.innerHTML = !students.length
        ? DS.emptyState({ icon: 'person_add', tone: 'indigo', title: 'No students yet', text: 'Click Add above to register your first student.' })
        : DS.emptyState({ icon: 'person_search', tone: 'indigo', title: 'No students match', text: 'Try another name, roll number or clear the filter chips.' });
      return;
    }
    host.innerHTML = filtered.map((s) => {
      const owes = Number(s.dues) > 0.001;
      const tone = attTone(s.attendancePct, s.belowThreshold);
      const live = s.kind === 'live';
      return `
        <button type="button" class="tile tap student-row" data-id="${DS.esc(s.id)}">
          <span class="avatar">${DS.esc(DS.initials(s.name))}</span>
          <span class="s-main">
            <span class="s-name">${DS.esc(s.name)}</span>
            <span class="s-sub">${DS.esc(s.roll)} · ${DS.esc(s.deptCode)} · ${DS.esc(s.year)}</span>
            <span class="s-chips">
              <span class="tag ${tone}">${DS.icon('calculate', 'sm')}${s.attendancePct}% att</span>
              <span class="tag ${owes ? 'amber' : 'mint'}">${owes ? `${DS.fmtMoney(s.dues)} due` : 'No dues'}</span>
              ${live ? `<span class="tag indigo">${DS.icon('sync', 'sm')}Live demo</span>` : ''}
            </span>
          </span>
          <span class="chev">${DS.icon('chevron_right')}</span>
        </button>`;
    }).join('');
    // summary counts on the filter chips row
    const totalTag = below + withDues; // (silences unused warnings in some bundlers)
    void totalTag;
  }

  function openStudentModal(st) {
    const editing = !!st;
    const depts = meta.departments.length ? meta.departments : [{ code: st?.deptCode || 'CSE', name: st?.deptName || 'Computer Science & Engineering' }];
    const s = st || { name: '', roll: '', deptCode: 'CSE', year: 'Second Year', attendancePct: 85, dues: 0 };
    DS.modal({
      title: editing ? 'Edit student' : 'Add student',
      subtitle: editing ? `${s.roll} · ${s.deptName || s.deptCode}` : 'New registry record — starts with an empty cafe ledger',
      body: `
        ${fld('Full name', `<input class="input" id="sfName" type="text" maxlength="60" value="${DS.esc(s.name)}" placeholder="e.g. Ananya Verma" autocomplete="off">`, '', 'sfName')}
        ${editing
          ? fld('Roll number', `<input class="input" type="text" value="${DS.esc(s.roll)}" disabled>`, 'Roll numbers are permanent identifiers.', '')
          : fld('Roll number', `<input class="input" id="sfRoll" type="text" maxlength="20" placeholder="e.g. AIT26CS101" autocomplete="off" autocapitalize="characters" style="text-transform:uppercase;font-family:var(--font-mono)">`, '4–20 letters/digits — must be unique.', 'sfRoll')}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px">
          ${fld('Department', `<select class="select" id="sfDept">${depts.map((d) => `<option value="${DS.esc(d.code)}" ${d.code === s.deptCode ? 'selected' : ''}>${DS.esc(d.code)} — ${DS.esc(d.name)}</option>`).join('')}</select>`, '', 'sfDept')}
          ${fld('Year', `<select class="select" id="sfYear">${YEARS.map((y) => `<option ${y === s.year ? 'selected' : ''}>${y}</option>`).join('')}</select>`, '', 'sfYear')}
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px">
          ${fld('Attendance %', `<input class="input" id="sfAtt" type="number" min="0" max="100" step="0.1" inputmode="decimal" value="${s.attendancePct}">`, '0–100', 'sfAtt')}
          ${fld('Opening dues (₹)', `<input class="input" id="sfDues" type="number" min="0" max="100000" step="1" inputmode="decimal" value="${Math.round((Number(s.dues) || 0) * 100) / 100}">`, '0–100000', 'sfDues')}
        </div>
        ${errBox('sfError')}`,
      footer: `<button type="button" class="btn primary grow" id="sfSave">${DS.icon(editing ? 'save' : 'person_add')}${editing ? 'Save changes' : 'Add student'}</button>`,
      onOpen(sheet) {
        const err = showErrIn(sheet, 'sfError');
        const save = sheet.querySelector('#sfSave');
        const nameEl = sheet.querySelector('#sfName');
        if (nameEl) nameEl.focus();
        save.addEventListener('click', async () => {
          err('');
          const name = nameEl.value.trim();
          const deptCode = sheet.querySelector('#sfDept').value;
          const year = sheet.querySelector('#sfYear').value;
          const attendancePct = Number(sheet.querySelector('#sfAtt').value);
          const dues = Number(sheet.querySelector('#sfDues').value || 0);
          if (name.length < 2) { err('Student name is required (2–60 characters).'); nameEl.focus(); return; }
          if (!Number.isFinite(attendancePct) || attendancePct < 0 || attendancePct > 100) { err('Attendance must be between 0 and 100.'); return; }
          if (!Number.isFinite(dues) || dues < 0 || dues > 100000) { err('Opening dues must be between ₹0 and ₹1,00,000.'); return; }
          const payload = { name, deptCode, year, attendancePct, dues };
          let roll = null;
          if (!editing) {
            const rollEl = sheet.querySelector('#sfRoll');
            roll = rollEl.value.trim().toUpperCase();
            if (!/^[A-Z0-9]{4,20}$/.test(roll)) { err('Roll number must be 4–20 letters/digits.'); rollEl.focus(); return; }
            payload.roll = roll;
          }
          DS.setBusy(save, true);
          try {
            const res = await DS.api(editing ? `/api/admin/students/${encodeURIComponent(s.id)}` : '/api/admin/students', { method: editing ? 'PUT' : 'POST', body: payload });
            students = res.students || students;
            renderStudents();
            DS.closeModal();
            DS.toast(editing ? `${name} updated` : `${name} added · ${roll}`, 'success', editing ? 'save' : 'person_add');
            A.refreshDashboard({ silent: true });
          } catch (e2) { err(e2.message); DS.setBusy(save, false); }
        });
      },
    });
  }
  crud.openStudentModal = openStudentModal;

  function openStudentDetail(row) {
    const live = row.kind === 'live';
    const owes = Number(row.dues) > 0.001;
    const below = row.belowThreshold;
    DS.modal({
      title: row.name,
      subtitle: `${row.roll} · ${row.deptName || row.deptCode}`,
      body: `
        <div class="picked-student">
          <span class="avatar">${DS.esc(DS.initials(row.name))}</span>
          <div class="grow" style="min-width:0">
            <div class="entry-title">${DS.esc(row.name)}</div>
            <div class="entry-sub">${DS.esc(row.roll)} · ${DS.esc(row.deptCode)} · ${DS.esc(row.year)}</div>
            <div class="entry-sub">${DS.esc(row.email || '')}</div>
          </div>
          <div class="picked-balance"><span>Cafe dues</span><b class="${owes ? '' : 'zero'}">${DS.fmtMoney(row.dues)}</b></div>
        </div>
        <div style="height:10px"></div>
        <div class="checks">
          <div class="check-row ${below ? 'bad' : ''}">${DS.icon(below ? 'warning' : 'check_circle', 'fill')}Attendance <span>${row.attendancePct}% vs ${meta.threshold}%</span></div>
          <div class="check-row ${owes ? 'bad' : ''}">${DS.icon(owes ? 'error' : 'check_circle', 'fill')}Cafe ledger <span>${owes ? 'Outstanding' : 'Settled'}</span></div>
          <div class="check-row">${DS.icon('school', 'fill')}Department <span>${DS.esc(row.deptCode)}</span></div>
          <div class="check-row">${DS.icon('event', 'fill')}Year <span>${DS.esc(row.year)}</span></div>
        </div>
        ${live
          ? `<div class="notice info" style="margin-top:10px">${DS.icon('sync')}<span><b>Live demo record.</b> Aarav's identity, attendance, vault and ledger are synced from the student modules, so registry fields are read-only here. Reminders still reach his notification tray.</span></div>`
          : ''}
        <div class="hr-text" style="margin-top:14px">Actions</div>
        <div class="inline-actions">
          <button type="button" class="btn sm soft" id="sdRemindDues" ${owes ? '' : 'disabled'}>${DS.icon('campaign')}Dues reminder</button>
          <button type="button" class="btn sm soft" id="sdRemindAtt">${DS.icon('campaign')}Attendance advisory</button>
          ${live ? '' : `<button type="button" class="btn sm outline" id="sdEdit">${DS.icon('edit')}Edit</button>
          <button type="button" class="btn sm danger" id="sdDelete">${DS.icon('delete')}Delete</button>`}
        </div>
        ${errBox('sdError')}`,
      footer: `<button type="button" class="btn soft grow" data-close>Close</button>`,
      onOpen(sheet) {
        const err = showErrIn(sheet, 'sdError');
        const remind = async (type, btn) => {
          err(''); DS.setBusy(btn, true);
          try {
            const res = await DS.api(`/api/admin/students/${encodeURIComponent(row.id)}/remind`, { method: 'POST', body: { type } });
            DS.toast(res.message || 'Reminder sent', 'success', 'campaign');
            A.refreshDashboard({ silent: true });
          } catch (e) { err(e.message); }
          finally { DS.setBusy(btn, false); }
        };
        sheet.querySelector('#sdRemindDues').addEventListener('click', (e) => remind('dues', e.currentTarget));
        sheet.querySelector('#sdRemindAtt').addEventListener('click', (e) => remind('attendance', e.currentTarget));
        const editBtn = sheet.querySelector('#sdEdit');
        if (editBtn) editBtn.addEventListener('click', () => { closeThen(() => openStudentModal(row)); });
        const delBtn = sheet.querySelector('#sdDelete');
        if (delBtn) delBtn.addEventListener('click', async () => {
          DS.closeModal();
          const ok = await DS.confirm({
            title: `Remove ${row.name}?`,
            message: `${row.roll} and the café ledger history attached to this record will be permanently removed from the registry.`,
            confirmLabel: 'Remove student', tone: 'danger', icon: 'person_remove',
          });
          if (!ok) return;
          try {
            const res = await DS.api(`/api/admin/students/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
            students = res.students || students;
            renderStudents();
            DS.toast(`${row.name} removed from the registry`, 'success', 'person_remove');
            A.refreshDashboard({ silent: true });
            if (A.loadLogs && A.state.logsLoaded) A.loadLogs();
          } catch (e) { DS.toast(e.message, 'danger'); }
        });
      },
    });
  }

  /* =========================================================================
     ACADEMICS
     ========================================================================= */
  function applyAttendance(att) {
    if (!att) return;
    subjects = att.subjects || [];
    attMeta = { threshold: att.threshold || 80, semester: att.semester || '', overall: att.overall || { pct: 0, attended: 0, held: 0 }, atRisk: att.atRisk || [] };
    renderAcademics();
  }

  async function loadAcademics() {
    try {
      const att = await DS.api('/api/attendance/me');
      applyAttendance(att);
    } catch (err) {
      $('subjList').innerHTML = DS.errorCard(err.message, 'retryAcad');
      const r = $('retryAcad');
      if (r) r.addEventListener('click', loadAcademics);
    }
  }
  crud.loadAcademics = loadAcademics;

  function subjectTone(s) {
    const pct = Number(s.pct);
    if (pct < attMeta.threshold) return 'coral';
    if (pct < attMeta.threshold + 10) return 'amber';
    return 'mint';
  }

  function renderAcademics() {
    const o = attMeta.overall || {};
    const T = attMeta.threshold;
    const ok = (o.pct || 0) >= T;
    $('acadHero').innerHTML = `
      <div class="card ink" style="padding:16px 17px 14px;border-radius:24px">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
          <div>
            <div class="label">Demo student attendance · ${DS.esc(attMeta.semester || 'current semester')}</div>
            <div class="ledger-amt" style="font-size:34px">${o.pct ?? 0}%<small style="margin-left:6px">overall</small></div>
            <div class="ledger-due">${DS.icon(ok ? 'verified' : 'warning', 'fill')}${ok ? `Above the ${T}% requirement` : `Below the ${T}% requirement — recovery needed`}</div>
          </div>
          <span class="tag glass" style="flex-shrink:0">${DS.icon('rule', 'sm')}Min ${T}%</span>
        </div>
        <div class="ledger-stats" style="margin-bottom:0">
          <div class="ledger-stat"><i style="background:#34D399"></i><div><span>Classes attended</span><b>${o.attended ?? 0} / ${o.held ?? 0}</b></div></div>
          <div class="ledger-stat"><i style="background:#FBBF24"></i><div><span>At-risk subjects</span><b>${attMeta.atRisk.length} of ${subjects.length}</b></div></div>
        </div>
      </div>`;
    $('acadSub').textContent = `${subjects.length} ${subjects.length === 1 ? 'subject' : 'subjects'} · edits re-grade the Bunk Manager instantly`;
    const host = $('subjList');
    if (!subjects.length) {
      host.innerHTML = DS.emptyState({ icon: 'menu_book', tone: 'teal', title: 'No subjects yet', text: 'Add a subject to start tracking attendance.' });
      return;
    }
    host.innerHTML = subjects.map((s) => {
      const tone = subjectTone(s);
      const low = Number(s.pct) < attMeta.threshold;
      const needText = low && s.need ? ` · attend next ${s.need} to reach ${attMeta.threshold}%` : '';
      return `
        <div class="tile admin-subject-row" data-id="${DS.esc(s.id)}">
          <span class="bubble ${tone}"><span class="icon">menu_book</span></span>
          <div class="sub-info">
            <b>${DS.esc(s.code)} · ${DS.esc(s.name)}</b>
            <span>${DS.esc(s.faculty || 'To be assigned')} · ${s.credits} credits · ${s.attended}/${s.held} classes${DS.esc(needText)}</span>
          </div>
          <div class="sub-side">
            <span class="tag ${tone}">${s.pct}%</span>
            <span class="mi-actions">
              <button type="button" class="mini-icon-btn" data-act="edit" aria-label="Edit ${DS.esc(s.code)}" title="Edit subject">${DS.icon('edit')}</button>
              <button type="button" class="mini-icon-btn danger" data-act="delete" aria-label="Delete ${DS.esc(s.code)}" title="Delete subject">${DS.icon('delete')}</button>
            </span>
          </div>
        </div>`;
    }).join('');
  }

  function openSubjectModal(subj) {
    const editing = !!subj;
    const s = subj || { code: '', name: '', faculty: '', credits: 3, attended: 0, held: 0 };
    DS.modal({
      title: editing ? 'Edit subject' : 'Add subject',
      subtitle: editing ? `${s.code} · ${s.name}` : 'Added to the demo student’s attendance record',
      body: `
        <div style="display:grid;grid-template-columns:110px 1fr;gap:9px">
          ${fld('Code', `<input class="input" id="sbCode" type="text" maxlength="10" value="${DS.esc(s.code)}" placeholder="CS502" autocomplete="off" autocapitalize="characters" style="text-transform:uppercase;font-family:var(--font-mono)">`, '', 'sbCode')}
          ${fld('Credits', `<input class="input" id="sbCredits" type="number" min="1" max="6" step="1" value="${s.credits || 3}" inputmode="numeric">`, '', 'sbCredits')}
        </div>
        ${fld('Subject name', `<input class="input" id="sbName" type="text" maxlength="80" value="${DS.esc(s.name)}" placeholder="e.g. Compiler Design" autocomplete="off">`, '', 'sbName')}
        ${fld('Faculty', `<input class="input" id="sbFaculty" type="text" maxlength="60" value="${DS.esc(s.faculty && s.faculty !== 'To be assigned' ? s.faculty : '')}" placeholder="e.g. Dr. K. Raman" autocomplete="off">`, '', 'sbFaculty')}
        ${editing ? `
          <div class="hr-text">Attendance counters</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px">
            ${fld('Classes attended', `<input class="input" id="sbAttended" type="number" min="0" max="300" step="1" value="${s.attended}" inputmode="numeric">`, '', 'sbAttended')}
            ${fld('Classes held', `<input class="input" id="sbHeld" type="number" min="0" max="300" step="1" value="${s.held}" inputmode="numeric">`, '0 ≤ attended ≤ held', 'sbHeld')}
          </div>` : ''}
        ${errBox('sbError')}`,
      footer: `<button type="button" class="btn primary grow" id="sbSave">${DS.icon(editing ? 'save' : 'add_circle')}${editing ? 'Save subject' : 'Add subject'}</button>`,
      onOpen(sheet) {
        const err = showErrIn(sheet, 'sbError');
        const save = sheet.querySelector('#sbSave');
        sheet.querySelector('#sbCode').focus();
        save.addEventListener('click', async () => {
          err('');
          const code = sheet.querySelector('#sbCode').value.trim().toUpperCase();
          const name = sheet.querySelector('#sbName').value.trim();
          const faculty = sheet.querySelector('#sbFaculty').value.trim();
          const credits = parseInt(sheet.querySelector('#sbCredits').value, 10);
          if (!/^[A-Z0-9]{2,10}$/.test(code)) { err('Subject code must be 2–10 letters/digits (e.g. CS502).'); return; }
          if (name.length < 3) { err('Subject name is required.'); return; }
          const payload = { code, name, faculty, credits: Number.isFinite(credits) ? credits : 3 };
          if (editing) {
            const attended = Number(sheet.querySelector('#sbAttended').value);
            const held = Number(sheet.querySelector('#sbHeld').value);
            if (!Number.isInteger(attended) || !Number.isInteger(held) || attended < 0 || held < 0 || attended > held || held > 300) {
              err('Counts must be whole numbers with 0 ≤ attended ≤ held ≤ 300.'); return;
            }
            payload.attended = attended; payload.held = held;
          }
          DS.setBusy(save, true);
          try {
            const res = await DS.api(editing ? `/api/admin/subjects/${encodeURIComponent(s.id)}` : '/api/admin/subjects', { method: editing ? 'PUT' : 'POST', body: payload });
            applyAttendance(res.attendance);
            DS.closeModal();
            DS.toast(editing ? `${code} updated` : `${code} · ${name} added`, 'success', editing ? 'save' : 'add_circle');
            A.refreshDashboard({ silent: true });
            if (A.state.logsLoaded) A.loadLogs();
          } catch (e2) { err(e2.message); DS.setBusy(save, false); }
        });
      },
    });
  }

  async function deleteSubject(subj) {
    const ok = await DS.confirm({
      title: `Delete ${subj.code}?`,
      message: `“${subj.name}” and its timetable slots will be removed from the attendance record. This cannot be undone.`,
      confirmLabel: 'Delete subject', tone: 'danger', icon: 'delete',
    });
    if (!ok) return;
    try {
      const res = await DS.api(`/api/admin/subjects/${encodeURIComponent(subj.id)}`, { method: 'DELETE' });
      applyAttendance(res.attendance);
      DS.toast(`${subj.code} deleted`, 'success', 'delete');
      A.refreshDashboard({ silent: true });
      if (A.state.logsLoaded) A.loadLogs();
    } catch (err) { DS.toast(err.message, 'danger'); }
  }

  /* =========================================================================
     CANTEEN
     ========================================================================= */
  async function loadCanteen() {
    try {
      const res = await DS.api('/api/canteen/items');
      items = res.items || [];
      renderCanteen();
    } catch (err) {
      $('itemList').innerHTML = DS.errorCard(err.message, 'retryCanteen');
      const r = $('retryCanteen');
      if (r) r.addEventListener('click', loadCanteen);
    }
  }
  crud.loadCanteen = loadCanteen;

  function renderCanteen() {
    const stats = (A.state && A.state.dashboard && A.state.dashboard.stats) || {};
    const avail = items.filter((i) => i.available).length;
    const cats = new Set(items.map((i) => i.category)).size;
    $('canteenHero').innerHTML = `
      <div class="card ink" style="padding:16px 17px 14px;border-radius:24px">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
          <div>
            <div class="label">Canteen operations</div>
            <div class="ledger-amt" style="font-size:34px">${DS.fmtMoney(stats.canteen_dues_total ?? 0)}<small style="margin-left:6px">outstanding</small></div>
            <div class="ledger-due">${DS.icon('storefront', 'fill')}${items.length} menu ${items.length === 1 ? 'item' : 'items'} · ${avail} available · ${cats} ${cats === 1 ? 'category' : 'categories'}</div>
          </div>
          <span class="tag glass" style="flex-shrink:0">${DS.icon('groups', 'sm')}${stats.dues_accounts ?? 0} accounts</span>
        </div>
        <div class="ledger-stats" style="margin-bottom:0">
          <div class="ledger-stat"><i style="background:#34D399"></i><div><span>Available now</span><b>${avail} items</b></div></div>
          <div class="ledger-stat"><i style="background:#FBBF24"></i><div><span>Paused / sold out</span><b>${items.length - avail} items</b></div></div>
        </div>
      </div>`;
    $('menuSub').textContent = `${items.length} items · toggle availability, edit prices or remove dishes`;
    const host = $('itemList');
    if (!items.length) {
      host.innerHTML = DS.emptyState({ icon: 'restaurant_menu', tone: 'rose', title: 'The menu is empty', text: 'Add a canteen item so the counter can start billing.' });
    } else {
      host.innerHTML = items.map((it) => `
        <div class="tile admin-menu-row" data-id="${DS.esc(it.id)}">
          <span class="bubble ${it.available ? 'rose' : 'amber'}" style="${it.available ? '' : 'opacity:.55'}"><span class="icon">${DS.esc(it.icon || 'restaurant')}</span></span>
          <div class="mi-name">
            <b>${DS.esc(it.name)} ${it.available ? '' : '<span class="tag coral" style="font-size:9px;padding:1px 6px;margin-left:3px">Unavailable</span>'}</b>
            <span>${DS.esc(it.category)} · ${DS.fmtMoney(it.price)}</span>
          </div>
          <div class="mi-actions">
            <button type="button" class="mini-icon-btn" data-act="toggle" aria-label="${it.available ? `Mark ${DS.esc(it.name)} unavailable` : `Mark ${DS.esc(it.name)} available`}" title="${it.available ? 'Pause sales' : 'Resume sales'}">${DS.icon(it.available ? 'toggle_on' : 'toggle_off')}</button>
            <button type="button" class="mini-icon-btn" data-act="edit" aria-label="Edit ${DS.esc(it.name)}" title="Edit item">${DS.icon('edit')}</button>
            <button type="button" class="mini-icon-btn danger" data-act="delete" aria-label="Delete ${DS.esc(it.name)}" title="Delete item">${DS.icon('delete')}</button>
          </div>
        </div>`).join('');
    }
    // quick sale select (optional)
    const sel = $('qsItem');
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = items.map((it) => `<option value="${DS.esc(it.id)}" ${it.available ? '' : 'disabled'}>${DS.esc(it.name)} · ${DS.fmtMoney(it.price)}${it.available ? '' : ' (unavailable)'}</option>`).join('');
      if (prev && items.some((it) => it.id === prev && it.available)) sel.value = prev;
    }
  }

  function openItemModal(item) {
    const editing = !!item;
    const it = item || { name: '', price: '', category: 'Snacks', available: true };
    DS.modal({
      title: editing ? 'Edit menu item' : 'Add menu item',
      subtitle: editing ? it.name : 'Shown on the canteen counter immediately',
      body: `
        ${fld('Item name', `<input class="input" id="ifName" type="text" maxlength="50" value="${DS.esc(it.name)}" placeholder="e.g. Paneer Wrap" autocomplete="off">`, '', 'ifName')}
        <div style="display:grid;grid-template-columns:1fr 130px;gap:9px">
          ${fld('Category', `<select class="select" id="ifCat">${ITEM_CATS.map((c) => `<option ${c === it.category ? 'selected' : ''}>${c}</option>`).join('')}</select>`, '', 'ifCat')}
          ${fld('Price (₹)', `<input class="input" id="ifPrice" type="number" min="1" max="5000" step="1" value="${it.price !== '' ? it.price : ''}" placeholder="60" inputmode="decimal">`, '1–5000', 'ifPrice')}
        </div>
        ${editing ? `
          <label class="check" style="display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600">
            <input type="checkbox" id="ifAvail" ${it.available ? 'checked' : ''}>
            <span>Available for sale at the counter</span>
          </label>` : ''}
        ${errBox('ifError')}`,
      footer: `<button type="button" class="btn primary grow" id="ifSave">${DS.icon(editing ? 'save' : 'add_circle')}${editing ? 'Save item' : 'Add item'}</button>`,
      onOpen(sheet) {
        const err = showErrIn(sheet, 'ifError');
        const save = sheet.querySelector('#ifSave');
        sheet.querySelector('#ifName').focus();
        save.addEventListener('click', async () => {
          err('');
          const name = sheet.querySelector('#ifName').value.trim();
          const price = Number(sheet.querySelector('#ifPrice').value);
          const category = sheet.querySelector('#ifCat').value;
          if (name.length < 2) { err('Item name is required.'); return; }
          if (!Number.isFinite(price) || price <= 0 || price > 5000) { err('Price must be between ₹1 and ₹5000.'); return; }
          const payload = { name, price, category };
          if (editing) payload.available = sheet.querySelector('#ifAvail').checked;
          DS.setBusy(save, true);
          try {
            const res = await DS.api(editing ? `/api/admin/canteen/items/${encodeURIComponent(it.id)}` : '/api/admin/canteen/items', { method: editing ? 'PUT' : 'POST', body: payload });
            items = res.items || items;
            renderCanteen();
            DS.closeModal();
            DS.toast(editing ? `${name} updated` : `${name} added to the menu`, 'success', editing ? 'save' : 'add_circle');
            A.refreshDashboard({ silent: true });
            if (A.state.logsLoaded) A.loadLogs();
          } catch (e2) { err(e2.message); DS.setBusy(save, false); }
        });
      },
    });
  }

  async function toggleItem(item, btn) {
    if (btn) btn.disabled = true;
    try {
      const res = await DS.api(`/api/admin/canteen/items/${encodeURIComponent(item.id)}`, { method: 'PUT', body: { available: !item.available } });
      items = res.items || items;
      renderCanteen();
      DS.toast(`${item.name} is now ${!item.available ? 'available' : 'unavailable'}`, 'success', !item.available ? 'toggle_on' : 'toggle_off');
      if (A.state.logsLoaded) A.loadLogs();
    } catch (err) { DS.toast(err.message, 'danger'); if (btn) btn.disabled = false; }
  }

  async function deleteItem(item) {
    const ok = await DS.confirm({
      title: `Remove ${item.name}?`,
      message: 'It disappears from the canteen counter immediately. Past purchases stay on student ledgers.',
      confirmLabel: 'Remove item', tone: 'danger', icon: 'delete',
    });
    if (!ok) return;
    try {
      const res = await DS.api(`/api/admin/canteen/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      items = res.items || items;
      renderCanteen();
      DS.toast(`${item.name} removed from the menu`, 'success', 'delete');
      A.refreshDashboard({ silent: true });
      if (A.state.logsLoaded) A.loadLogs();
    } catch (err) { DS.toast(err.message, 'danger'); }
  }

  async function quickSale(btn) {
    const itemId = $('qsItem').value;
    const qty = Math.min(20, Math.max(1, parseInt($('qsQty').value, 10) || 1));
    const hint = $('qsHint');
    if (!itemId) { DS.toast('Add a menu item first.', 'warn'); return; }
    if (!students.length) await loadStudents();
    const live = students.find((s) => s.kind === 'live');
    if (!live) { DS.toast('Live demo student not found in the registry.', 'danger'); return; }
    DS.setBusy(btn, true);
    try {
      const res = await DS.api('/api/purchase', { method: 'POST', body: { studentId: live.id, items: [{ itemId, qty }] } });
      hint.innerHTML = `${DS.icon('check_circle', 'sm')} Charged ${DS.esc(res.entry.title)} — ${DS.fmtMoney(res.entry.amount)}. Aarav's café balance is now <b>${DS.fmtMoney(res.balance)}</b>.`;
      DS.toast(`${DS.fmtMoney(res.entry.amount)} added to ${live.name}'s ledger`, 'success', 'task_alt');
      $('qsQty').value = '1';
      await A.refreshDashboard({ silent: true });
      renderCanteen();
      if (A.loadLogs && A.state.logsLoaded) A.loadLogs();
    } catch (err) {
      DS.toast(err.message, 'danger');
      hint.textContent = err.message;
    } finally { DS.setBusy(btn, false); }
  }

  /* =========================================================================
     RELOAD + INIT
     ========================================================================= */
  crud.reloadAll = async function reloadAll() {
    await Promise.all([loadStudents(), loadAcademics(), loadCanteen()]);
  };

  crud.init = function init() {
    /* students */
    $('stuSearch').addEventListener('input', DS.debounce(() => {
      stuQuery = $('stuSearch').value.trim();
      renderStudents();
    }, 160));
    $('stuFilters').addEventListener('click', (e) => {
      const c = e.target.closest('[data-filter]');
      if (!c) return;
      stuFilter = c.dataset.filter;
      $('stuFilters').querySelectorAll('.fchip').forEach((x) => x.classList.toggle('on', x === c));
      renderStudents();
    });
    $('addStudentBtn').addEventListener('click', () => openStudentModal(null));
    $('stuList').addEventListener('click', (e) => {
      const row = e.target.closest('.student-row');
      if (!row) return;
      const s = students.find((x) => x.id === row.dataset.id);
      if (s) openStudentDetail(s);
    });

    /* academics */
    $('addSubjectBtn').addEventListener('click', () => openSubjectModal(null));
    $('subjList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const tile = btn.closest('[data-id]');
      const subj = subjects.find((x) => x.id === tile?.dataset.id);
      if (!subj) return;
      if (btn.dataset.act === 'edit') openSubjectModal(subj);
      else if (btn.dataset.act === 'delete') deleteSubject(subj);
    });

    /* canteen */
    $('addItemBtn').addEventListener('click', () => openItemModal(null));
    $('itemList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const tile = btn.closest('[data-id]');
      const item = items.find((x) => x.id === tile?.dataset.id);
      if (!item) return;
      if (btn.dataset.act === 'edit') openItemModal(item);
      else if (btn.dataset.act === 'delete') deleteItem(item);
      else if (btn.dataset.act === 'toggle') toggleItem(item, btn);
    });
    if ($('qsBtn')) {
      $('qsBtn').addEventListener('click', (e) => quickSale(e.currentTarget));
    }
    if ($('qsQty') && $('qsBtn')) {
      $('qsQty').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('qsBtn').click(); } });
    }
  };
})();
