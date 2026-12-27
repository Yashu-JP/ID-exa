/* Bunk Manager — attendance overview, simulator, subject edits and timetable marking */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['student']);
  DS.mountChrome(user, { active: 'attendance' });

  const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const STATUS_LABEL = { safe: 'Safe', watch: 'Watch', risk: 'At risk', critical: 'Critical', nodata: 'No data' };
  const STATUS_TAG = { safe: 'mint', watch: 'amber', risk: 'coral', critical: 'coral', nodata: '' };

  let att = null;
  let selectedDay = null;
  let busySlot = null;

  /* --------------------------- local math (mirror of server) --------------------------- */
  function pctOf(attended, held) { return held ? Math.round((attended / held) * 1000) / 10 : 0; }
  function needToAttend(attended, held, T) {
    const t = T / 100;
    const raw = held ? Math.floor((attended - t * held) / t) : 0;
    if (raw >= 0) return { safe: raw, need: 0 };
    return { safe: 0, need: Math.ceil((t * held - attended) / (1 - t)) };
  }
  function statusFor(pct, held, T) {
    if (!held) return 'nodata';
    if (pct < T) return pct < T - 8 ? 'critical' : 'risk';
    if (pct < T + 5) return 'watch';
    return 'safe';
  }
  function adviceFor(sub) {
    if (sub.status === 'nodata') return 'No classes held yet — counts begin once the first session is marked.';
    if (sub.status === 'risk' || sub.status === 'critical') {
      return `Attend the next ${sub.need} ${sub.need === 1 ? 'class' : 'classes'} to reach ${att.threshold}%.`;
    }
    if (sub.safe > 0) return `You can still skip ${sub.safe} ${sub.safe === 1 ? 'class' : 'classes'} and stay at or above ${att.threshold}%.`;
    return `You're at the edge — every class counts from here to stay above ${att.threshold}%.`;
  }

  /* --------------------------------- hero --------------------------------- */
  function renderHero() {
    const ov = att.overall;
    const T = att.threshold;
    let headline;
    let subline;
    if (ov.status === 'nodata') { headline = 'No classes recorded yet'; subline = 'Mark your first class from the timetable below.'; }
    else if (ov.status === 'risk' || ov.status === 'critical') {
      headline = `Attend ${ov.need} more ${ov.need === 1 ? 'class' : 'classes'} to recover`;
      subline = `You're ${(T - ov.pct).toFixed(1)} points below the ${T}% requirement. Recovery is possible with a straight run.`;
    } else if (ov.safe > 0) {
      headline = `${ov.safe} safe ${ov.safe === 1 ? 'bunk' : 'bunks'} available`;
      subline = `You can skip up to ${ov.safe} ${ov.safe === 1 ? 'class' : 'classes'} and still hold ${T}%. Use the simulator before you decide.`;
    } else { headline = 'Right at the threshold'; subline = `Stay above ${T}% by attending every class from here on.`; }

    $('attHero').innerHTML = `
      <div class="card ink att-hero">
        <div class="att-hero-grid">
          <div class="ring">
            ${DS.ringSvg(ov.pct, { size: 110, stroke: 9 })}
            <div class="ring-center">
              <div class="ring-value">${ov.pct}%</div>
              <div class="ring-cap">Overall</div>
            </div>
          </div>
          <div class="att-side">
            <div class="big-label">${DS.esc(att.degree)} · ${DS.esc(att.semester)}</div>
            <div class="big-text">${DS.esc(headline)}</div>
            <div class="big-sub">${DS.esc(subline)}</div>
          </div>
        </div>
        <div class="att-mini-grid">
          <div class="att-mini"><span>Attended</span><b>${ov.attended} <small>/ ${ov.held} held</small></b></div>
          <div class="att-mini"><span>Minimum required</span><b>${T}% <small>policy</small></b></div>
        </div>
      </div>`;
  }

  function renderAlert() {
    const host = $('attAlert');
    const risk = att.subjects.filter((s) => s.status === 'risk' || s.status === 'critical');
    if (!risk.length) { host.innerHTML = ''; return; }
    host.innerHTML = `<div class="notice warn" style="margin-top:2px">
      <span class="icon">warning</span>
      <span><b>${risk.length} ${risk.length === 1 ? 'subject needs' : 'subjects need'} attention.</b>
      ${risk.map((s) => `${DS.esc(s.code)} at ${s.pct}% (needs ${s.need} more)`).join(' · ')}</span>
    </div>`;
  }

  /* --------------------------------- chart -------------------------------- */
  function renderChart() {
    const T = att.threshold;
    const subs = att.subjects;
    $('chartSub').textContent = `Dashed line marks your ${T}% minimum threshold`;
    $('chartTag').textContent = `${subs.length} subjects`;
    $('chartHost').innerHTML = `
      <div class="chart-plot">
        <div class="chart-threshold" style="bottom:${T}%"></div>
        ${subs.map((s) => `
          <div class="chart-col">
            <div class="chart-bar ${s.status === 'nodata' ? 'watch' : s.status}" style="height:${Math.max(6, Math.min(100, s.pct))}%">
              <span class="cv">${s.held ? `${s.pct}%` : '—'}</span>
            </div>
          </div>`).join('')}
      </div>
      <div class="chart-codes">${subs.map((s) => `<span>${DS.esc(s.code.replace(/^CS/, ''))}</span>`).join('')}</div>`;
  }

  /* ------------------------------- simulator ------------------------------ */
  function fillScope() {
    const prev = $('simScope').value;
    $('simScope').innerHTML = `<option value="overall">Overall attendance</option>` +
      att.subjects.map((s) => `<option value="${DS.esc(s.id)}">${DS.esc(s.code)} · ${DS.esc(s.name)}</option>`).join('');
    if ([...$('simScope').options].some((o) => o.value === prev)) $('simScope').value = prev;
  }

  function updateRangeFill() {
    const r = $('simRange');
    const max = Number(r.max) || 1;
    r.style.setProperty('--fill', `${(Number(r.value) / max) * 100}%`);
  }

  function computeSim() {
    const T = att.threshold;
    const scope = $('simScope').value;
    const skip = Math.max(0, Math.min(40, parseInt($('simSkip').value, 10) || 0));
    const base = scope === 'overall'
      ? { attended: att.overall.attended, held: att.overall.held }
      : (() => { const s = att.subjects.find((x) => x.id === scope); return { attended: s.attended, held: s.held }; })();
    const heldAfter = base.held + skip;
    const pctAfter = pctOf(base.attended, heldAfter);
    const pctNow = pctOf(base.attended, base.held);
    const status = statusFor(pctAfter, heldAfter, T);
    const { need } = needToAttend(base.attended, heldAfter, T);
    const label = scope === 'overall' ? 'Overall attendance' : (() => { const s = att.subjects.find((x) => x.id === scope); return `${s.code} ${s.name}`; })();
    const diff = (pctAfter - T).toFixed(1);
    let tone = 'good'; let big; let desc;
    if (!skip) {
      tone = status === 'risk' || status === 'critical' ? 'bad' : status === 'watch' ? 'warn' : 'good';
      big = `${pctNow}% today`;
      desc = status === 'risk' || status === 'critical'
        ? `${label} is ${Math.abs(diff)} points below ${T}%. Attend the next ${need} ${need === 1 ? 'class' : 'classes'} to cross the threshold.`
        : `${label} is ${diff} points above the ${T}% threshold. Drag the slider to see what skipping would do.`;
    } else if (pctAfter >= T) {
      tone = pctAfter < T + 5 ? 'warn' : 'good';
      big = `Skip ${skip} → ${pctAfter}%`;
      desc = `You'd stay ${diff} points above the ${T}% threshold after skipping ${skip} ${skip === 1 ? 'class' : 'classes'}. ${tone === 'warn' ? 'That leaves little margin.' : 'Still within the safe zone.'}`;
    } else {
      tone = 'bad';
      big = `Skip ${skip} → ${pctAfter}%`;
      desc = `That drops ${label.toLowerCase()} ${Math.abs(diff)} points below ${T}%. You'd then need to attend ${need} classes in a row with no absences to recover.`;
    }
    const box = $('simResult');
    box.className = `planner-result ${tone}`;
    box.innerHTML = `
      <div class="planner-big">${DS.esc(big)}</div>
      <div class="planner-desc">${DS.esc(desc)}</div>
      <div class="bar thin ${pctAfter >= T ? 'mint' : 'coral'}" style="margin-top:2px"><span style="width:${Math.min(100, pctAfter)}%"></span></div>`;
  }

  /* ------------------------------- subjects ------------------------------- */
  function renderSubjects() {
    $('subjSub').textContent = att.syncedFrom && att.syncedFrom.length
      ? `Synced from ${att.syncedFrom[0]} · tap to adjust counts`
      : 'Tap a subject to adjust its counts';
    $('subjCount').textContent = `${att.subjects.length} enrolled`;
    $('subjectList').innerHTML = att.subjects.map((s) => `
      <article class="subject-card ${s.status}" data-sub="${DS.esc(s.id)}" role="button" tabindex="0" aria-label="${DS.esc(s.code)} ${DS.esc(s.name)} details">
        <div class="subject-top">
          <div>
            <div class="subject-code">${DS.esc(s.code)} · ${s.credits} credits</div>
            <div class="subject-name">${DS.esc(s.name)}</div>
            <div class="subject-fac">${DS.esc(s.faculty || 'Faculty TBA')}</div>
          </div>
          <span class="tag ${STATUS_TAG[s.status] || ''}">${DS.esc(STATUS_LABEL[s.status] || s.status)}</span>
        </div>
        <div class="subject-mid">
          <div class="subject-pct">${s.held ? `${s.pct}%` : '—'}</div>
          <div class="bar ${s.status === 'safe' ? 'mint' : s.status === 'watch' ? 'amber' : 'coral'}" style="margin-right:8px">
            <span style="width:${Math.min(100, s.pct)}%"></span>
          </div>
          <div class="subject-att">${s.attended}/${s.held}</div>
        </div>
        <div class="subject-foot">
          <span class="advice"><span class="icon">${s.status === 'safe' ? 'verified' : s.status === 'watch' ? 'visibility' : 'priority_high'}</span>${DS.esc(adviceFor(s))}</span>
          ${DS.icon('chevron_right', 'dim')}
        </div>
      </article>`).join('');
    $('subjectList').querySelectorAll('[data-sub]').forEach((el) => {
      const open = () => openSubject(att.subjects.find((s) => s.id === el.dataset.sub));
      el.addEventListener('click', open);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
  }

  function openSubject(sub) {
    if (!sub) return;
    let current = sub;
    const m = DS.modal({
      title: `${sub.code} · ${sub.name}`,
      subtitle: `${sub.faculty || 'Faculty TBA'} · ${sub.credits} credits`,
      body: `
        <div class="row" style="gap:8px;flex-wrap:wrap" id="subjQuick">
          <button type="button" class="btn mint sm" data-quick="present"><span class="icon">check</span>Mark present (+1)</button>
          <button type="button" class="btn danger sm" data-quick="absent"><span class="icon">close</span>Mark absent (+1)</button>
        </div>
        <div class="hr-text">or fine-tune the counts</div>
        <div class="form-grid">
          <div class="field"><label for="esAttended">Attended</label><input class="input" id="esAttended" type="number" min="0" max="300" step="1" inputmode="numeric" value="${sub.attended}"></div>
          <div class="field"><label for="esHeld">Classes held</label><input class="input" id="esHeld" type="number" min="0" max="300" step="1" inputmode="numeric" value="${sub.held}"></div>
        </div>
        <div class="planner-result" id="esPreview"></div>
        <div class="modal-error" id="esError" hidden></div>`,
      footer: `<button type="button" class="btn ghost grow" data-close>Cancel</button><button type="button" class="btn primary grow" id="esSave">${DS.icon('save')}Save counts</button>`,
    });
    const attInput = m.querySelector('#esAttended');
    const heldInput = m.querySelector('#esHeld');
    const errBox = m.querySelector('#esError');
    const preview = () => {
      const a = Number(attInput.value); const h = Number(heldInput.value);
      const T = att.threshold;
      const invalid = !Number.isInteger(a) || !Number.isInteger(h) || a < 0 || h < 0 || a > h || h > 300;
      const box = m.querySelector('#esPreview');
      if (invalid) {
        box.className = 'planner-result bad';
        box.innerHTML = `<div class="planner-big">Check the numbers</div><div class="planner-desc">Counts must be whole numbers with attended ≤ held and held ≤ 300.</div>`;
        return;
      }
      const pct = pctOf(a, h); const status = statusFor(pct, h, T); const rec = needToAttend(a, h, T);
      box.className = `planner-result ${status === 'safe' ? 'good' : status === 'watch' ? 'warn' : status === 'nodata' ? '' : 'bad'}`;
      box.innerHTML = `<div class="planner-big">${h ? `${pct}%` : 'No classes yet'}</div>
        <div class="planner-desc">${h ? (rec.need ? `Attend the next ${rec.need} ${rec.need === 1 ? 'class' : 'classes'} to reach ${T}%.` : rec.safe > 0 ? `${rec.safe} safe ${rec.safe === 1 ? 'bunk' : 'bunks'} available above ${T}%.` : `At the edge of the ${T}% threshold.`) : 'Enter held classes once sessions begin.'}</div>`;
    };
    attInput.addEventListener('input', preview);
    heldInput.addEventListener('input', preview);
    preview();

    m.querySelectorAll('[data-quick]').forEach((btn) => btn.addEventListener('click', async () => {
      DS.setBusy(btn, true);
      errBox.hidden = true;
      try {
        const data = await DS.api(`/api/attendance/subjects/${encodeURIComponent(current.id)}/mark`, { method: 'POST', body: { action: btn.dataset.quick } });
        current = data.subject;
        att = data.attendance;
        attInput.value = current.attended; heldInput.value = current.held;
        preview(); renderAll(false);
        DS.toast(`${current.code} marked ${btn.dataset.quick}`, 'success', btn.dataset.quick === 'present' ? 'check_circle' : 'cancel');
        m.querySelector('.sheet-sub').textContent = `${current.faculty || 'Faculty TBA'} · ${current.credits} credits · ${current.pct}% now`;
      } catch (err) { errBox.hidden = false; errBox.innerHTML = `${DS.icon('error')}<span>${DS.esc(err.message)}</span>`; }
      finally { DS.setBusy(btn, false); }
    }));

    m.querySelector('#esSave').addEventListener('click', async () => {
      const a = Number(attInput.value); const h = Number(heldInput.value);
      if (!Number.isInteger(a) || !Number.isInteger(h) || a < 0 || h < 0 || a > h || h > 300) {
        errBox.hidden = false; errBox.innerHTML = `${DS.icon('error')}<span>Counts must be whole numbers with 0 ≤ attended ≤ held ≤ 300.</span>`; return;
      }
      const btn = m.querySelector('#esSave');
      DS.setBusy(btn, true); errBox.hidden = true;
      try {
        const data = await DS.api(`/api/attendance/subjects/${encodeURIComponent(current.id)}`, { method: 'PATCH', body: { attended: a, held: h } });
        att = data.attendance;
        renderAll(true);
        DS.closeModal();
        const updated = data.subject;
        DS.toast(`${updated.code} updated — ${updated.pct}% (${STATUS_LABEL[updated.status] || ''})`, 'success', 'task_alt');
      } catch (err) {
        DS.setBusy(btn, false);
        errBox.hidden = false; errBox.innerHTML = `${DS.icon('error')}<span>${DS.esc(err.message)}</span>`;
      }
    });
  }

  /* ------------------------------- timetable ------------------------------ */
  function renderTimetable() {
    const { days, slots } = att.timetable;
    const todayKey = DAY_KEYS[new Date().getDay()];
    if (!selectedDay || !days.some((d) => d.id === selectedDay)) {
      selectedDay = days.some((d) => d.id === todayKey) ? todayKey : days[0]?.id;
    }
    $('dayChips').innerHTML = days.map((d) => {
      const count = slots.filter((s) => s.day === d.id).length;
      return `<button type="button" class="day-chip ${d.id === selectedDay ? 'on' : ''}" data-day="${DS.esc(d.id)}" role="tab" aria-selected="${d.id === selectedDay}">${DS.esc(d.short)}<small>${count} ${count === 1 ? 'class' : 'classes'}</small></button>`;
    }).join('');
    $('dayChips').querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { selectedDay = b.dataset.day; renderTimetable(); }));

    const subjById = Object.fromEntries(att.subjects.map((s) => [s.id, s]));
    const list = slots.filter((s) => s.day === selectedDay).sort((a, b) => a.start.localeCompare(b.start));
    const host = $('slotList');
    if (!list.length) {
      host.innerHTML = DS.emptyState({ icon: 'event_busy', tone: 'teal', title: 'No classes this day', text: 'Enjoy the breather — pick another day to see its schedule.' });
      return;
    }
    host.innerHTML = list.map((slot) => {
      const sub = subjById[slot.subjectId];
      const st = slot.status || '';
      return `<article class="slot-card ${st}" data-slot="${DS.esc(slot.id)}">
        <div class="slot-top">
          <div class="slot-time">${DS.esc(slot.start)}<small>${DS.esc(slot.end)}</small></div>
          <div class="slot-info">
            <b>${DS.esc(sub ? sub.name : 'Unknown subject')}</b>
            <span>${DS.esc(sub ? sub.code : '—')} · ${DS.esc(slot.room || 'Room TBA')}${sub ? ` · currently ${sub.pct}%` : ''}</span>
          </div>
          <span class="tag ${st === 'present' ? 'mint' : st === 'absent' ? 'coral' : st === 'cancelled' ? 'amber' : ''}">${st ? st[0].toUpperCase() + st.slice(1) : 'Scheduled'}</span>
        </div>
        <div class="slot-actions">
          <button type="button" class="mark-btn present ${st === 'present' ? 'on' : ''}" data-mark="present" aria-pressed="${st === 'present'}"><span class="icon">check_circle</span>Present</button>
          <button type="button" class="mark-btn absent ${st === 'absent' ? 'on' : ''}" data-mark="absent" aria-pressed="${st === 'absent'}"><span class="icon">cancel</span>Absent</button>
          <button type="button" class="mark-btn cancelled ${st === 'cancelled' ? 'on' : ''}" data-mark="cancelled" aria-pressed="${st === 'cancelled'}"><span class="icon">event_busy</span>Cancelled</button>
        </div>
      </article>`;
    }).join('');
    host.querySelectorAll('.slot-card').forEach((card) => {
      card.querySelectorAll('[data-mark]').forEach((btn) => btn.addEventListener('click', () => markSlot(card, btn.dataset.mark)));
    });
  }

  async function markSlot(card, mark) {
    if (busySlot) return;
    const slotId = card.dataset.slot;
    const slot = att.timetable.slots.find((s) => s.id === slotId);
    if (!slot) return;
    const nextStatus = slot.status === mark ? null : mark;
    busySlot = slotId;
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const data = await DS.api(`/api/attendance/timetable/${encodeURIComponent(slotId)}`, { method: 'PATCH', body: { status: nextStatus } });
      att = data.attendance;
      renderAll(false);
      if (nextStatus === null) DS.toast('Slot cleared — previous mark reversed', 'info', 'undo');
      else {
        const sub = att.subjects.find((s) => s.id === slot.subjectId);
        const tone = nextStatus === 'present' ? 'success' : nextStatus === 'absent' ? 'warn' : 'info';
        const extra = sub && (sub.status === 'risk' || sub.status === 'critical') ? ` · ${sub.code} now ${sub.pct}% (needs ${sub.need} more)` : sub ? ` · ${sub.code} now ${sub.pct}%` : '';
        DS.toast(`${slot.start} marked ${nextStatus}${extra}`, tone, nextStatus === 'present' ? 'check_circle' : nextStatus === 'absent' ? 'cancel' : 'event_busy');
      }
    } catch (err) {
      DS.toast(err.message || 'Could not update the slot.', 'danger');
      card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    } finally { busySlot = null; }
  }

  /* --------------------------------- sync --------------------------------- */
  function renderSync() {
    const from = att.syncedFrom && att.syncedFrom.length ? att.syncedFrom[0] : null;
    $('syncText').textContent = from
      ? `Last synced from ${from} · ${DS.timeAgo(att.syncedAt)}. Run again after uploading a newer marksheet.`
      : 'Extract enrolled subjects from your latest marksheet in the vault.';
  }

  $('syncBtn').addEventListener('click', async () => {
    const btn = $('syncBtn');
    DS.setBusy(btn, true);
    try {
      const data = await DS.api('/api/attendance/sync-from-documents', { method: 'POST', body: {} });
      att = data.attendance;
      renderAll(true);
      DS.toast(data.message || 'Subjects synced from your documents', 'success', 'sync');
    } catch (err) {
      DS.toast(err.message, 'danger', err.code === 'NO_DEGREE_DOCUMENT' ? 'upload_file' : 'error');
      if (err.code === 'NO_DEGREE_DOCUMENT') {
        const go = await DS.confirm({ title: 'Marksheet needed', message: 'No marksheet or transfer certificate was found in your vault. Open Document Vault to upload one?', confirmLabel: 'Open vault', tone: 'warn', icon: 'upload_file' });
        if (go) location.href = 'documents.html';
      }
    } finally { DS.setBusy(btn, false); }
  });

  /* --------------------------------- wiring -------------------------------- */
  $('simScope').addEventListener('change', computeSim);
  $('simRange').addEventListener('input', () => { $('simSkip').value = $('simRange').value; updateRangeFill(); computeSim(); });
  $('simSkip').addEventListener('input', () => {
    const v = Math.max(0, Math.min(20, parseInt($('simSkip').value, 10) || 0));
    $('simRange').value = v; updateRangeFill(); computeSim();
  });

  function renderAll(includeScope) {
    renderHero(); renderAlert(); renderChart();
    if (includeScope) { fillScope(); }
    updateRangeFill(); computeSim();
    renderSubjects(); renderTimetable(); renderSync();
    $('attSub').textContent = `${att.degree} · ${att.semester} · ${att.subjects.length} subjects · policy ${att.threshold}% minimum`;
  }

  try {
    att = await DS.api('/api/attendance/me');
    fillScope(); updateRangeFill();
    renderAll(false);
  } catch (err) {
    if (err.status === 401) return;
    $('attHero').innerHTML = DS.errorCard(err.message);
    $('subjectList').innerHTML = '';
    DS.toast(err.message, 'danger');
  }

  // Jump straight to the timetable when arriving via #timetable / dashboard link.
  if (location.hash === '#timetable') setTimeout(() => $('timetable').scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
})();
