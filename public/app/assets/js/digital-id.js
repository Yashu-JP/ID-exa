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
        <div class="profile-field"><span>Mentor</span><b>${DS.esc(p.mentor || '—')}</b></div>
        <div class="profile-field"><span>APAAR / ABC ID</span><b>${apaar.linked ? DS.esc(apaar.masked) : '<span class="dim">Not linked yet</span>'}</b></div>
        <div class="profile-field"><span>Department</span><b>${DS.esc(p.department_name)}</b></div>
        <div class="profile-field"><span>Institution</span><b>${DS.esc(p.institution)}</b></div>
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

  /* ----------------------------- edit profile ---------------------------- */
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('That file is not a readable image.'));
        img.onload = () => {
          const max = 480;
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function openEditProfile() {
    const p = me.profile;
    let photoChanged = false;
    let pendingPhoto = p.photo || null;
    const modal = DS.modal({
      title: 'Edit profile',
      subtitle: 'Name, contact details and photograph',
      body: `
        <form id="editProfileForm" class="stack" style="gap:12px" novalidate>
          <div class="avatar-editor">
            <span class="avatar lg" id="epAvatar">${p.photo ? `<img src="${DS.esc(p.photo)}" alt="">` : DS.esc(p.initials)}</span>
            <div class="grow stack" style="gap:6px">
              <div class="row" style="gap:6px">
                <button type="button" class="btn outline sm" id="epChoose">${DS.icon('photo_camera')}Choose photo</button>
                <button type="button" class="btn ghost sm" id="epRemove" ${p.photo ? '' : 'hidden'}>${DS.icon('delete')}Remove</button>
              </div>
              <div class="hint">JPG, PNG or WebP. Resized to 480px and stored locally as a data URL.</div>
              <input type="file" id="epFile" accept="image/png,image/jpeg,image/webp">
            </div>
          </div>
          <div class="field"><label for="epName">Full name</label><input class="input" id="epName" maxlength="60" value="${DS.esc(p.name)}" autocomplete="name"></div>
          <div class="form-grid">
            <div class="field span-2"><label for="epEmail">Institutional email</label><input class="input" id="epEmail" type="email" value="${DS.esc(p.email)}" autocomplete="email"></div>
            <div class="field span-2"><label for="epPhone">Phone</label><input class="input" id="epPhone" type="tel" value="${DS.esc(p.phone || '')}" autocomplete="tel" placeholder="+91 98765 43210"></div>
          </div>
          <div class="notice"><span class="icon">info</span><span>Roll number, department and programme are registry-controlled and cannot be edited here.</span></div>
          <div class="modal-error" id="epError" hidden></div>
        </form>`,
      footer: `<button type="button" class="btn ghost grow" data-close>Cancel</button><button type="submit" form="editProfileForm" class="btn primary grow" id="epSave">${DS.icon('save')}Save changes</button>`,
      onOpen: (m) => {
        const file = m.querySelector('#epFile');
        const errBox = m.querySelector('#epError');
        const showErr = (msg) => { errBox.hidden = false; errBox.innerHTML = `${DS.icon('error')}<span>${DS.esc(msg)}</span>`; };
        const refreshAvatar = () => {
          m.querySelector('#epAvatar').innerHTML = pendingPhoto ? `<img src="${DS.esc(pendingPhoto)}" alt="">` : DS.esc(DS.initials(m.querySelector('#epName').value || p.name));
          m.querySelector('#epRemove').hidden = !pendingPhoto;
        };
        m.querySelector('#epName').addEventListener('input', () => { if (!pendingPhoto) refreshAvatar(); });
        m.querySelector('#epChoose').addEventListener('click', () => file.click());
        m.querySelector('#epRemove').addEventListener('click', () => { pendingPhoto = null; photoChanged = true; file.value = ''; refreshAvatar(); });
        file.addEventListener('change', async () => {
          const f = file.files && file.files[0];
          if (!f) return;
          if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { showErr('Choose a PNG, JPG or WebP image.'); file.value = ''; return; }
          if (f.size > 6 * 1024 * 1024) { showErr('That photo is larger than 6 MB. Pick a smaller image.'); file.value = ''; return; }
          try { pendingPhoto = await compressImage(f); photoChanged = true; errBox.hidden = true; refreshAvatar(); }
          catch (err) { showErr(err.message); }
        });
        const form = m.querySelector('#editProfileForm');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          errBox.hidden = true;
          const name = m.querySelector('#epName').value.trim();
          const email = m.querySelector('#epEmail').value.trim();
          const phone = m.querySelector('#epPhone').value.trim();
          if (name.length < 2) { showErr('Name must be at least 2 characters.'); return; }
          const payload = { name, email, phone };
          if (photoChanged) payload.photo = pendingPhoto;
          const saveBtn = m.querySelector('#epSave');
          DS.setBusy(saveBtn, true);
          try {
            const data = await DS.api('/api/students/me', { method: 'PUT', body: payload });
            me = { profile: data.profile, summary: data.summary };
            user = { ...user, name: data.profile.name, initials: data.profile.initials };
            DS.mountChrome(user, { active: 'digital-id' });
            renderIdCard();
            renderProfile();
            DS.closeModal();
            DS.toast('Profile updated', 'success', 'task_alt');
          } catch (err) {
            DS.setBusy(saveBtn, false);
            showErr(err.message || 'Could not save the profile.');
          }
        });
      },
    });
    return modal;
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
