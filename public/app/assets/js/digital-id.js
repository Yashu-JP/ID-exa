/* Digital ID — dynamic signed QR with countdown, profile editing + photo */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let user = await DS.requireSession(['student']);
  DS.mountChrome(user, { active: 'digital-id' });

  let me = null;
  let cred = null;
  let tickTimer = null;
  let refreshing = false;
  let expiredShown = false;

  /* ------------------------------ rendering ------------------------------ */
  function avatarHTML(profile, cls = '') {
    if (profile.photo) return `<span class="avatar ${cls}"><img src="${DS.esc(profile.photo)}" alt="Profile photograph"></span>`;
    return `<span class="avatar ${cls}">${DS.esc(profile.initials || DS.initials(profile.name))}</span>`;
  }

  function renderIdCard() {
    const p = me.profile;
    const photo = p.photo
      ? `<div class="id-avatar"><img src="${DS.esc(p.photo)}" alt="Profile photograph"></div>`
      : `<div class="id-avatar">${DS.esc(p.initials || DS.initials(p.name))}</div>`;
    $('idCardHost').innerHTML = `
      <div class="id-card">
        <div class="id-top">
          <div class="id-inst">
            <span class="id-mark">${DS.icon('account_balance', 'fill')}</span>
            <span><b>${DS.esc((p.institution || 'Aurora Institute of Technology').toUpperCase())}</b><span>Student Identity Card · ${DS.esc(p.semester)}</span></span>
          </div>
          <span class="tag glass">${DS.icon('verified', 'fill sm')}Active</span>
        </div>
        <div class="id-main">
          ${photo}
          <div class="grow">
            <div class="id-name">${DS.esc(p.name)}</div>
            <span class="id-roll">${DS.esc(p.roll_number)}</span>
            <div class="id-dept">${DS.esc(p.degree)} · ${DS.esc(p.department_name)}</div>
          </div>
        </div>
        <div class="id-bottom">
          <div class="id-cells">
            <div class="id-cell"><span>Valid till</span><b>${DS.esc(p.valid_till || '—')}</b></div>
            <div class="id-cell"><span>Blood group</span><b>${DS.esc(p.blood_group || '—')}</b></div>
            <div class="id-cell"><span>Issued</span><b>${DS.esc(p.issued_on || '—')}</b></div>
          </div>
          <div class="id-holo" aria-hidden="true">${DS.icon('fingerprint', 'fill')}</div>
        </div>
      </div>`;
  }

  function renderProfile() {
    const p = me.profile;
    const apaar = p.apaar || {};
    $('profileCard').innerHTML = `
      <div class="section-head" style="margin-bottom:12px">
        <div><div class="section-title">Profile &amp; personal details</div><div class="section-sub">Synced with the institution registry</div></div>
        <button type="button" class="btn soft sm" id="editProfileBtn">${DS.icon('edit')}Edit</button>
      </div>
      <div class="profile-grid">
        <div class="profile-field" style="grid-column:span 2"><span>Institutional email</span><b>${DS.esc(p.email)}</b></div>
        <div class="profile-field"><span>Phone</span><b>${DS.esc(p.phone || '—')}</b></div>
        <div class="profile-field"><span>Blood group</span><b>${DS.esc(p.blood_group || '—')}</b></div>
        <div class="profile-field"><span>Date of birth</span><b>${DS.esc(p.dob || '—')}</b></div>
        <div class="profile-field"><span>Gender</span><b>${DS.esc(p.gender || '—')}</b></div>
        <div class="profile-field"><span>Mentor</span><b>${DS.esc(p.mentor || '—')}</b></div>
        <div class="profile-field"><span>APAAR / ABC ID</span><b>${apaar.linked ? DS.esc(apaar.masked) : '<span class="dim">Not linked yet</span>'}</b></div>
        <div class="profile-field"><span>Department</span><b>${DS.esc(p.department_name || p.department_code || '—')}</b></div>
        <div class="profile-field"><span>Institution</span><b>${DS.esc(p.institution || '—')}</b></div>
        <div class="profile-field" style="grid-column:span 2"><span>Address</span><b>${DS.esc(p.address || '—')}</b></div>
        <div class="profile-field"><span>Emergency contact</span><b>${DS.esc(p.guardian_name || '—')}</b></div>
        <div class="profile-field"><span>Emergency phone</span><b>${DS.esc(p.guardian_phone || '—')}</b></div>
        ${p.bio ? `<div class="profile-field" style="grid-column:span 2"><span>Bio / note</span><b>${DS.esc(p.bio)}</b></div>` : ''}
      </div>`;
    $('editProfileBtn').addEventListener('click', openEditProfile);
  }

  function renderTokenFacts() {
    if (!cred) return;
    const ttl = cred.ttl || 120;
    $('tokenFacts').innerHTML = `
      <div class="fact"><b>${DS.esc(cred.alg)}</b><span>Algorithm</span></div>
      <div class="fact"><b>${ttl}s</b><span>Validity</span></div>
      <div class="fact"><b>None</b><span>PII inside</span></div>`;
    $('tokenStructure').innerHTML = `<span class="k">header</span>  { alg: <span class="s">"${DS.esc(cred.alg)}"</span>, typ: <span class="s">"DSID-CRED"</span>, kid: <span class="s">"${DS.esc(cred.kid)}"</span> }<br><span class="k">payload</span> { v: 1, iss, jti: <span class="s">"${DS.esc(cred.jti)}"</span>, iat, exp, nonce }<br><span class="k">sig</span>     Ed25519 over header.payload — <span class="n">${'64'} bytes</span>, verified server-side`;
  }

  /* --------------------------------- QR ---------------------------------- */
  function drawQr(url) {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    $('qrCanvas').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true, alt: 'Verification QR code', title: 'Scan to verify Digital Smart ID' });
  }

  function paintCountdown() {
    if (!cred) return;
    const leftMs = cred.expiresAt - Date.now();
    const left = Math.max(0, Math.ceil(leftMs / 1000));
    const mm = String(Math.floor(left / 60)).padStart(2, '0');
    const ss = String(left % 60).padStart(2, '0');
    const cd = $('qrCountdown');
    cd.innerHTML = `${DS.icon(left <= 20 ? 'timer_off' : 'timer', 'sm')}${mm}:${ss}`;
    cd.className = `tag mono ${left <= 20 ? 'coral' : 'teal'}`;
    const total = Math.max(1, cred.ttl || 120);
    $('qrProgress').style.width = `${Math.max(0, Math.min(100, (Math.max(0, leftMs) / (total * 1000)) * 100))}%`;
    $('qrProgressWrap').classList.toggle('qr-expired', left === 0);
    if (left === 0) {
      if (!expiredShown) { expiredShown = true; $('qrFrame').classList.add('is-expired'); }
      // Automatically rotate the token when the page is visible; fall back to the overlay if that fails.
      if (!refreshing && !document.hidden) { setTimeout(() => { if (!refreshing && cred && cred.expiresAt <= Date.now()) refreshQr(true); }, 900); }
    }
  }

  function startTicker() {
    if (tickTimer) clearInterval(tickTimer);
    paintCountdown();
    tickTimer = setInterval(paintCountdown, 500);
  }

  async function refreshQr(silent = false) {
    if (refreshing) return;
    refreshing = true;
    const btn = $('refreshQrBtn');
    if (!silent) DS.setBusy(btn, true);
    try {
      const data = await DS.api('/api/qr-token', { method: 'POST', body: {} });
      cred = data;
      expiredShown = false;
      $('qrFrame').classList.remove('is-expired');
      drawQr(data.qrData);
      $('qrTokenPreview').textContent = `${data.token.slice(0, 22)}…${data.token.slice(-14)}`;
      $('qrSig').innerHTML = `<span class="icon">verified_user</span><span>Signed with Ed25519</span><span class="mono">· kid ${DS.esc(data.kid)}</span>`;
      renderTokenFacts();
      startTicker();
      if (!silent) DS.toast('Fresh QR signed and ready', 'success', 'qr_code_2');
    } catch (err) {
      $('qrFrame').classList.add('is-expired');
      DS.toast(err.message || 'Could not refresh the QR token.', 'danger');
    } finally {
      refreshing = false;
      if (!silent) DS.setBusy(btn, false);
    }
  }

  function openEditProfile() {
    return DS.openEditProfile({
      profile: me.profile,
      onSaved: (data) => {
        me = { profile: data.profile, summary: data.summary };
        user = { ...user, name: data.profile.name, initials: data.profile.initials };
        DS.mountChrome(user, { active: 'digital-id' });
        renderIdCard();
        renderProfile();
      },
    });
  }

  /* -------------------------------- wiring ------------------------------- */
  $('refreshQrBtn').addEventListener('click', () => refreshQr(false));
  $('openVerifyBtn').addEventListener('click', () => {
    if (!cred) return;
    window.open(cred.qrData, '_blank', 'noopener');
  });
  $('copyTokenBtn').addEventListener('click', async () => {
    if (!cred) return;
    try { await navigator.clipboard.writeText(cred.qrData); DS.toast('Verification link copied', 'success', 'content_copy'); }
    catch (_) { DS.toast('Clipboard unavailable — long-press the token to copy.', 'warn'); }
  });
  $('qrFrame').addEventListener('click', () => { if ($('qrFrame').classList.contains('is-expired')) refreshQr(false); });
  $('qrFrame').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if ($('qrFrame').classList.contains('is-expired')) refreshQr(false); } });
  $('qrFrame').classList.add('is-expired');
  document.addEventListener('visibilitychange', () => { if (!document.hidden) paintCountdown(); });
  window.addEventListener('pagehide', () => { if (tickTimer) clearInterval(tickTimer); });

  // Load profile, then issue the first QR credential.
  try {
    me = await DS.api('/api/students/me');
    renderIdCard();
    renderProfile();
  } catch (err) {
    if (err.status === 401) return;
    $('idCardHost').innerHTML = DS.errorCard(err.message);
    DS.toast(err.message, 'danger');
  }
  if (me) await refreshQr(true);
})();
