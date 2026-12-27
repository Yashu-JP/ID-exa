/* Document Vault — readiness, APAAR (simulated DigiLocker), uploads, signed downloads */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['student']);
  DS.mountChrome(user, { active: 'documents' });

  const MAX_FILE = 6 * 1024 * 1024;
  const MAX_FILES = 6;
  const EXT_OK = ['pdf', 'png', 'jpg', 'jpeg'];
  const CAT_ICON = {
    passport_photo: 'photo_camera', admission_receipt: 'receipt_long', marksheet_tc: 'school',
    govt_id_apaar: 'fingerprint', signature: 'draw', blood_medical: 'bloodtype', other: 'description',
  };

  let state = null;          // { documents, categories, readiness, apaar }
  let queue = [];            // [{ id, file, category, status, progress, error }]
  let revealed = false;
  let uploading = false;
  let qseq = 0;
  let payload = null;        // last download grant, for the demo of signed URLs

  const catMeta = (id) => (state?.categories || []).find((c) => c.id === id) || { id, label: id, short: id, icon: 'description' };
  const iconFor = (id) => CAT_ICON[id] || catMeta(id).icon || 'description';

  /* ------------------------------- hero -------------------------------- */
  function renderHero() {
    const r = state.readiness;
    const pct = r.total ? Math.round((r.have / r.total) * 100) : 0;
    $('vaultHero').innerHTML = `
      <div class="card ink ready-hero">
        <div class="ready-top">
          <div>
            <div class="label">Vault readiness</div>
            <div class="ready-count">${r.have}<small> / ${r.total} essentials</small></div>
          </div>
          <span class="tag glass">${DS.icon(pct === 100 ? 'verified' : 'pending', 'sm fill')}${pct === 100 ? 'Complete' : `${pct}% ready`}</span>
        </div>
        <div class="ready-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Vault readiness"><span style="width:${pct}%"></span></div>
        <div class="ready-items">
          ${r.essentials.map((e) => `
            <div class="ready-item ${e.have ? 'have' : 'miss'}" title="${DS.esc(e.label)}">
              ${DS.icon(e.have ? 'check_circle' : (e.icon || iconFor(e.id)), 'fill')}
              <span>${DS.esc(e.short || e.label)}</span>
            </div>`).join('')}
        </div>
        <div class="section-sub" style="margin-top:11px;color:rgba(220,233,250,.72)">
          ${pct === 100 ? 'All essential documents are verified and linked to your credential.' : `Upload the missing essentials to reach 100% — verifiers see your document status, never the files.`}
        </div>
      </div>`;
  }

  /* ------------------------------- APAAR ------------------------------- */
  function renderApaar() {
    const a = state.apaar;
    const host = $('apaarCard');
    if (!a.linked) {
      host.innerHTML = `
        <div class="apaar-top">
          <span class="bubble amber lg"><span class="icon">fingerprint</span></span>
          <div class="grow">
            <b>APAAR / ABC ID</b>
            <span>Not linked yet · automated consent via DigiLocker (simulated)</span>
          </div>
          <span class="tag amber">${DS.icon('link_off', 'sm')}Locked</span>
        </div>
        <div class="apaar-number locked">
          <span class="masked">XXXX-XXXX-XXXX</span>
          <span class="tag">${DS.icon('lock', 'sm')}Encrypted</span>
        </div>
        <div class="apaar-consent">
          <label class="check" for="apaarConsent">
            <input type="checkbox" id="apaarConsent">
            <span>I consent to fetch my APAAR ID and latest academic record from DigiLocker. <b>No data leaves this machine</b> — the DigiLocker flow is simulated.</span>
          </label>
        </div>
        <button type="button" class="btn primary w-full" id="linkApaarBtn">${DS.icon('verified_user')}Link APAAR via DigiLocker (simulated)</button>`;
      host.querySelector('#linkApaarBtn').addEventListener('click', linkApaar);
      return;
    }
    host.innerHTML = `
      <div class="apaar-top">
        <span class="bubble amber lg"><span class="icon">fingerprint</span></span>
        <div class="grow">
          <b>APAAR / ABC ID</b>
          <span>${DS.esc(a.provider || 'DigiLocker')}${a.lastSyncedAt ? ` · synced ${DS.timeAgo(a.lastSyncedAt)}` : ''}</span>
        </div>
        <span class="tag mint">${DS.icon('verified', 'sm fill')}Linked</span>
      </div>
      <div class="apaar-number" id="apaarNumber">
        <span class="masked" id="apaarValue">${DS.esc(revealed ? a.full : a.masked)}</span>
        <span class="inline-actions">
          <button type="button" class="icon-btn" id="revealBtn" aria-label="${revealed ? 'Hide APAAR number' : 'Reveal full APAAR number'}" title="${revealed ? 'Hide' : 'Reveal'}">${DS.icon(revealed ? 'visibility_off' : 'visibility')}</button>
          <button type="button" class="icon-btn" id="copyBtn" aria-label="Copy APAAR number" title="Copy">${DS.icon('content_copy')}</button>
        </span>
      </div>
      <div class="apaar-meta">
        <span class="tag">${DS.icon('lock', 'sm')}AES-256-GCM at rest</span>
        <span class="tag">${DS.icon('mask', 'sm')}Masked in certificates &amp; logs</span>
        <span class="tag amber">${DS.icon('science', 'sm')}Simulated DigiLocker</span>
      </div>
      <div class="section-sub" style="margin:0">
        ${revealed ? 'Full number visible — only you can reveal this in your vault. It is never sent in QR tokens or shown to faculty, canteen staff or verifiers.' : 'The full number stays hidden until you press the eye. Verifiers and faculty only ever see the masked form.'}
      </div>`;

    host.querySelector('#revealBtn').addEventListener('click', () => { revealed = !revealed; renderApaar(); });
    host.querySelector('#copyBtn').addEventListener('click', async () => {
      const text = revealed ? a.full : a.masked;
      try {
        if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
        else {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
        }
        DS.toast(revealed ? 'APAAR number copied' : 'Masked APAAR copied', 'success', 'content_copy');
      } catch (_) { DS.toast('Could not access the clipboard — copy manually.', 'warn'); }
    });
  }

  async function linkApaar(e) {
    const btn = e.currentTarget;
    const consent = $('apaarConsent');
    if (!consent || !consent.checked) {
      DS.toast('Tick the consent box to continue — explicit consent is required.', 'warn', 'info');
      consent?.focus();
      return;
    }
    DS.setBusy(btn, true);
    try {
      const res = await DS.api('/api/apaar/link', { method: 'POST', body: { consent: true } });
      state = { documents: res.documents, categories: res.categories, readiness: res.readiness, apaar: res.apaar };
      revealed = false;
      renderAll();
      DS.toast(res.alreadyLinked ? 'APAAR is already linked' : 'APAAR linked via DigiLocker (simulated)', 'success', 'verified_user');
      DS.refreshUnread();
    } catch (err) {
      DS.toast(err.message, 'danger');
      DS.setBusy(btn, false);
    }
  }

  /* ----------------------------- documents ----------------------------- */
  function renderDocs() {
    const docs = state.documents;
    $('docCount').innerHTML = `${DS.icon('folder', 'sm')}${docs.length} ${docs.length === 1 ? 'file' : 'files'}`;
    const host = $('docList');
    if (!docs.length) {
      host.innerHTML = DS.emptyState({ icon: 'folder_off', tone: 'amber', title: 'Your vault is empty', text: 'Upload your first document above — it will be verified and linked instantly.' });
      return;
    }
    const order = state.categories.map((c) => c.id);
    const sorted = docs.slice().sort((a, b) => {
      const d = order.indexOf(a.category) - order.indexOf(b.category);
      return d !== 0 ? d : (b.uploadedAt || 0) - (a.uploadedAt || 0);
    });
    host.innerHTML = sorted.map((d) => `
      <div class="tile doc-tile" data-id="${DS.esc(d.id)}">
        <span class="bubble doc-icon ${DS.esc(d.category)}"><span class="icon">${DS.esc(iconFor(d.category))}</span></span>
        <div class="grow" style="min-width:0">
          <div class="doc-name">${DS.esc(d.name)}</div>
          <div class="doc-meta">${DS.esc(d.category_label || catMeta(d.category).label)} · ${DS.fmtBytes(d.size)} · ${DS.fmtDate(d.uploadedAt)}</div>
          <div class="doc-meta" style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap">
            <span class="tag ${d.status === 'verified' ? 'mint' : 'amber'}" style="font-size:9.5px;padding:2px 6px">${DS.icon(d.status === 'verified' ? 'verified' : 'hourglass_top', 'sm')}${DS.esc((d.status || 'verified').replace(/^\w/, (c) => c.toUpperCase()))}</span>
            <span class="tag" style="font-size:9.5px;padding:2px 6px">${DS.icon(d.source === 'digilocker' ? 'cloud' : 'upload', 'sm')}${d.source === 'digilocker' ? 'DigiLocker' : 'Uploaded'}</span>
          </div>
        </div>
        <div class="doc-actions">
          <button type="button" data-act="download" aria-label="Download ${DS.esc(d.name)}" title="Get a signed 2-minute download link">${DS.icon('download')}</button>
          <button type="button" data-act="delete" class="del" aria-label="Delete ${DS.esc(d.name)}" title="Remove from vault">${DS.icon('delete')}</button>
        </div>
      </div>`).join('');
  }

  $('docList').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const tile = btn.closest('.tile');
    const id = tile?.dataset.id;
    const doc = state.documents.find((d) => d.id === id);
    if (!doc) return;
    if (btn.dataset.act === 'download') await downloadDoc(doc, btn);
    else if (btn.dataset.act === 'delete') await deleteDoc(doc);
  });

  async function downloadDoc(doc, btn) {
    DS.setBusy(btn, true);
    try {
      const grant = await DS.api(`/api/documents/${encodeURIComponent(doc.id)}/download`, { method: 'POST', body: {} });
      payload = grant;
      DS.toast(`Signed link issued for “${doc.name}” — expires in ${grant.expiresIn}s`, 'success', 'link');
      // The grant is a same-origin URL; open it in a new tab (the file streams inline for PDFs/images).
      const w = window.open(grant.url, '_blank');
      if (w) { try { w.opener = null; } catch (_) { /* ignore */ } }
      else DS.toast('Pop-up blocked — allow pop-ups or open the link from the toast.', 'warn');
    } catch (err) {
      DS.toast(err.message, 'danger');
    } finally {
      DS.setBusy(btn, false);
    }
  }

  async function deleteDoc(doc) {
    const ok = await DS.confirm({
      title: 'Remove this document?',
      message: `“${doc.name}” will be permanently deleted from your vault. Attendance sync and active verifications will no longer see it.`,
      confirmLabel: 'Remove document', tone: 'danger', icon: 'delete',
    });
    if (!ok) return;
    try {
      const res = await DS.api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      state = { documents: res.documents, categories: res.categories, readiness: res.readiness, apaar: res.apaar };
      renderHero(); renderDocs(); renderQueue();
      DS.toast('Document removed from the vault', 'success', 'delete');
    } catch (err) { DS.toast(err.message, 'danger'); }
  }

  /* ------------------------------- uploads ------------------------------ */
  function renderCategoryOptions() {
    $('upCategory').innerHTML = state.categories.map((c) => `<option value="${DS.esc(c.id)}">${DS.esc(c.label)}${c.essential ? ' · essential' : ''}</option>`).join('');
  }

  const IMAGE_ONLY_CATS = ['passport_photo', 'signature'];
  const DOC_CONTENT_HINTS = [
    { label: 'a resume / CV', re: /(^|[^a-z])(resume|cv|curriculum|biodata|bio[-_ ]?data|cover[-_ ]?letter|portfolio)([^a-z]|$)/i, allowedCats: ['other'] },
    { label: 'a marksheet / transfer certificate', re: /(^|[^a-z])(marksheet|mark[-_ ]?sheet|transcript|grade[-_ ]?sheet|transfer[-_ ]?cert|tc[-_ ]?cert)([^a-z]|$)/i, allowedCats: ['marksheet_tc', 'other'] },
    { label: 'a fee receipt / invoice', re: /(^|[^a-z])(receipt|invoice|challan|fee[-_ ]?receipt|tuition[-_ ]?fee)([^a-z]|$)/i, allowedCats: ['admission_receipt', 'other'] },
    { label: 'a government ID / Aadhaar / APAAR document', re: /(^|[^a-z])(aadhaar|aadhar|apaar|pan[-_ ]?card|voter[-_ ]?id|driving[-_ ]?lic|abc[-_ ]?id)([^a-z]|$)/i, allowedCats: ['govt_id_apaar', 'other'] },
    { label: 'a signature specimen', re: /(^|[^a-z])(signature|sig[-_ ]?specimen|autograph)([^a-z]|$)/i, allowedCats: ['signature', 'other'] },
    { label: 'a medical / blood group certificate', re: /(^|[^a-z])(medical|blood[-_ ]?group|health[-_ ]?cert|prescription|fitness[-_ ]?cert)([^a-z]|$)/i, allowedCats: ['blood_medical', 'other'] },
    { label: 'a passport / ID photograph', re: /(^|[^a-z])(passport[-_ ]?photo|id[-_ ]?photo|selfie|headshot|portrait|profile[-_ ]?pic)([^a-z]|$)/i, allowedCats: ['passport_photo', 'other'] },
  ];

  function checkCategoryMatch(fileName, category, ext) {
    const label = catMeta(category).label || category;
    if (IMAGE_ONLY_CATS.includes(category) && ext === 'pdf') {
      return `${fileName}: ${label} must be an image (JPG or PNG), not a PDF. Please upload a valid photo/image.`;
    }
    for (const h of DOC_CONTENT_HINTS) {
      if (h.re.test(fileName) && !h.allowedCats.includes(category)) {
        return `${fileName}: looks like ${h.label}, not ${label}. Please upload the correct document for "${label}".`;
      }
    }
    return null;
  }

  function addFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    const active = queue.filter((q) => q.status !== 'failed').length;
    const selectedCat = $('upCategory').value || 'other';
    let added = 0;
    for (const file of incoming) {
      if (active + added >= MAX_FILES) { DS.toast(`Up to ${MAX_FILES} documents can be queued at a time.`, 'warn'); break; }
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!EXT_OK.includes(ext)) { DS.toast(`${file.name}: only PDF, PNG or JPG files are allowed.`, 'danger'); continue; }
      if (file.size === 0) { DS.toast(`${file.name}: the file is empty.`, 'danger'); continue; }
      if (file.size > MAX_FILE) { DS.toast(`${file.name}: files must be 6 MB or smaller.`, 'danger'); continue; }
      const mismatch = checkCategoryMatch(file.name, selectedCat, ext);
      if (mismatch) { DS.toast(mismatch, 'danger', 'block'); continue; }
      if (queue.some((q) => q.file.name === file.name && q.file.size === file.size && q.status !== 'failed' && q.status !== 'done')) continue;
      queue.push({ id: `q_${++qseq}`, file, category: selectedCat, status: 'queued', progress: 0, error: null });
      added += 1;
    }
    renderQueue();
  }

  function renderQueue() {
    const wrap = $('queueWrap');
    if (!queue.length) { wrap.hidden = true; $('queueList').innerHTML = ''; return; }
    wrap.hidden = false;
    const pending = queue.filter((q) => q.status === 'queued' || q.status === 'uploading').length;
    $('queueList').innerHTML = queue.map((q) => {
      const ext = (q.file.name.split('.').pop() || '').toUpperCase();
      const statusIcon = q.status === 'done' ? 'check_circle' : q.status === 'failed' ? 'error' : 'description';
      return `
        <div class="q-item ${q.status}" data-qid="${q.id}">
          <div class="q-item-top">
            ${DS.icon(statusIcon, q.status === 'done' ? 'fill' : '')}
            <span class="fname">${DS.esc(q.file.name)}</span>
            <span class="fsize">${ext} · ${DS.fmtBytes(q.file.size)}</span>
            ${q.status === 'queued' || q.status === 'failed' ? `<button type="button" class="rm" data-rm="${q.id}" aria-label="Remove ${DS.esc(q.file.name)} from queue">${DS.icon('close')}</button>` : ''}
          </div>
          ${q.status === 'queued' || q.status === 'failed' ? `
            <div style="display:flex;gap:6px;align-items:center">
              <select class="select mini-select" data-cat="${q.id}" aria-label="Category for ${DS.esc(q.file.name)}" ${q.status === 'failed' ? 'disabled' : ''}>
                ${state.categories.map((c) => `<option value="${DS.esc(c.id)}" ${c.id === q.category ? 'selected' : ''}>${DS.esc(c.label)}</option>`).join('')}
              </select>
            </div>` : ''}
          ${q.error ? `<div class="modal-error">${DS.icon('error')}<span>${DS.esc(q.error)}</span></div>` : ''}
          <div class="bar"><span style="width:${Math.round(q.progress)}%"></span></div>
        </div>`;
    }).join('');
    const btn = $('uploadBtn');
    if (btn) {
      DS.setBusy(btn, uploading || pending === 0);
      btn.innerHTML = uploading ? `${DS.icon('progress_activity')}Uploading…` : `${DS.icon('cloud_upload')}Upload ${pending || ''} to vault`.replace(/\s+/g, ' ');
    }
  }

  $('queueList').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    if (!rm || uploading) return;
    queue = queue.filter((q) => q.id !== rm.dataset.rm);
    renderQueue();
  });
  $('queueList').addEventListener('change', (e) => {
    const sel = e.target.closest('[data-cat]');
    if (!sel) return;
    const q = queue.find((x) => x.id === sel.dataset.cat);
    if (q) q.category = sel.value;
  });
  $('clearQueue').addEventListener('click', () => {
    if (uploading) return;
    queue = queue.filter((q) => q.status === 'uploading');
    renderQueue();
  });

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => { const s = String(reader.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
      reader.onerror = () => reject(new Error('Could not read the file.'));
      reader.readAsDataURL(file);
    });
  }

  $('uploadBtn').addEventListener('click', async () => {
    if (uploading) return;
    const batch = queue.filter((q) => q.status === 'queued' || q.status === 'failed');
    if (!batch.length) { DS.toast('Add files to the queue first.', 'warn'); return; }
    if (batch.length > MAX_FILES) { DS.toast(`Upload up to ${MAX_FILES} files at a time.`, 'warn'); return; }
    uploading = true;
    batch.forEach((q) => { q.status = 'uploading'; q.error = null; q.progress = 8; });
    renderQueue();
    const ticker = setInterval(() => {
      batch.forEach((q) => { if (q.status === 'uploading') q.progress = Math.min(92, q.progress + 9); });
      $('queueList').querySelectorAll('.q-item').forEach((el) => {
        const q = queue.find((x) => x.id === el.dataset.qid);
        const bar = el.querySelector('.bar > span');
        if (q && bar) bar.style.width = `${Math.round(q.progress)}%`;
      });
    }, 160);
    try {
      const files = [];
      for (const q of batch) files.push({ name: q.file.name, category: q.category, dataBase64: await readBase64(q.file) });
      const res = await DS.api('/api/documents', { method: 'POST', body: { files } });
      clearInterval(ticker);
      batch.forEach((q) => { q.status = 'done'; q.progress = 100; });
      state = { documents: res.documents, categories: res.categories, readiness: res.readiness, apaar: res.apaar };
      renderHero(); renderDocs(); renderQueue();
      DS.toast(`${res.uploaded.length} ${res.uploaded.length === 1 ? 'document' : 'documents'} uploaded and verified`, 'success', 'task_alt');
      DS.refreshUnread();
      setTimeout(() => { queue = queue.filter((q) => q.status !== 'done'); renderQueue(); }, 1400);
    } catch (err) {
      clearInterval(ticker);
      batch.forEach((q) => { q.status = 'failed'; q.error = err.message; q.progress = 100; });
      DS.toast(err.message, 'danger');
    } finally {
      uploading = false;
      renderQueue();
    }
  });

  /* ----------------------------- dropzone ------------------------------ */
  const dz = $('dropzone');
  const input = $('fileInput');
  dz.addEventListener('click', () => { if (!uploading) input.click(); });
  dz.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !uploading) { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'dragend', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('drag')));
  dz.addEventListener('drop', (e) => { e.preventDefault(); if (!uploading) addFiles(e.dataTransfer?.files); });

  /* ------------------------------- load -------------------------------- */
  function renderAll() {
    renderHero(); renderApaar(); renderDocs(); renderQueue();
  }

  async function load() {
    try {
      state = await DS.api('/api/documents');
      renderCategoryOptions();
      renderAll();
    } catch (err) {
      $('docList').innerHTML = DS.errorCard(err.message, 'retryDocs');
      const retry = $('retryDocs');
      if (retry) retry.addEventListener('click', load);
    }
  }

  await load();
})();
