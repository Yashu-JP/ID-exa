/* Faculty verifier console — camera QR scanning with graceful fallback, demo scenarios, student lookup */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['faculty', 'admin']);
  DS.mountChrome(user, { active: location.hash === '#lookup' ? 'lookup' : 'scanner' });

  const video = $('cam');
  const stage = $('stage');
  const camMsg = $('camMsg');
  const camBtn = $('camBtn');
  const tokenInput = $('tokenInput');
  const verifyBtn = $('verifyBtn');
  const resultHost = $('resultHost');
  const recentList = $('recentList');
  const scenarioGrid = $('scenarioGrid');

  let stream = null;
  let camOn = false;
  let detector = null;
  let detectTimer = null;
  let busy = false;
  const recent = [];

  const REASON_TITLE = {
    MALFORMED: 'Malformed token',
    UNSUPPORTED_ALG: 'Unsupported signature algorithm',
    UNKNOWN_KEY: 'Unknown signing key',
    BAD_SIGNATURE: 'Signature mismatch — possible tampering',
    EXPIRED: 'Credential expired',
    NOT_YET_VALID: 'Credential not valid yet',
    UNKNOWN_TOKEN: 'Token not issued by this registry',
    NOT_REGISTERED: 'No matching student record',
  };
  const REASON_ICON = {
    MALFORMED: 'broken_image', UNSUPPORTED_ALG: 'key_off', UNKNOWN_KEY: 'key_off', BAD_SIGNATURE: 'gpp_bad',
    EXPIRED: 'timer_off', NOT_YET_VALID: 'schedule', UNKNOWN_TOKEN: 'search_off', NOT_REGISTERED: 'person_off',
  };

  /* ------------------------------- tabs -------------------------------- */
  const tabs = $('scanTabs');
  function applyTab(tab, { updateHash = true } = {}) {
    const isLookup = tab === 'lookup';
    tabs.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    $('scanPanel').hidden = isLookup;
    $('scanPanel').style.display = isLookup ? 'none' : 'flex';
    $('lookupPanel').hidden = !isLookup;
    $('lookupPanel').style.display = isLookup ? 'flex' : 'none';
    DS.setDockActive(isLookup ? 'lookup' : 'scanner');
    if (updateHash) {
      history.replaceState(null, '', isLookup ? '#lookup' : location.pathname + location.search);
    }
    if (isLookup) {
      if (!lookupLoaded) { lookupLoaded = true; runLookup(''); }
      setTimeout(() => $('lookupInput').focus({ preventScroll: true }), 60);
    } else {
      stopCamera();
    }
  }
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) applyTab(b.dataset.tab);
  });
  window.addEventListener('hashchange', () => applyTab(location.hash === '#lookup' ? 'lookup' : 'scan', { updateHash: false }));

  /* ------------------------------ camera ------------------------------- */
  function showCamMsg(text, icon = 'info') {
    camMsg.hidden = false;
    camMsg.innerHTML = `${DS.icon(icon)}<span>${DS.esc(text)}</span>`;
  }
  function hideCamMsg() { camMsg.hidden = true; camMsg.innerHTML = ''; }

  function extractToken(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    if (/[?&]t=/.test(text)) {
      try {
        const u = new URL(text, location.origin);
        const t = u.searchParams.get('t');
        if (t) return t.trim();
      } catch (_) { /* fall through */ }
    }
    return text;
  }

  async function startCamera() {
    if (camOn) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCamMsg('Camera access is not available here (requires HTTPS or localhost). Paste a token or use a demo scenario.', 'no_photography');
      return;
    }
    let nextStream;
    try {
      nextStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (err) {
      const name = err && err.name;
      const why = name === 'NotAllowedError' ? 'permission was denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no camera was found'
        : name === 'NotReadableError' ? 'the camera is busy in another app'
        : 'the browser blocked camera access';
      showCamMsg(`Camera unavailable — ${why}. Use a demo scenario below or paste a token.`, 'no_photography');
      DS.toast('Camera unavailable — demo scenarios still work below.', 'warn', 'no_photography');
      return;
    }
    stream = nextStream;
    video.srcObject = stream;
    try { await video.play(); } catch (_) { /* autoplay may need a gesture; the click on camBtn counts */ }
    camOn = true;
    stage.classList.remove('idle');
    stage.classList.add('camera-on');
    camBtn.innerHTML = `${DS.icon('stop_circle')}Stop camera`;
    showCamMsg('Camera on — align the student’s live QR inside the frame.', 'qr_code_scanner');

    if ('BarcodeDetector' in window) {
      try {
        const formats = typeof window.BarcodeDetector.getSupportedFormats === 'function' ? await window.BarcodeDetector.getSupportedFormats() : ['qr_code'];
        if (formats.includes('qr_code')) {
          detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          loopDetect();
          return;
        }
      } catch (_) { /* fall through to the message below */ }
    }
    detector = null;
    showCamMsg('Live QR decoding is not supported in this browser — camera preview only. Paste the token or use a demo scenario.', 'info');
  }

  function loopDetect() {
    clearTimeout(detectTimer);
    const tick = async () => {
      if (!camOn || !detector) return;
      try {
        if (video.readyState >= 2) {
          const codes = await detector.detect(video);
          const hit = (codes || []).find((c) => c && c.rawValue);
          if (hit) {
            const token = extractToken(hit.rawValue);
            stopCamera();
            tokenInput.value = token;
            DS.toast('QR detected — verifying…', 'info', 'qr_code_scanner');
            await verify(token);
            return;
          }
        }
      } catch (_) { /* transient decode errors are ignored */ }
      detectTimer = setTimeout(tick, 320);
    };
    detectTimer = setTimeout(tick, 420);
  }

  function stopCamera() {
    clearTimeout(detectTimer); detectTimer = null;
    camOn = false;
    detector = null;
    if (stream) { try { stream.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ } }
    stream = null;
    try { video.pause(); } catch (_) { /* ignore */ }
    video.srcObject = null;
    stage.classList.remove('camera-on');
    stage.classList.add('idle');
    camBtn.innerHTML = `${DS.icon('photo_camera')}Start camera`;
    hideCamMsg();
  }

  camBtn.addEventListener('click', async () => {
    if (camOn) { stopCamera(); showCamMsg('Camera stopped.', 'videocam_off'); return; }
    camBtn.disabled = true;
    await startCamera();
    camBtn.disabled = false;
  });

  /* ------------------------------ verify ------------------------------- */
  function setScenarioBusy(state) {
    scenarioGrid.querySelectorAll('button').forEach((b) => { b.disabled = state; });
  }

  async function verify(rawToken) {
    const token = extractToken(rawToken ?? tokenInput.value);
    if (!token) { DS.toast('Paste a token or run a demo scenario first.', 'warn', 'info'); tokenInput.focus(); return; }
    if (busy) return;
    busy = true;
    DS.setBusy(verifyBtn, true);
    resultHost.innerHTML = `<div class="card"><div class="v-loading" style="padding:20px 10px"><span class="spinner" aria-hidden="true"></span><b>Verifying signature…</b><span>Checking Ed25519 signature, validity window and institution registry.</span></div></div>`;
    try {
      const res = await DS.api('/api/verify-qr', { method: 'POST', body: { token } });
      renderResult(res, token);
      pushRecent(res);
      DS.refreshUnread();
    } catch (err) {
      resultHost.innerHTML = `<div class="card"><div class="notice danger">${DS.icon('error')}<span>${DS.esc(err.message)}</span></div></div>`;
      DS.toast(err.message, 'danger');
    } finally {
      busy = false;
      DS.setBusy(verifyBtn, false);
    }
  }

  function renderResult(res, token) {
    const verifyUrl = `${location.origin}/app/verify.html?t=${encodeURIComponent(token)}`;
    if (res.valid && res.certificate) {
      const c = res.certificate;
      const s = c.subject;
      const remaining = Math.max(0, Math.round((c.expiresAt - res.verifiedAt) / 1000));
      const avatar = s.photo
        ? `<span class="avatar"><img src="${DS.esc(s.photo)}" alt=""></span>`
        : `<span class="avatar">${DS.esc(s.initials || DS.initials(s.name))}</span>`;
      resultHost.innerHTML = `
        <div class="result-card valid" role="status">
          <div class="result-head">
            <div class="result-seal">${DS.icon('verified', 'fill')}</div>
            <div class="grow">
              <div class="result-title">Credential verified</div>
              <div class="result-msg">${DS.esc(res.message)} · ${DS.fmtDateTime(res.verifiedAt)}</div>
            </div>
          </div>
          <div class="cert-mini">
            ${avatar}
            <div class="grow" style="min-width:0">
              <b>${DS.esc(s.name)}</b>
              <span>${DS.esc(s.department)} · ${DS.esc(s.year)}</span>
              <span class="mini-roll">${DS.esc(s.roll)}</span>
            </div>
            <div class="status-col">
              <span class="tag mint">${DS.icon('check_circle', 'sm fill')}Active</span>
              <span class="tag coral" style="background:rgba(255,255,255,.14);color:#fff;border-color:rgba(255,255,255,.2);font-size:9.5px">${c.documentsVerified} docs</span>
            </div>
          </div>
          <div class="checks">
            <div class="check-row">${DS.icon('verified', 'fill')}Ed25519 signature <span>valid · ${DS.esc(c.signature.alg)}</span></div>
            <div class="check-row">${DS.icon('verified', 'fill')}Validity window <span>${remaining}s remaining</span></div>
            <div class="check-row">${DS.icon('verified', 'fill')}Institution registry <span>${DS.esc(c.credentialId.slice(0, 12))}…</span></div>
            <div class="check-row">${DS.icon('fingerprint', 'fill')}APAAR / ABC ID <span>${c.apaar.linked ? DS.esc(c.apaar.masked) : 'not linked'}</span></div>
          </div>
          <div class="result-meta">
            <span class="tag teal">${DS.icon('key', 'sm')}kid ${DS.esc(c.signature.kid)}</span>
            <span class="tag">${DS.icon('fingerprint', 'sm')}${DS.esc(c.signature.fingerprint.split(' ').slice(0, 4).join(' '))}…</span>
            <span class="tag mint">${DS.icon('badge', 'sm')}${DS.esc(s.status)}</span>
          </div>
          ${c.documents.length ? `<div class="doc-chips">${c.documents.slice(0, 6).map((d) => `<span class="tag">${DS.icon('description', 'sm')}${DS.esc(d.category_label)}</span>`).join('')}${c.documents.length > 6 ? `<span class="tag">+${c.documents.length - 6}</span>` : ''}</div>` : ''}
          <div class="result-actions">
            <a class="btn primary" href="${DS.esc(verifyUrl)}" target="_blank" rel="noopener">${DS.icon('workspace_premium')}Full certificate</a>
            <button type="button" class="btn soft" id="copyLinkBtn">${DS.icon('link')}Copy verify link</button>
          </div>
          <div class="hint" style="margin-top:-4px">Verified by ${DS.esc(res.viewer.label)}. No documents, photo bytes or full APAAR are exposed in this view.</div>
        </div>`;
      $('copyLinkBtn').addEventListener('click', () => copyText(verifyUrl, 'Verification link copied'));
    } else {
      const reason = res.reason || 'UNKNOWN';
      const title = REASON_TITLE[reason] || 'Credential rejected';
      const sigOk = reason === 'EXPIRED' || reason === 'NOT_REGISTERED' || reason === 'NOT_YET_VALID' ? true : false;
      const expOk = reason === 'EXPIRED' ? false : (reason === 'BAD_SIGNATURE' || reason === 'MALFORMED' || reason === 'UNKNOWN_KEY' || reason === 'UNSUPPORTED_ALG' ? null : true);
      const regOk = reason === 'NOT_REGISTERED' || reason === 'UNKNOWN_TOKEN' || reason === 'EXPIRED' ? (reason === 'EXPIRED' ? true : false) : (res.signatureValid === false ? null : true);
      const times = res.tokenTimes ? `Issued ${DS.fmtDateTime(res.tokenTimes.issuedAt)} · expired ${DS.fmtDateTime(res.tokenTimes.expiresAt)}` : null;
      resultHost.innerHTML = `
        <div class="result-card invalid" role="alert">
          <div class="result-head">
            <div class="result-seal">${DS.icon(REASON_ICON[reason] || 'gpp_bad', 'fill')}</div>
            <div class="grow">
              <div class="result-title">${DS.esc(title)}</div>
              <div class="result-msg">${DS.esc(res.message)}</div>
            </div>
          </div>
          <div class="checks">
            <div class="check-row ${sigOk === false ? 'bad' : ''}">${DS.icon(sigOk === false ? 'cancel' : sigOk === null ? 'help' : 'check_circle', 'fill')}Signature <span>${sigOk === false ? 'failed' : sigOk === null ? 'not reached' : 'valid'}</span></div>
            <div class="check-row ${expOk === false ? 'bad' : ''}">${DS.icon(expOk === false ? 'cancel' : expOk === null ? 'help' : 'check_circle', 'fill')}Validity window <span>${expOk === false ? 'expired' : expOk === null ? 'not reached' : 'within TTL'}</span></div>
            <div class="check-row ${regOk === false ? 'bad' : ''}">${DS.icon(regOk === false ? 'cancel' : regOk === null ? 'help' : 'check_circle', 'fill')}Institution registry <span>${regOk === false ? 'not matched' : regOk === null ? 'not reached' : 'matched'}</span></div>
          </div>
          ${times ? `<div class="hint">${DS.icon('schedule', 'sm')} ${DS.esc(times)}</div>` : ''}
          <div class="result-meta">
            <span class="tag coral mono" style="font-family:var(--font-mono);font-size:10px">${DS.esc(reason)}</span>
            <span class="tag">${DS.icon('schedule', 'sm')}${DS.fmtDateTime(res.verifiedAt)}</span>
            <span class="tag">${DS.icon('visibility', 'sm')}${DS.esc(res.viewer.label)}</span>
          </div>
          <div class="hint">This attempt was logged in the tamper-evident audit trail. Ask the student to refresh their QR in Digital ID and try again.</div>
        </div>`;
    }
    try { resultHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) { /* ignore */ }
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      }
      DS.toast(okMsg, 'success', 'content_copy');
    } catch (_) { DS.toast('Could not access the clipboard.', 'warn'); }
  }

  /* ---------------------------- recent list ---------------------------- */
  function pushRecent(res) {
    const c = res.certificate;
    recent.unshift({
      valid: !!res.valid, reason: res.reason || null, at: res.verifiedAt || Date.now(),
      name: c ? c.subject.name : null, roll: c ? c.subject.roll : null,
      message: res.message,
    });
    if (recent.length > 8) recent.length = 8;
    renderRecent();
  }

  function renderRecent() {
    $('recentCount').textContent = String(recent.length);
    if (!recent.length) { recentList.innerHTML = '<div class="recent-empty">No verifications yet — run a scenario or scan a QR.</div>'; return; }
    recentList.innerHTML = recent.map((r) => `
      <div class="recent-item ${r.valid ? 'ok' : 'bad'}">
        ${DS.icon(r.valid ? 'verified' : (REASON_ICON[r.reason] || 'gpp_bad'), r.valid ? 'fill' : '')}
        <div class="ri-main">
          <b>${r.valid ? `${DS.esc(r.name)} · ${DS.esc(r.roll)}` : DS.esc(REASON_TITLE[r.reason] || 'Rejected')}</b>
          <span>${DS.esc(r.valid ? 'Signature valid · credential active' : r.reason)} · ${DS.timeAgo(r.at)}</span>
        </div>
        <span class="tag ${r.valid ? 'mint' : 'coral'}">${r.valid ? 'Valid' : 'Rejected'}</span>
      </div>`).join('');
  }

  /* ----------------------------- scenarios ----------------------------- */
  scenarioGrid.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-scenario]');
    if (!btn || busy) return;
    const name = btn.dataset.scenario;
    setScenarioBusy(true);
    try {
      let token;
      if (name === 'tampered') {
        const cred = await DS.api('/api/qr-token', { method: 'POST', body: { scenario: 'valid' } });
        const parts = cred.token.split('.');
        const sig = parts[2] || '';
        const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
        parts[2] = flipped;
        token = parts.join('.');
        DS.toast('Token payload kept, signature altered client-side — watch it fail.', 'info', 'gpp_maybe');
      } else {
        const cred = await DS.api('/api/qr-token', { method: 'POST', body: { scenario: name } });
        token = cred.token;
        if (name === 'expired') DS.toast('Expired sample issued — the signature is real but the window has passed.', 'info', 'timer_off');
      }
      tokenInput.value = token;
      stopCamera();
      await verify(token);
    } catch (err) {
      DS.toast(err.message, 'danger');
    } finally {
      setScenarioBusy(false);
    }
  });

  $('sampleBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    DS.setBusy(btn, true);
    try {
      const cred = await DS.api('/api/qr-token', { method: 'POST', body: { scenario: 'valid' } });
      tokenInput.value = cred.token;
      tokenInput.focus(); tokenInput.select();
      DS.toast(`Fresh signed token ready — valid for ${cred.expiresIn}s. Press Verify.`, 'success', 'casino');
    } catch (err) { DS.toast(err.message, 'danger'); }
    finally { DS.setBusy(btn, false); }
  });

  verifyBtn.addEventListener('click', () => verify());
  tokenInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); verify(); } });

  /* ------------------------------ lookup ------------------------------- */
  let lookupLoaded = false;
  let lookupSeq = 0;
  const lookupInput = $('lookupInput');
  const lookupResults = $('lookupResults');

  function attendanceTag(r) {
    if (r.attendancePct === undefined || r.attendancePct === null) return '';
    const tone = r.belowThreshold ? 'coral' : r.attendancePct < 80 ? 'amber' : 'mint';
    return `<span class="tag ${tone}">${DS.icon('calculate', 'sm')}${r.attendancePct}%</span>`;
  }

  async function runLookup(q) {
    const seq = ++lookupSeq;
    const countEl = $('lookupCount');
    if (!lookupResults.children.length) lookupResults.innerHTML = DS.skeletonList(4, 62);
    try {
      const data = await DS.api(`/api/students/lookup?q=${encodeURIComponent(q || '')}`);
      if (seq !== lookupSeq) return;
      const rows = data.results || [];
      countEl.hidden = false;
      countEl.innerHTML = `<span>${rows.length} ${rows.length === 1 ? 'student' : 'students'}${q ? ` matching “${DS.esc(q)}”` : ' shown'}</span><span class="tag">${DS.icon('lock', 'sm')}Role-limited fields</span>`;
      if (!rows.length) {
        lookupResults.innerHTML = DS.emptyState({ icon: 'person_search', tone: 'indigo', title: 'No students found', text: 'Try a different name, roll number or department code.' });
        return;
      }
      lookupResults.innerHTML = rows.map((r) => `
        <button type="button" class="tile tap lookup-row" data-id="${DS.esc(r.id)}">
          <span class="avatar">${DS.esc(DS.initials(r.name))}</span>
          <span class="lookup-info">
            <b>${DS.esc(r.name)}</b>
            <span>${DS.esc(r.roll)} · ${DS.esc(r.deptCode)} · ${DS.esc(r.year)}</span>
          </span>
          <span class="lookup-chips">
            <span class="tag ${r.dues > 0.001 ? 'amber' : 'mint'}">${r.dues > 0.001 ? `${DS.fmtMoney(r.dues)} dues` : 'No dues'}</span>
            ${attendanceTag(r)}
          </span>
        </button>`).join('');
      lookupResults.dataset.rows = JSON.stringify(rows);
    } catch (err) {
      if (seq !== lookupSeq) return;
      lookupResults.innerHTML = DS.errorCard(err.message, 'retryLookup');
      const retry = $('retryLookup');
      if (retry) retry.addEventListener('click', () => runLookup(lookupInput.value.trim()));
    }
  }

  const debouncedLookup = DS.debounce(() => runLookup(lookupInput.value.trim()), 260);
  lookupInput.addEventListener('input', debouncedLookup);
  $('quickSearches').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-q]');
    if (!chip) return;
    lookupInput.value = chip.dataset.q;
    runLookup(chip.dataset.q);
  });
  lookupResults.addEventListener('click', (e) => {
    const row = e.target.closest('.lookup-row');
    if (!row) return;
    let rows = [];
    try { rows = JSON.parse(lookupResults.dataset.rows || '[]'); } catch (_) { /* ignore */ }
    const r = rows.find((x) => x.id === row.dataset.id);
    if (r) openStudent(r);
  });

  function openStudent(r) {
    const hasAtt = r.attendancePct !== undefined && r.attendancePct !== null;
    DS.modal({
      title: r.name,
      subtitle: `${r.roll} · ${r.deptName || r.deptCode}`,
      body: `
        <div class="picked-student">
          <span class="avatar">${DS.esc(DS.initials(r.name))}</span>
          <div class="grow" style="min-width:0">
            <div class="entry-title">${DS.esc(r.name)}</div>
            <div class="entry-sub">${DS.esc(r.year)} · ${DS.esc(r.deptCode)} · ${DS.esc(r.email || '—')}</div>
          </div>
          <div class="picked-balance"><span>Cafe dues</span><b class="${r.dues > 0.001 ? '' : 'zero'}">${DS.fmtMoney(r.dues)}</b></div>
        </div>
        <div style="height:10px"></div>
        <div class="checks">
          ${hasAtt ? `<div class="check-row ${r.belowThreshold ? 'bad' : ''}">${DS.icon(r.belowThreshold ? 'warning' : 'check_circle', 'fill')}Attendance <span>${r.attendancePct}%</span></div>` : ''}
          <div class="check-row">${DS.icon('account_balance_wallet', 'fill')}Ledger status <span>${r.dues > 0.001 ? 'Outstanding' : 'Settled'}</span></div>
          <div class="check-row">${DS.icon('lock', 'fill')}Documents, APAAR &amp; phone <span>not exposed</span></div>
        </div>
        <div class="notice info" style="margin-top:10px">${DS.icon('shield')}<span>Faculty lookups are role-limited and audited. To confirm identity, verify the student's live QR from the Scan tab.</span></div>`,
      footer: `<button type="button" class="btn primary" data-close>Close</button>`,
    });
  }

  /* -------------------------------- boot -------------------------------- */
  applyTab(location.hash === '#lookup' ? 'lookup' : 'scan', { updateHash: false });
  // Prefill a fresh sample token so the manual verify path is one tap away.
  try {
    const cred = await DS.api('/api/qr-token', { method: 'POST', body: { scenario: 'valid' } });
    if (!tokenInput.value) tokenInput.value = cred.token;
  } catch (_) { /* ignore — the user can still use scenarios */ }
})();
