/* Public verifier — renders the credential certificate or a rejection for a QR token (?t=…) */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const out = $('vOut');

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
  const DOC_ICON = {
    passport_photo: 'photo_camera', admission_receipt: 'receipt_long', marksheet_tc: 'history_edu',
    govt_id_apaar: 'fingerprint', signature: 'draw', blood_medical: 'health_and_safety', other: 'description',
  };

  /* -------------------------------- chrome ------------------------------- */
  function paintTheme(theme) {
    const b = $('vTheme');
    if (b) b.innerHTML = `<span class="icon">${DS.themeIcon(theme)}</span>`;
  }
  DS.onTheme(paintTheme);
  $('vTheme').addEventListener('click', () => DS.toggleTheme());

  /* --------------------------------- utils ------------------------------- */
  const getToken = () => {
    try { return (new URLSearchParams(location.search).get('t') || '').trim(); } catch (_) { return ''; }
  };
  const tokenFromInput = (raw) => {
    const text = String(raw || '').trim();
    if (/[?&]t=/.test(text)) {
      try { const t = new URL(text, location.origin).searchParams.get('t'); if (t) return t.trim(); } catch (_) { /* ignore */ }
    }
    return text;
  };
  function setUrlToken(token) {
    try { history.replaceState(null, '', token ? `?t=${encodeURIComponent(token)}` : location.pathname); } catch (_) { /* ignore */ }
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
  function middle(s, n = 44) {
    const str = String(s || '');
    return str.length <= n ? str : `${str.slice(0, Math.round(n * 0.6))}…${str.slice(-Math.round(n * 0.3))}`;
  }

  /* ------------------------------ token form ------------------------------ */
  function renderTokenForm({ prefill = '', note = '' } = {}) {
    out.innerHTML = `
      <div class="v-card">
        <div class="v-banner verify" style="margin-bottom:14px">
          <span class="seal">${DS.icon('qr_code_scanner', 'fill')}</span>
          <div class="b-text">
            <h2>Paste a verification token</h2>
            <p>Open the link encoded in a student's live QR, or paste the token printed below their QR code. Tokens expire within seconds, so ask for a fresh one if verification fails.</p>
          </div>
        </div>
        <form class="v-form" id="vForm" novalidate>
          <label for="vToken" class="v-sub" style="margin:0">Credential token or verification link</label>
          <textarea class="input" id="vToken" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="eyJhbGciOiJFZERTQSIsImtpZCI6Ii4uLiJ9.eyJqdGkiOiIuLi4ifQ.signature…" aria-describedby="vTokenHint">${DS.esc(prefill)}</textarea>
          <div class="hint" id="vTokenHint">${note ? DS.esc(note) : 'Nothing is uploaded until you press Verify. The token contains no personal data.'}</div>
          <div class="modal-error" id="vFormErr" hidden></div>
          <div class="form-actions">
            <button type="submit" class="btn primary grow" id="vSubmit">${DS.icon('verified_user')}Verify credential</button>
          </div>
        </form>
      </div>`;
    const form = $('vForm');
    const ta = $('vToken');
    const err = $('vFormErr');
    const showErr = (m) => { err.hidden = !m; err.innerHTML = m ? `${DS.icon('error')}<span>${DS.esc(m)}</span>` : ''; };
    ta.addEventListener('input', () => showErr(''));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const token = tokenFromInput(ta.value);
      if (!token) { showErr('Paste a credential token or verification link first.'); ta.focus(); return; }
      showErr('');
      runVerify(token);
    });
    if (!prefill) ta.focus({ preventScroll: true });
  }

  function renderLoading() {
    out.innerHTML = `
      <div class="v-card">
        <div class="v-loading" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <b>Checking credential…</b>
          <span>Verifying the Ed25519 signature, validity window and institution registry.</span>
        </div>
      </div>`;
  }

  /* ------------------------------ valid result ----------------------------- */
  function renderValid(res, token) {
    const c = res.certificate;
    const s = c.subject;
    const remaining = Math.max(0, Math.round((c.expiresAt - res.verifiedAt) / 1000));
    const avatar = s.photo
      ? `<span class="avatar"><img src="${DS.esc(s.photo)}" alt="Student photograph"></span>`
      : `<span class="avatar">${DS.esc(s.initials || DS.initials(s.name))}</span>`;
    const docs = c.documents || [];
    const docsHTML = docs.length
      ? docs.map((d) => `
          <div class="v-doc-row">
            ${DS.icon(DOC_ICON[d.category] || 'description')}
            <div class="d-main">
              <b>${DS.esc(d.name)}</b>
              <span>${DS.esc(d.category_label)} · ${d.source === 'digilocker' ? 'DigiLocker (simulated)' : 'Uploaded'} · ${DS.fmtDate(d.uploadedAt)}</span>
            </div>
            <span class="tag mint">${DS.icon('verified', 'sm')}Verified</span>
          </div>`).join('')
      : '<div class="hint">No documents have been uploaded to this vault yet.</div>';
    const apaarRow = c.apaar.linked
      ? `<div class="v-doc-row">
          ${DS.icon('fingerprint')}
          <div class="d-main"><b>APAAR / ABC ID</b><span>Linked via DigiLocker (simulated) · masked for verifiers</span></div>
          <span class="tag amber" style="font-family:var(--font-mono)">${DS.esc(c.apaar.masked)}</span>
        </div>`
      : `<div class="v-doc-row">
          ${DS.icon('fingerprint')}
          <div class="d-main"><b>APAAR / ABC ID</b><span>Not linked yet — the student has not granted DigiLocker consent</span></div>
          <span class="tag">Not linked</span>
        </div>`;

    out.innerHTML = `
      <div class="v-card">
        <div class="v-banner valid">
          <span class="seal">${DS.icon('verified', 'fill')}</span>
          <div class="b-text">
            <h2>Credential verified</h2>
            <p>${DS.esc(res.message)} · ${DS.fmtDateTime(res.verifiedAt)} · viewed by ${DS.esc(res.viewer.label)}</p>
          </div>
          <span class="b-chip"><span class="tag">${DS.icon('check_circle', 'sm fill')}VALID</span></span>
        </div>

        <div class="v-grid-layout two">
          <div class="v-panel">
            <div class="v-cert-head">
              ${avatar}
              <div class="c-main">
                <h3>${DS.esc(s.name)}</h3>
                <span class="c-roll">${DS.esc(s.roll)}</span>
                <div class="c-dept">${DS.esc(s.department)} · ${DS.esc(s.year)}</div>
              </div>
            </div>
            <div class="v-cert-body">
              <div class="v-info-grid">
                <div class="v-info"><span>Roll number</span><b style="font-family:var(--font-mono);font-size:12px">${DS.esc(s.roll)}</b></div>
                <div class="v-info"><span>Department</span><b>${DS.esc(s.departmentCode)} — ${DS.esc(s.department)}</b></div>
                <div class="v-info"><span>Programme</span><b>${DS.esc(s.degree)} · ${DS.esc(s.year)}</b></div>
                <div class="v-info"><span>Institution</span><b>${DS.esc(s.institution)}${s.city ? `, ${DS.esc(s.city)}` : ''}</b></div>
                <div class="v-info"><span>Student status</span><b>${DS.esc(s.status)}</b></div>
                <div class="v-info"><span>ID valid till</span><b>${DS.esc(s.validTill || '—')}</b></div>
                <div class="v-info"><span>Blood group</span><b>${DS.esc(s.bloodGroup || '—')}</b></div>
                <div class="v-info"><span>Documents verified</span><b>${c.documentsVerified} ${c.documentsVerified === 1 ? 'document' : 'documents'}</b></div>
                <div class="v-info"><span>Credential ID</span><b style="font-family:var(--font-mono);font-size:10.5px">${DS.esc(middle(c.credentialId, 22))}</b></div>
              </div>

              <div>
                <div class="v-sub"><span>Document checklist</span><span>${docs.length} ${docs.length === 1 ? 'file' : 'files'}</span></div>
                <div class="v-doc-list">${docsHTML}</div>
              </div>

              <div>
                <div class="v-sub"><span>Government identifier</span><span>masked</span></div>
                <div class="v-doc-list">${apaarRow}</div>
              </div>
            </div>
          </div>

          <div class="v-side-stack">
            <div class="v-side-card">
              <h4>${DS.icon('shield', 'fill')}Signature &amp; validity</h4>
              <div class="v-check-line">${DS.icon('verified', 'fill')}Ed25519 signature<span>${DS.esc(c.signature.alg)}</span></div>
              <div class="v-check-line">${DS.icon('verified', 'fill')}Validity window<span>${remaining}s left</span></div>
              <div class="v-check-line">${DS.icon('verified', 'fill')}Registry record<span>matched</span></div>
              <dl class="v-kv" style="margin-top:2px"><dt>Issued at</dt><dd>${DS.fmtDateTime(c.issuedAt)}</dd></dl>
              <dl class="v-kv"><dt>Expires at</dt><dd>${DS.fmtDateTime(c.expiresAt)}</dd></dl>
              <dl class="v-kv"><dt>Verified at</dt><dd>${DS.fmtDateTime(res.verifiedAt)}</dd></dl>
              <dl class="v-kv"><dt>Viewer</dt><dd>${DS.esc(res.viewer.label)}${res.viewer.name && res.viewer.authenticated ? ` · ${DS.esc(res.viewer.name)}` : ''}</dd></dl>
            </div>

            <div class="v-side-card">
              <h4>${DS.icon('fingerprint', 'fill')}Signing key</h4>
              <dl class="v-kv"><dt>Algorithm</dt><dd class="mono">EdDSA / Ed25519</dd></dl>
              <dl class="v-kv"><dt>Key id</dt><dd class="mono">${DS.esc(c.signature.kid)}</dd></dl>
              <dl class="v-kv"><dt>Fingerprint</dt><dd class="mono" style="font-size:9.5px">${DS.esc(c.signature.fingerprint)}</dd></dl>
              <dl class="v-kv"><dt>Signature</dt><dd class="mono">${DS.esc(c.signature.signaturePreview)}</dd></dl>
              <div class="v-sub" style="margin:4px 0 0"><span>Token preview</span></div>
              <div class="v-token-preview">${DS.esc(c.tokenPreview)}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="v-actions">
        <button type="button" class="btn soft" id="vAgain">${DS.icon('qr_code_scanner')}Verify another token</button>
        <button type="button" class="btn soft" id="vCopyLink">${DS.icon('link')}Copy verify link</button>
        <a class="btn primary" href="/app/index.html">${DS.icon('apps')}Open DIGITAL SMART ID</a>
      </div>`;

    $('vAgain').addEventListener('click', () => { setUrlToken(''); renderTokenForm(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    $('vCopyLink').addEventListener('click', () => copyText(`${location.origin}/app/verify.html?t=${encodeURIComponent(token)}`, 'Verification link copied'));
  }

  /* ----------------------------- invalid result ---------------------------- */
  function renderInvalid(res) {
    const reason = res.reason || 'UNKNOWN';
    const title = REASON_TITLE[reason] || 'Credential rejected';
    const sigValid = res.signatureValid === true || ['EXPIRED', 'NOT_REGISTERED', 'NOT_YET_VALID'].includes(reason);
    const sig = sigValid ? { cls: '', icon: 'check_circle', text: 'valid' } : { cls: 'bad', icon: 'cancel', text: 'failed' };
    let exp;
    if (reason === 'EXPIRED') exp = { cls: 'bad', icon: 'cancel', text: 'expired' };
    else if (reason === 'NOT_YET_VALID') exp = { cls: 'bad', icon: 'cancel', text: 'not yet valid' };
    else if (sigValid) exp = { cls: '', icon: 'check_circle', text: 'within window' };
    else exp = { cls: '', icon: 'help', text: 'not checked', neutral: true };
    let reg;
    if (reason === 'NOT_REGISTERED' || reason === 'UNKNOWN_TOKEN') reg = { cls: 'bad', icon: 'cancel', text: 'not found' };
    else if (sigValid) reg = { cls: '', icon: 'check_circle', text: 'matched' };
    else reg = { cls: '', icon: 'help', text: 'not checked', neutral: true };
    const line = (label, st) => `<div class="v-check-line ${st.cls}"><span class="icon" style="${st.neutral ? 'color:var(--text-3)' : ''}">${st.icon}</span>${label}<span>${st.text}</span></div>`;
    const times = res.tokenTimes
      ? `<dl class="v-kv"><dt>Issued at</dt><dd>${DS.fmtDateTime(res.tokenTimes.issuedAt)}</dd></dl>
         <dl class="v-kv"><dt>Expired at</dt><dd>${DS.fmtDateTime(res.tokenTimes.expiresAt)}</dd></dl>`
      : '';

    out.innerHTML = `
      <div class="v-card">
        <div class="v-banner invalid">
          <span class="seal">${DS.icon(REASON_ICON[reason] || 'gpp_bad', 'fill')}</span>
          <div class="b-text">
            <h2>${DS.esc(title)}</h2>
            <p>${DS.esc(res.message)}</p>
          </div>
          <span class="b-chip"><span class="tag">REJECTED</span></span>
        </div>

        <div class="v-grid-layout two">
          <div class="v-invalid-detail">
            <div class="v-sub" style="margin-bottom:2px"><span>Verification checks</span></div>
            ${line('Ed25519 signature', sig)}
            ${line('Validity window', exp)}
            ${line('Institution registry', reg)}
            <dl class="v-kv" style="margin-top:4px"><dt>Reason code</dt><dd class="mono">${DS.esc(reason)}</dd></dl>
            <dl class="v-kv"><dt>Verified at</dt><dd>${DS.fmtDateTime(res.verifiedAt)}</dd></dl>
            <dl class="v-kv"><dt>Viewer</dt><dd>${DS.esc(res.viewer.label)}${res.viewer.name && res.viewer.authenticated ? ` · ${DS.esc(res.viewer.name)}` : ''}</dd></dl>
            ${times}
          </div>

          <div class="v-side-stack">
            <div class="v-side-card">
              <h4>${DS.icon('privacy_tip', 'fill')}Nothing personal was exposed</h4>
              <p style="font-size:12px;line-height:1.6;color:var(--text-2);margin:0">A rejected token never reveals a student's identity, photograph, document list or APAAR number. Ask the student to open <b>Digital ID</b> in the app and share a fresh QR, then verify again.</p>
            </div>
            <div class="v-side-card">
              <h4>${DS.icon('history', 'fill')}Logged for review</h4>
              <p style="font-size:12px;line-height:1.6;color:var(--text-2);margin:0">This attempt was appended to the institution's hash-chained audit trail with the reason code above. Repeated failures can be investigated in the admin console.</p>
            </div>
          </div>
        </div>
      </div>

      <div class="v-actions">
        <button type="button" class="btn primary" id="vAgain">${DS.icon('qr_code_scanner')}Try another token</button>
        <a class="btn soft" href="/app/index.html">${DS.icon('apps')}Open DIGITAL SMART ID</a>
      </div>`;

    $('vAgain').addEventListener('click', () => { setUrlToken(''); renderTokenForm({ note: `Previous attempt rejected: ${title} (${reason}). Paste a fresh token to try again.` }); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  }

  function renderError(message) {
    out.innerHTML = `
      <div class="v-card">
        <div class="v-banner invalid">
          <span class="seal">${DS.icon('cloud_off', 'fill')}</span>
          <div class="b-text"><h2>Verifier temporarily unavailable</h2><p>${DS.esc(message)}</p></div>
        </div>
        <div class="v-actions" style="margin-top:14px">
          <button type="button" class="btn primary" id="vRetry">${DS.icon('refresh')}Try again</button>
        </div>
      </div>`;
    const r = $('vRetry');
    if (r) r.addEventListener('click', () => { const t = getToken(); if (t) runVerify(t); else renderTokenForm(); });
  }

  /* -------------------------------- verify -------------------------------- */
  async function runVerify(token) {
    const clean = tokenFromInput(token);
    if (!clean) { setUrlToken(''); renderTokenForm(); return; }
    setUrlToken(clean);
    renderLoading();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try {
      const res = await DS.api('/api/verify-qr', { method: 'POST', body: { token: clean } });
      if (res.valid && res.certificate) renderValid(res, clean);
      else renderInvalid(res);
    } catch (err) {
      if (err.code === 'TOKEN_REQUIRED') { setUrlToken(''); renderTokenForm({ note: 'Paste a credential token or verification link to verify it.' }); return; }
      renderError(err.message || 'The verifier could not be reached. Check that the server is running and try again.');
    }
  }

  /* --------------------------------- key info ------------------------------ */
  async function loadMeta() {
    try {
      const [inst, key] = await Promise.all([
        DS.api('/api/public/institution').catch(() => null),
        DS.api('/api/id/public-key').catch(() => null),
      ]);
      if (inst && inst.name) {
        $('vInst').textContent = `${inst.name}${inst.city ? ` · ${inst.city}` : ''}`;
        document.title = `Verify Credential · ${inst.name}`;
      }
      if (key) {
        $('vKeyKid').textContent = key.kid || '—';
        $('vKeyFp').textContent = key.fingerprint || '—';
        $('vKeyStatus').textContent = `Ed25519 · kid ${key.kid || '—'}`;
      } else {
        $('vKeyKid').textContent = 'unavailable';
        $('vKeyFp').textContent = 'unavailable';
      }
    } catch (_) { /* non-critical */ }
  }

  /* ---------------------------------- boot --------------------------------- */
  const initial = getToken();
  loadMeta();
  if (initial) await runVerify(initial);
  else renderTokenForm();
})();
