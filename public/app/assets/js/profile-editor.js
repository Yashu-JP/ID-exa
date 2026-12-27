/* Shared rich Profile Editor with document/image auto-fill & section filters */
(function () {
  'use strict';

  const DEPTS = [
    ['CSE', 'Computer Science & Engineering'],
    ['ECE', 'Electronics & Communication Engineering'],
    ['EEE', 'Electrical & Electronics Engineering'],
    ['ME', 'Mechanical Engineering'],
    ['CIVIL', 'Civil Engineering'],
    ['IT', 'Information Technology'],
  ];
  const YEARS = ['First Year', 'Second Year', 'Third Year', 'Fourth Year'];
  const SEMESTERS = ['Semester I', 'Semester II', 'Semester III', 'Semester IV', 'Semester V', 'Semester VI', 'Semester VII', 'Semester VIII'];
  const BLOOD_GROUPS = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const GENDERS = ['', 'Female', 'Male', 'Non-binary', 'Prefer not to say'];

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

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.onload = () => {
        const s = String(reader.result || '');
        const idx = s.indexOf(',');
        resolve(idx >= 0 ? s.slice(idx + 1) : s);
      };
      reader.readAsDataURL(file);
    });
  }

  DS.openEditProfile = function ({ profile, onSaved } = {}) {
    const p = profile || {};
    let photoChanged = false;
    let pendingPhoto = p.photo || null;
    let activeFilter = 'all';

    const deptCodeVal = p.department_code || '';
    const hasKnownDept = DEPTS.some(([c]) => c === deptCodeVal);

    const modal = DS.modal({
      title: 'Edit profile',
      subtitle: 'Auto-fill from a document photo or enter every detail manually',
      body: `
        <form id="richProfileForm" class="stack" style="gap:12px" novalidate>
          <!-- Document / Photo Auto-fill Bar -->
          <div class="pf-autofill" id="pfAutofill">
            <div class="pf-autofill-head">
              <span class="bubble indigo sm">${DS.icon('document_scanner', 'fill')}</span>
              <div class="grow" style="min-width:0">
                <div class="small strong">Auto-fill from ID card, marksheet or document</div>
                <div class="tiny muted">Upload a photo or PDF — we extract college, roll no., name &amp; more.</div>
              </div>
            </div>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="btn primary sm grow" id="pfDocBtn">${DS.icon('upload_file')}Upload document / photo</button>
              <button type="button" class="btn soft sm" id="pfPasteToggle">${DS.icon('content_paste')}Paste text</button>
              <input type="file" id="pfDocFile" accept="image/png,image/jpeg,image/webp,application/pdf" hidden>
            </div>
            <div id="pfPasteBox" hidden style="display:flex;flex-direction:column;gap:6px">
              <textarea class="input" id="pfPasteText" rows="3" placeholder="Paste text from your college ID card, marksheet or receipt…"></textarea>
              <button type="button" class="btn dark sm" id="pfPasteParse">${DS.icon('auto_fix_high')}Extract fields from text</button>
            </div>
            <div class="pf-autofill-msg" id="pfAutofillMsg" hidden></div>
          </div>

          <!-- Category Filter Bar -->
          <div class="pf-filters" id="pfFilters" role="tablist" aria-label="Profile sections">
            <button type="button" class="fchip on" data-pf="all" aria-selected="true">All fields</button>
            <button type="button" class="fchip" data-pf="personal" aria-selected="false">Personal</button>
            <button type="button" class="fchip" data-pf="academic" aria-selected="false">Academic</button>
            <button type="button" class="fchip" data-pf="contact" aria-selected="false">Contact</button>
            <button type="button" class="fchip" data-pf="ids" aria-selected="false">IDs</button>
          </div>

          <!-- PERSONAL -->
          <div class="pf-section stack" data-section="personal" style="gap:10px">
            <div class="pf-sec-title">${DS.icon('person', 'sm')}Personal details</div>
            <div class="avatar-editor">
              <span class="avatar lg" id="epAvatar">${p.photo ? `<img src="${DS.esc(p.photo)}" alt="">` : DS.esc(p.initials || DS.initials(p.name))}</span>
              <div class="grow stack" style="gap:6px">
                <div class="row" style="gap:6px;flex-wrap:wrap">
                  <button type="button" class="btn outline sm" id="epChoose">${DS.icon('photo_camera')}Choose photo</button>
                  <button type="button" class="btn ghost sm" id="epRemove" ${p.photo ? '' : 'hidden'}>${DS.icon('delete')}Remove</button>
                </div>
                <div class="hint">JPG, PNG or WebP (resized to 480px).</div>
                <input type="file" id="epFile" accept="image/png,image/jpeg,image/webp" hidden>
              </div>
            </div>
            <div class="field" style="margin:0">
              <label for="epName">Full name</label>
              <input class="input" id="epName" data-field="name" maxlength="60" value="${DS.esc(p.name || '')}" autocomplete="name" placeholder="Enter your full name">
            </div>
            <div class="form-grid">
              <div class="field" style="margin:0">
                <label for="epDob">Date of birth</label>
                <input class="input" id="epDob" data-field="dob" maxlength="24" value="${DS.esc(p.dob || '')}" placeholder="DD/MM/YYYY">
              </div>
              <div class="field" style="margin:0">
                <label for="epGender">Gender</label>
                <select class="select" id="epGender" data-field="gender">
                  ${GENDERS.map((g) => `<option value="${DS.esc(g)}" ${g === (p.gender || '') ? 'selected' : ''}>${g || 'Select…'}</option>`).join('')}
                </select>
              </div>
              <div class="field" style="margin:0">
                <label for="epBlood">Blood group</label>
                <select class="select" id="epBlood" data-field="blood_group">
                  ${BLOOD_GROUPS.map((bg) => `<option value="${DS.esc(bg)}" ${bg === (p.blood_group || '') ? 'selected' : ''}>${bg || 'Select…'}</option>`).join('')}
                </select>
              </div>
              <div class="field" style="margin:0">
                <label for="epIssued">Issued on</label>
                <input class="input" id="epIssued" data-field="issued_on" maxlength="30" value="${DS.esc(p.issued_on || '')}" placeholder="e.g. 27 Dec 2026">
              </div>
            </div>
            <div class="field" style="margin:0">
              <label for="epBio">Bio / short note</label>
              <textarea class="input" id="epBio" data-field="bio" rows="2" maxlength="240" placeholder="Optional note, club, or specialization">${DS.esc(p.bio || '')}</textarea>
            </div>
          </div>

          <!-- ACADEMIC -->
          <div class="pf-section stack" data-section="academic" style="gap:10px">
            <div class="pf-sec-title">${DS.icon('school', 'sm')}Academic details</div>
            <div class="field" style="margin:0">
              <label for="epInst">College / Institution name</label>
              <input class="input" id="epInst" data-field="institution" maxlength="100" value="${DS.esc(p.institution || '')}" placeholder="e.g. Aurora Institute of Technology">
            </div>
            <div class="form-grid">
              <div class="field" style="margin:0">
                <label for="epRoll">Roll number / USN</label>
                <input class="input" id="epRoll" data-field="roll_number" maxlength="24" value="${DS.esc(p.roll_number || '')}" placeholder="e.g. STU002" style="text-transform:uppercase;font-family:var(--font-mono)">
              </div>
              <div class="field" style="margin:0">
                <label for="epDegree">Degree / Programme</label>
                <input class="input" id="epDegree" data-field="degree" maxlength="40" value="${DS.esc(p.degree || '')}" placeholder="e.g. B.Tech">
              </div>
              <div class="field" style="margin:0">
                <label for="epDept">Department</label>
                <select class="select" id="epDept" data-field="department_code">
                  <option value="">Select…</option>
                  ${DEPTS.map(([code, label]) => `<option value="${code}" ${code === deptCodeVal ? 'selected' : ''}>${code} — ${label}</option>`).join('')}
                  ${!hasKnownDept && deptCodeVal ? `<option value="${DS.esc(deptCodeVal)}" selected>${DS.esc(deptCodeVal)}</option>` : ''}
                </select>
              </div>
              <div class="field" style="margin:0">
                <label for="epDeptName">Department full name</label>
                <input class="input" id="epDeptName" data-field="department_name" maxlength="80" value="${DS.esc(p.department_name || '')}" placeholder="e.g. Computer Science">
              </div>
              <div class="field" style="margin:0">
                <label for="epYear">Year</label>
                <select class="select" id="epYear" data-field="year">
                  <option value="">Select…</option>
                  ${YEARS.map((y) => `<option value="${y}" ${y === (p.year || '') ? 'selected' : ''}>${y}</option>`).join('')}
                </select>
              </div>
              <div class="field" style="margin:0">
                <label for="epSem">Semester</label>
                <select class="select" id="epSem" data-field="semester">
                  <option value="">Select…</option>
                  ${SEMESTERS.map((s) => `<option value="${s}" ${s === (p.semester || '') ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
              </div>
              <div class="field" style="margin:0">
                <label for="epMentor">Mentor / Advisor</label>
                <input class="input" id="epMentor" data-field="mentor" maxlength="60" value="${DS.esc(p.mentor || '')}" placeholder="e.g. Dr. R. Iyer">
              </div>
              <div class="field" style="margin:0">
                <label for="epValid">ID valid till</label>
                <input class="input" id="epValid" data-field="valid_till" maxlength="30" value="${DS.esc(p.valid_till || '')}" placeholder="e.g. 31 May 2028">
              </div>
            </div>
          </div>

          <!-- CONTACT -->
          <div class="pf-section stack" data-section="contact" style="gap:10px">
            <div class="pf-sec-title">${DS.icon('contact_phone', 'sm')}Contact &amp; emergency</div>
            <div class="form-grid">
              <div class="field span-2" style="margin:0">
                <label for="epEmail">Email address</label>
                <input class="input" id="epEmail" data-field="email" type="email" value="${DS.esc(p.email || '')}" autocomplete="email">
              </div>
              <div class="field span-2" style="margin:0">
                <label for="epPhone">Phone number</label>
                <input class="input" id="epPhone" data-field="phone" type="tel" value="${DS.esc(p.phone || '')}" autocomplete="tel" placeholder="+91 98765 43210">
              </div>
              <div class="field span-2" style="margin:0">
                <label for="epAddress">Residential address</label>
                <textarea class="input" id="epAddress" data-field="address" rows="2" maxlength="220" placeholder="House / Hostel, Street, City, PIN">${DS.esc(p.address || '')}</textarea>
              </div>
              <div class="field" style="margin:0">
                <label for="epGuardName">Guardian / Emergency name</label>
                <input class="input" id="epGuardName" data-field="guardian_name" maxlength="60" value="${DS.esc(p.guardian_name || '')}" placeholder="Parent or guardian">
              </div>
              <div class="field" style="margin:0">
                <label for="epGuardPhone">Emergency phone</label>
                <input class="input" id="epGuardPhone" data-field="guardian_phone" type="tel" maxlength="24" value="${DS.esc(p.guardian_phone || '')}" placeholder="+91 98765 43210">
              </div>
            </div>
          </div>

          <!-- IDs -->
          <div class="pf-section stack" data-section="ids" style="gap:10px">
            <div class="pf-sec-title">${DS.icon('fingerprint', 'sm')}Government / Academic IDs</div>
            <div class="field" style="margin:0">
              <label for="epApaar">APAAR / ABC ID <span class="hint">12 digits · encrypted at rest</span></label>
              <input class="input" id="epApaar" data-field="apaar_id" inputmode="numeric" maxlength="14" value="${DS.esc((p.apaar && p.apaar.full) ? p.apaar.full : '')}" placeholder="1234-5678-9012" style="font-family:var(--font-mono)">
              <div class="hint">Stored with AES-256-GCM encryption and always masked to verifiers.</div>
            </div>
          </div>

          <div class="modal-error" id="epError" hidden></div>
        </form>`,
      footer: `<button type="button" class="btn ghost grow" data-close>Cancel</button><button type="submit" form="richProfileForm" class="btn primary grow" id="epSave">${DS.icon('save')}Save profile</button>`,
      onOpen(sheet) {
        const errBox = sheet.querySelector('#epError');
        const showErr = (msg) => { errBox.hidden = !msg; errBox.innerHTML = msg ? `${DS.icon('error')}<span>${DS.esc(msg)}</span>` : ''; };

        // Inject lightweight scoped styles once
        if (!document.getElementById('pfEditorStyles')) {
          const st = document.createElement('style');
          st.id = 'pfEditorStyles';
          st.textContent = `
            .pf-autofill{padding:12px;border-radius:15px;background:var(--well);border:1px dashed var(--line-strong,var(--line));display:flex;flex-direction:column;gap:9px}
            .pf-autofill-head{display:flex;align-items:center;gap:10px}
            .pf-autofill-msg{font-size:12px;line-height:1.4;padding:8px 10px;border-radius:10px;background:var(--mint-soft);color:var(--mint-ink)}
            .pf-autofill-msg.warn{background:var(--amber-soft);color:var(--amber-ink)}
            .pf-filters{display:flex;gap:6px;flex-wrap:nowrap;overflow-x:auto;padding-bottom:2px}
            .pf-sec-title{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-2);padding-top:2px;border-top:1px solid var(--line)}
            .pf-filled{border-color:var(--mint)!important;box-shadow:0 0 0 2px rgba(52,211,153,.22)!important;transition:box-shadow .25s ease,border-color .25s ease}
          `;
          document.head.appendChild(st);
        }

        // Section filter tabs
        const applyFilter = (f) => {
          activeFilter = f;
          sheet.querySelectorAll('#pfFilters [data-pf]').forEach((b) => {
            const on = b.dataset.pf === f;
            b.classList.toggle('on', on);
            b.setAttribute('aria-selected', String(on));
          });
          sheet.querySelectorAll('.pf-section').forEach((sec) => {
            sec.hidden = f !== 'all' && sec.dataset.section !== f;
          });
        };
        sheet.querySelector('#pfFilters').addEventListener('click', (e) => {
          const b = e.target.closest('[data-pf]');
          if (b) applyFilter(b.dataset.pf);
        });

        // Auto-sync department full name when dropdown changes
        sheet.querySelector('#epDept').addEventListener('change', (e) => {
          const hit = DEPTS.find(([c]) => c === e.target.value);
          if (hit) sheet.querySelector('#epDeptName').value = hit[1];
        });

        // Avatar photo handling
        const fileInput = sheet.querySelector('#epFile');
        const refreshAvatar = () => {
          sheet.querySelector('#epAvatar').innerHTML = pendingPhoto
            ? `<img src="${DS.esc(pendingPhoto)}" alt="">`
            : DS.esc(DS.initials(sheet.querySelector('#epName').value || p.name));
          sheet.querySelector('#epRemove').hidden = !pendingPhoto;
        };
        sheet.querySelector('#epName').addEventListener('input', () => { if (!pendingPhoto) refreshAvatar(); });
        sheet.querySelector('#epChoose').addEventListener('click', () => fileInput.click());
        sheet.querySelector('#epRemove').addEventListener('click', () => { pendingPhoto = null; photoChanged = true; fileInput.value = ''; refreshAvatar(); });
        fileInput.addEventListener('change', async () => {
          const f = fileInput.files && fileInput.files[0];
          if (!f) return;
          if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { showErr('Choose a PNG, JPG or WebP image.'); fileInput.value = ''; return; }
          if (f.size > 6 * 1024 * 1024) { showErr('That photo is larger than 6 MB. Pick a smaller image.'); fileInput.value = ''; return; }
          try { pendingPhoto = await compressImage(f); photoChanged = true; showErr(''); refreshAvatar(); }
          catch (err) { showErr(err.message); }
        });

        // Document auto-fill handling
        const docBtn = sheet.querySelector('#pfDocBtn');
        const docFile = sheet.querySelector('#pfDocFile');
        const afMsg = sheet.querySelector('#pfAutofillMsg');
        const pasteToggle = sheet.querySelector('#pfPasteToggle');
        const pasteBox = sheet.querySelector('#pfPasteBox');
        const pasteParse = sheet.querySelector('#pfPasteParse');

        const showAfMsg = (text, tone = 'ok') => {
          afMsg.hidden = false;
          afMsg.className = `pf-autofill-msg${tone === 'warn' ? ' warn' : ''}`;
          afMsg.textContent = text;
        };

        const applyExtracted = (extracted) => {
          let count = 0;
          for (const [key, val] of Object.entries(extracted || {})) {
            if (!val) continue;
            const el = sheet.querySelector(`[data-field="${key}"]`);
            if (!el) continue;
            if (el.tagName === 'SELECT') {
              const target = String(val).trim();
              let opt = [...el.options].find((o) => o.value.toLowerCase() === target.toLowerCase());
              if (!opt) {
                const newOpt = document.createElement('option');
                newOpt.value = target;
                newOpt.textContent = target;
                el.appendChild(newOpt);
              }
              el.value = opt ? opt.value : target;
            } else {
              el.value = String(val);
            }
            el.classList.add('pf-filled');
            setTimeout(() => el.classList.remove('pf-filled'), 3200);
            count++;
          }
          if (count > 0 && activeFilter !== 'all') applyFilter('all');
          return count;
        };

        pasteToggle.addEventListener('click', () => {
          pasteBox.hidden = !pasteBox.hidden;
          pasteBox.style.display = pasteBox.hidden ? 'none' : 'flex';
          if (!pasteBox.hidden) sheet.querySelector('#pfPasteText').focus();
        });

        pasteParse.addEventListener('click', async () => {
          const ocrText = sheet.querySelector('#pfPasteText').value.trim();
          if (!ocrText) { showAfMsg('Paste some text from your document first.', 'warn'); return; }
          DS.setBusy(pasteParse, true);
          try {
            const res = await DS.api('/api/students/me/extract-profile', { method: 'POST', body: { name: 'pasted-text.txt', ocrText } });
            const filled = applyExtracted(res.extracted);
            showAfMsg(res.message || `Filled ${filled} fields.`, filled > 0 ? 'ok' : 'warn');
            if (filled > 0) DS.toast(`Auto-filled ${filled} profile ${filled === 1 ? 'field' : 'fields'}`, 'success', 'auto_fix_high');
          } catch (err) { showAfMsg(err.message, 'warn'); }
          finally { DS.setBusy(pasteParse, false); }
        });

        docBtn.addEventListener('click', () => docFile.click());
        docFile.addEventListener('change', async () => {
          const f = docFile.files && docFile.files[0];
          if (!f) return;
          if (f.size > 6 * 1024 * 1024) { showAfMsg('File must be 6 MB or smaller.', 'warn'); docFile.value = ''; return; }
          DS.setBusy(docBtn, true);
          showAfMsg(`Scanning ${f.name} for profile details…`, 'ok');
          try {
            const dataBase64 = await readBase64(f);
            const res = await DS.api('/api/students/me/extract-profile', {
              method: 'POST',
              body: { name: f.name, mime: f.type || '', dataBase64 },
            });
            const filled = applyExtracted(res.extracted);
            showAfMsg(res.message, filled > 0 ? 'ok' : 'warn');
            if (filled > 0) DS.toast(`Auto-filled ${filled} profile ${filled === 1 ? 'field' : 'fields'}`, 'success', 'document_scanner');
          } catch (err) {
            showAfMsg(err.message || 'Could not scan that document.', 'warn');
          } finally {
            DS.setBusy(docBtn, false);
            docFile.value = '';
          }
        });

        // Submit handler
        sheet.querySelector('#richProfileForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          showErr('');
          const val = (id) => sheet.querySelector(id).value.trim();
          const name = val('#epName');
          if (name.length < 2) { showErr('Full name must be at least 2 characters.'); applyFilter('personal'); sheet.querySelector('#epName').focus(); return; }
          const payload = {
            name,
            dob: val('#epDob'),
            gender: val('#epGender'),
            blood_group: val('#epBlood'),
            issued_on: val('#epIssued'),
            bio: val('#epBio'),
            institution: val('#epInst'),
            roll_number: val('#epRoll').toUpperCase(),
            degree: val('#epDegree'),
            department_code: val('#epDept').toUpperCase(),
            department_name: val('#epDeptName'),
            year: val('#epYear'),
            semester: val('#epSem'),
            mentor: val('#epMentor'),
            valid_till: val('#epValid'),
            email: val('#epEmail'),
            phone: val('#epPhone'),
            address: val('#epAddress'),
            guardian_name: val('#epGuardName'),
            guardian_phone: val('#epGuardPhone'),
          };
          const apaarRaw = val('#epApaar');
          if (apaarRaw) payload.apaar_id = apaarRaw;
          if (photoChanged) payload.photo = pendingPhoto;

          const saveBtn = sheet.querySelector('#epSave');
          DS.setBusy(saveBtn, true);
          try {
            const data = await DS.api('/api/students/me', { method: 'PUT', body: payload });
            DS.closeModal();
            DS.toast('Profile saved', 'success', 'task_alt');
            if (typeof onSaved === 'function') onSaved(data);
          } catch (err) {
            DS.setBusy(saveBtn, false);
            showErr(err.message || 'Could not save your profile.');
          }
        });
      },
    });
    return modal;
  };
})();
