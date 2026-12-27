/* Student dashboard — unified summary of all modules */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['student']);
  DS.mountChrome(user, { active: 'dashboard' });

  const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const ACTIVITY_STYLE = {
    attendance: { icon: 'calculate', tone: 'teal' }, ledger: { icon: 'restaurant', tone: 'rose' }, vault: { icon: 'folder_managed', tone: 'amber' },
    id: { icon: 'verified_user', tone: 'indigo' }, profile: { icon: 'manage_accounts', tone: 'indigo' },
  };

  function paintDate() {
    const now = new Date();
    $('dashDate').innerHTML = `${DS.icon('wb_sunny')}${DS.esc(DS.ordinalDay(now))}`;
    const h = now.getHours();
    const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    $('greeting').textContent = `${part}, ${user.name.split(' ')[0]}`;
  }

  function statusTag(status) {
    if (status === 'present') return '<span class="tag mint">Present</span>';
    if (status === 'absent') return '<span class="tag coral">Absent</span>';
    if (status === 'cancelled') return '<span class="tag amber">Cancelled</span>';
    return '<span class="tag">Scheduled</span>';
  }

  let currentUser = user;
  let lastProfile = null;

  function renderHero(profile, summary) {
    lastProfile = profile;
    const initials = profile.initials || DS.initials(profile.name);
    const avatar = profile.photo
      ? `<span class="avatar"><img src="${DS.esc(profile.photo)}" alt=""></span>`
      : `<span class="avatar">${DS.esc(initials)}</span>`;
    $('dashHero').innerHTML = `
      <div class="hero-top">
        <span class="label">Student identity</span>
        <span class="tag glass">${DS.icon('verified', 'fill sm')} Active · ${DS.esc(profile.valid_till || '')}</span>
      </div>
      <div class="hero-id-row">
        ${avatar}
        <div class="grow">
          <div class="hero-name">${DS.esc(profile.name)}</div>
          <div class="hero-roll-line">
            <span class="hero-mono">${DS.esc(profile.roll_number)}</span>
            <span class="hero-dept">${DS.esc(profile.department_code)} · ${DS.esc(profile.year)}</span>
          </div>
        </div>
        <button type="button" class="btn glass sm icon-only" id="dashEditProfileBtn" aria-label="Edit profile" title="Edit profile">${DS.icon('edit')}</button>
        <a href="digital-id.html" class="btn glass sm icon-only" aria-label="Open Digital ID" title="Open Digital ID">${DS.icon('qr_code_2')}</a>
      </div>
      <div class="hero-meta-row">
        <div class="hero-meta"><span>Programme</span><b>${DS.esc(profile.degree)} · ${DS.esc((profile.semester || '').replace('Semester ', 'Sem '))}</b></div>
        <div class="hero-meta"><span>Attendance</span><b>${summary.attendancePct}% · ${summary.safeBunks > 0 ? `${summary.safeBunks} safe bunks` : 'recovery mode'}</b></div>
        <div class="hero-meta"><span>Cafe dues</span><b>${summary.dues > 0 ? DS.fmtMoney(summary.dues) : 'All settled'}</b></div>
      </div>`;
    const editBtn = $('dashEditProfileBtn');
    if (editBtn) {
      editBtn.addEventListener('click', () => {
        DS.openEditProfile({
          profile: lastProfile,
          onSaved: (data) => {
            currentUser = { ...currentUser, name: data.profile.name, initials: data.profile.initials };
            DS.mountChrome(currentUser, { active: 'dashboard' });
            renderHero(data.profile, data.summary);
            paintDate();
            $('greeting').textContent = `${new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 17 ? 'Good afternoon' : 'Good evening'}, ${currentUser.name.split(' ')[0]}`;
            $('dashSub').textContent = `${data.profile.institution} · ${data.profile.degree} ${data.profile.semester}`;
          },
        });
      });
    }
  }

  function renderModules(profile, summary) {
    const attTone = summary.attendancePct >= (summary.threshold + 5) ? 'mint' : summary.attendancePct >= summary.threshold ? 'amber' : 'coral';
    const readinessPct = summary.readiness.total ? Math.round((summary.readiness.have / summary.readiness.total) * 100) : 0;
    const risk = summary.atRiskSubject;
    $('moduleGrid').innerHTML = `
      <a class="module-card indigo" href="digital-id.html">
        <div class="module-top"><span class="bubble">${DS.icon('id_card', 'fill')}</span><span class="module-val">Active</span></div>
        <div><div class="module-name">Digital ID</div><div class="module-sub">Ed25519 QR · rotates every ${profile ? '2 min' : '2 min'}</div></div>
        <div class="module-foot"><span>Show QR</span>${DS.icon('arrow_forward')}</div>
      </a>
      <a class="module-card teal" href="attendance.html">
        <div class="module-top"><span class="bubble">${DS.icon('calculate', 'fill')}</span><span class="module-val">${summary.attendancePct}%</span></div>
        <div>
          <div class="module-name">Bunk Manager</div>
          <div class="module-sub">${summary.attended} of ${summary.held} classes · min ${summary.threshold}%</div>
          <div class="bar ${attTone} thin" style="margin-top:6px"><span style="width:${Math.min(100, summary.attendancePct)}%"></span></div>
        </div>
        <div class="module-foot"><span>${risk ? `${risk.code} needs ${risk.need} more` : `${summary.safeBunks} safe bunks left`}</span>${DS.icon('arrow_forward')}</div>
      </a>
      <a class="module-card amber" href="documents.html">
        <div class="module-top"><span class="bubble">${DS.icon('folder_managed', 'fill')}</span><span class="module-val">${summary.readiness.have} / ${summary.readiness.total}</span></div>
        <div>
          <div class="module-name">Document Vault</div>
          <div class="module-sub">${summary.docsCount} files stored privately</div>
          <div class="bar thin" style="margin-top:6px"><span style="width:${readinessPct}%"></span></div>
        </div>
        <div class="module-foot"><span>${summary.readiness.have === summary.readiness.total ? 'Essentials complete' : `${summary.readiness.total - summary.readiness.have} essential pending`}</span>${DS.icon('arrow_forward')}</div>
      </a>
      <a class="module-card rose" href="ledger.html">
        <div class="module-top"><span class="bubble">${DS.icon('restaurant', 'fill')}</span><span class="module-val">${DS.fmtMoney(summary.dues)}</span></div>
        <div><div class="module-name">Cafe Ledger</div><div class="module-sub">${summary.dues > 0 ? 'Running tab · pay in full or part' : 'This cycle is fully settled'}</div></div>
        <div class="module-foot"><span>${summary.dues > 0 ? 'Clear dues' : 'View statement'}</span>${DS.icon('arrow_forward')}</div>
      </a>`;
  }

  function renderAlert(summary) {
    const host = $('dashAlert');
    const risk = summary.atRiskSubject;
    const T = summary.threshold;
    if (risk) {
      host.innerHTML = `<a class="tile tap danger dash-alert" href="attendance.html">
        <span class="bubble coral">${DS.icon('warning', 'fill')}</span>
        <span class="grow">
          <span class="small strong" style="display:block;color:var(--coral-ink)">${DS.esc(risk.code)} ${DS.esc(risk.name)} is at ${risk.pct}%</span>
          <span class="tiny muted" style="display:block;margin-top:1px">Attend the next ${risk.need} ${risk.need === 1 ? 'class' : 'classes'} to reach the ${T}% threshold — or plan it in Bunk Manager.</span>
        </span>
        ${DS.icon('chevron_right', 'dim')}
      </a>`;
    } else {
      host.innerHTML = `<a class="tile tap mint dash-alert" href="attendance.html">
        <span class="bubble mint">${DS.icon('verified', 'fill')}</span>
        <span class="grow">
          <span class="small strong" style="display:block;color:var(--mint-ink)">You're above the ${T}% attendance threshold</span>
          <span class="tiny muted" style="display:block;margin-top:1px">${summary.safeBunks > 0 ? `You can still skip ${summary.safeBunks} ${summary.safeBunks === 1 ? 'class' : 'classes'} without falling below ${T}%.` : `You're within the safe zone — keep attending to stay there.`}</span>
        </span>
        ${DS.icon('chevron_right', 'dim')}
      </a>`;
    }
  }

  function renderSchedule(attendance) {
    const host = $('scheduleCard');
    const slots = attendance.timetable?.slots || [];
    const days = attendance.timetable?.days || [];
    const todayKey = DAY_KEYS[new Date().getDay()];
    const subjectById = Object.fromEntries(attendance.subjects.map((s) => [s.id, s]));
    let dayKey = todayKey;
    let label = 'Today';
    let list = slots.filter((s) => s.day === todayKey).sort((a, b) => a.start.localeCompare(b.start));
    if (!list.length && slots.length) {
      // Sunday / holiday: preview the next teaching day so the card is useful
      for (let i = 1; i <= 7; i++) {
        const k = DAY_KEYS[(new Date().getDay() + i) % 7];
        const found = slots.filter((s) => s.day === k).sort((a, b) => a.start.localeCompare(b.start));
        if (found.length) { dayKey = k; list = found; label = `Next up · ${days.find((d) => d.id === k)?.label || k}`; break; }
      }
    }
    if (!list.length) {
      host.innerHTML = `<div class="section-head"><div><div class="section-title">Timetable</div><div class="section-sub">No teaching slots configured yet.</div></div></div>`;
      return;
    }
    const shown = list.slice(0, 4);
    host.innerHTML = `
      <div class="section-head">
        <div>
          <div class="section-title">${DS.esc(label)}</div>
          <div class="section-sub">${list.length} ${list.length === 1 ? 'class' : 'classes'} · ${DS.esc(dayKey.toUpperCase())}</div>
        </div>
        <a class="section-link" href="attendance.html#timetable">Full timetable ${DS.icon('arrow_forward')}</a>
      </div>
      <div>
        ${shown.map((slot) => {
          const sub = subjectById[slot.subjectId];
          return `<div class="schedule-row">
            <div class="schedule-time">${DS.esc(slot.start)}<small>${DS.esc(slot.end)}</small></div>
            <div class="schedule-body"><b>${DS.esc(sub ? sub.name : 'Class')}</b><span>${DS.esc(sub ? sub.code : '')} · ${DS.esc(slot.room || 'Room TBA')}</span></div>
            ${statusTag(slot.status)}
          </div>`;
        }).join('')}
      </div>
      ${list.length > shown.length ? `<div class="tiny dim" style="padding-top:8px">+ ${list.length - shown.length} more on ${DS.esc(dayKey.toUpperCase())} — mark them in Bunk Manager</div>` : ''}`;
  }

  function renderActivity(items) {
    const host = $('activityCard');
    const list = items.slice(0, 4);
    host.innerHTML = `
      <div class="section-head" style="margin-bottom:4px">
        <div><div class="section-title">Recent activity</div><div class="section-sub">What changed across your modules</div></div>
        <span class="tag">${DS.icon('history')}Live</span>
      </div>
      ${list.length ? list.map((a) => {
        const st = ACTIVITY_STYLE[a.type] || { icon: 'bolt', tone: 'indigo' };
        return `<div class="activity-row">
          <span class="bubble ${st.tone}">${DS.icon(st.icon)}</span>
          <div class="grow"><div class="activity-text">${DS.esc(a.text)}</div><div class="activity-time">${DS.esc(DS.timeAgo(a.at))}</div></div>
        </div>`;
      }).join('') : DS.emptyState({ icon: 'history', title: 'No activity yet', text: 'Your attendance, payments and uploads will show up here.' })}`;
  }

  async function load(showSkeleton = false) {
    paintDate();
    try {
      const [me, attendance, activity] = await Promise.all([
        DS.api('/api/students/me'),
        DS.api('/api/attendance/me'),
        DS.api('/api/activity'),
      ]);
      renderHero(me.profile, me.summary);
      renderModules(me.profile, me.summary);
      renderAlert(me.summary);
      renderSchedule(attendance);
      renderActivity(activity.items || []);
      $('dashSub').textContent = `${me.profile.institution} · ${me.profile.degree} ${me.profile.semester}`;
    } catch (err) {
      if (err.status === 401) return;
      $('scheduleCard').innerHTML = DS.errorCard(err.message, 'dashRetry');
      $('activityCard').hidden = true;
      const retry = document.getElementById('dashRetry');
      if (retry) retry.addEventListener('click', () => load());
      DS.toast(err.message, 'danger');
    }
  }

  // refresh when returning to the tab so dues/attendance stay current after payments
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  await load();
})();
