/* Canteen counter — POS (student lookup, bill, purchase), simulated payment collection, dues board */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['canteen', 'admin']);
  DS.mountChrome(user, { active: location.hash === '#dues' ? 'dues' : 'counter', showNotif: false });

  const PAY_METHODS = ['Cash', 'UPI', 'Card', 'Wallet'];
  const METHOD_SEND = { Cash: 'Cash', UPI: 'UPI', Card: 'Card', Wallet: 'Campus Wallet' };

  let items = [];
  let picked = null;             // { id, name, roll, deptCode, deptName, year, dues }
  let cart = new Map();          // itemId -> qty
  let dues = null;               // { totalOutstanding, count, students, generatedAt }
  let sales = [];                // this session
  let lookupSeq = 0;
  let busy = false;
  let lookupLoaded = false;
  let duesLoaded = false;

  const inr = (n) => DS.fmtMoney(n);
  const itemById = (id) => items.find((i) => i.id === id);
  const cartCount = () => { let n = 0; cart.forEach((q) => { n += q; }); return n; };
  const cartTotal = () => { let t = 0; cart.forEach((q, id) => { const it = itemById(id); if (it) t += it.price * q; }); return Math.round(t * 100) / 100; };

  /* -------------------------------- tabs -------------------------------- */
  function applyTab(tab, { updateHash = true } = {}) {
    const isDues = tab === 'dues';
    $('posTabs').querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    $('counterPanel').hidden = isDues; $('counterPanel').style.display = isDues ? 'none' : 'flex';
    $('duesPanel').hidden = !isDues; $('duesPanel').style.display = isDues ? 'flex' : 'none';
    DS.setDockActive(isDues ? 'dues' : 'counter');
    if (updateHash) history.replaceState(null, '', isDues ? '#dues' : location.pathname + location.search);
    if (isDues && !duesLoaded) { duesLoaded = true; loadDues(); }
  }
  $('posTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) applyTab(b.dataset.tab); });
  window.addEventListener('hashchange', () => applyTab(location.hash === '#dues' ? 'dues' : 'counter', { updateHash: false }));

  /* ------------------------------ student pick --------------------------- */
  const pickList = $('pickList');
  const searchEl = $('studentSearch');

  function pickRowHTML(r) {
    const owes = Number(r.dues || 0) > 0.001;
    return `
      <button type="button" class="pick-row" data-pick="${DS.esc(r.id)}">
        <span class="avatar">${DS.esc(DS.initials(r.name))}</span>
        <span class="grow" style="min-width:0">
          <b>${DS.esc(r.name)}</b>
          <span>${DS.esc(r.roll)} · ${DS.esc(r.deptCode)} · ${DS.esc(r.year)}</span>
        </span>
        <span class="tag ${owes ? 'amber' : 'mint'}" style="flex-shrink:0">${owes ? `${inr(r.dues)} due` : 'No dues'}</span>
      </button>`;
  }

  async function runLookup(q) {
    const seq = ++lookupSeq;
    if (!pickList.children.length) pickList.innerHTML = DS.skeletonList(3, 52);
    try {
      const data = await DS.api(`/api/students/lookup?q=${encodeURIComponent(q || '')}`);
      if (seq !== lookupSeq) return;
      const rows = data.results || [];
      pickList.dataset.rows = JSON.stringify(rows);
      if (!rows.length) {
        pickList.innerHTML = DS.emptyState({ icon: 'person_search', tone: 'rose', title: 'No students found', text: 'Try part of a name, a roll number or a department code.' });
        return;
      }
      pickList.innerHTML = rows.map(pickRowHTML).join('');
    } catch (err) {
      if (seq !== lookupSeq) return;
      pickList.innerHTML = DS.errorCard(err.message, 'retryPick');
      const retry = $('retryPick');
      if (retry) retry.addEventListener('click', () => runLookup(searchEl.value.trim()));
    }
  }

  const debouncedLookup = DS.debounce(() => runLookup(searchEl.value.trim()), 240);
  searchEl.addEventListener('input', debouncedLookup);
  $('pickChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-q]');
    if (!chip) return;
    searchEl.value = chip.dataset.q;
    runLookup(chip.dataset.q);
  });
  pickList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick]');
    if (!btn) return;
    let rows = [];
    try { rows = JSON.parse(pickList.dataset.rows || '[]'); } catch (_) { /* ignore */ }
    const r = rows.find((x) => x.id === btn.dataset.pick);
    if (r) selectStudent(r);
  });

  function selectStudent(r) {
    picked = { ...r };
    cart.clear();
    renderPicked();
    renderMenu();
    renderCart();
    $('pickCard').hidden = true;
    $('orderWrap').hidden = false;
    $('changeStudent').focus({ preventScroll: true });
  }

  $('changeStudent').addEventListener('click', () => {
    picked = null; cart.clear();
    $('orderWrap').hidden = true;
    $('pickCard').hidden = false;
    $('lastSaleHost').innerHTML = '';
    searchEl.focus();
    if (!pickList.children.length || pickList.querySelector('.empty-state')) runLookup('');
  });

  function renderPicked() {
    if (!picked) return;
    const owes = Number(picked.dues || 0) > 0.001;
    const who = `${DS.esc(picked.name)} · ${DS.esc(picked.roll)}`;
    $('pickedStudent').innerHTML = `
      <span class="avatar">${DS.esc(DS.initials(picked.name))}</span>
      <div class="grow" style="min-width:0">
        <div class="entry-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${DS.esc(picked.name)}</div>
        <div class="entry-sub">${DS.esc(picked.roll)} · ${DS.esc(picked.deptCode)} · ${DS.esc(picked.year)}</div>
      </div>
      <div class="picked-balance"><span>Cafe balance</span><b class="${owes ? '' : 'zero'}">${inr(picked.dues)}</b></div>`;
    $('posSub').textContent = `Billing ${who}`;
  }

  /* -------------------------------- menu --------------------------------- */
  function renderMenu() {
    $('menuGrid').innerHTML = items.map((it) => {
      const qty = cart.get(it.id) || 0;
      return `
        <button type="button" class="menu-item ${qty ? 'in-cart' : ''} ${it.available ? '' : 'unavailable'}" data-item="${DS.esc(it.id)}" aria-label="${DS.esc(it.name)} · ${inr(it.price)}${qty ? ` · ${qty} in bill` : ''}" ${it.available ? '' : 'disabled'}>
          ${qty ? `<span class="qty-badge">${qty}</span>` : ''}
          <span class="mi-ico"><span class="icon">${DS.esc(it.icon || 'restaurant')}</span></span>
          <b>${DS.esc(it.name)}</b>
          <span class="price">${inr(it.price)}</span>
        </button>`;
    }).join('') || DS.emptyState({ icon: 'storefront', tone: 'rose', title: 'No menu items', text: 'Ask an administrator to add canteen items.' });
  }

  function renderCart() {
    const ids = [...cart.keys()].filter((id) => itemById(id));
    const count = cartCount();
    const wrap = $('cartWrap');
    wrap.hidden = ids.length === 0;
    if (ids.length) {
      $('cartList').innerHTML = ids.map((id) => {
        const it = itemById(id); const q = cart.get(id);
        return `
          <div class="cart-row" data-row="${DS.esc(id)}">
            <div class="grow" style="min-width:0">
              <div class="cname">${DS.esc(it.name)}</div>
              <div class="cprice">${inr(it.price)} × ${q} = ${inr(it.price * q)}</div>
            </div>
            <div class="stepper">
              <button type="button" data-step="-1" aria-label="Remove one ${DS.esc(it.name)}">${DS.icon('remove')}</button>
              <span>${q}</span>
              <button type="button" data-step="1" aria-label="Add one ${DS.esc(it.name)}">${DS.icon('add')}</button>
            </div>
          </div>`;
      }).join('');
    } else {
      $('cartList').innerHTML = '';
    }
    $('cartTotal').textContent = inr(cartTotal());
    const btn = $('purchaseBtn');
    btn.disabled = busy || count === 0;
    btn.innerHTML = `${DS.icon('add_shopping_cart')}${count ? `Record purchase · ${inr(cartTotal())}` : 'Record purchase'}`;
    $('clearCartBtn').disabled = busy || count === 0;
  }

  $('menuGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-item]');
    if (!btn || busy) return;
    const id = btn.dataset.item; const it = itemById(id);
    if (!it || !it.available) return;
    const next = Math.min(20, (cart.get(id) || 0) + 1);
    cart.set(id, next);
    renderMenu(); renderCart();
  });
  $('cartList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-step]');
    if (!btn || busy) return;
    const row = btn.closest('[data-row]'); const id = row?.dataset.row; if (!id) return;
    const next = (cart.get(id) || 0) + Number(btn.dataset.step);
    if (next <= 0) cart.delete(id); else cart.set(id, Math.min(20, next));
    renderMenu(); renderCart();
  });
  $('clearCartBtn').addEventListener('click', () => { if (!busy) { cart.clear(); renderMenu(); renderCart(); } });

  /* ------------------------------- purchase ------------------------------- */
  $('purchaseBtn').addEventListener('click', async () => {
    if (busy || !picked || !cart.size) return;
    busy = true;
    renderCart();
    const itemsPayload = [...cart.entries()].map(([itemId, qty]) => ({ itemId, qty }));
    try {
      const res = await DS.api('/api/purchase', { method: 'POST', body: { studentId: picked.id, items: itemsPayload } });
      picked.dues = res.balance;
      cart.clear();
      renderPicked(); renderMenu(); renderCart();
      const sale = {
        at: res.entry.at, name: picked.name, roll: picked.roll, rollNo: picked.roll,
        title: res.entry.title, amount: res.entry.amount, balance: res.balance,
        studentId: picked.id, student: { ...picked, dues: res.balance },
        paid: false, receipt: null,
      };
      sales.unshift(sale);
      if (sales.length > 12) sales.length = 12;
      renderSales(); renderLastSale(sale);
      DS.toast(`${inr(res.entry.amount)} added to ${picked.name}'s ledger`, 'success', 'task_alt');
      if (duesLoaded) loadDues({ silent: true });
    } catch (err) {
      const map = { NO_ITEMS: 'Add at least one item to the bill.', UNKNOWN_ITEM: 'One of the items no longer exists — the menu was refreshed.', ITEM_UNAVAILABLE: 'An item in the bill is unavailable right now.', STUDENT_NOT_FOUND: 'That student record no longer exists.' };
      DS.toast(map[err.code] || err.message, 'danger', 'error');
      if (err.code === 'UNKNOWN_ITEM' || err.code === 'ITEM_UNAVAILABLE') loadItems();
    } finally {
      busy = false;
      renderCart();
    }
  });

  function renderLastSale(sale) {
    if (!sale) { $('lastSaleHost').innerHTML = ''; return; }
    const owes = sale.student.dues > 0.001;
    $('lastSaleHost').innerHTML = `
      <div class="last-sale" role="status">
        ${DS.icon('check_circle', 'fill')}
        <div class="grow" style="min-width:0">
          <b>${DS.esc(sale.name)} · ${inr(sale.amount)} billed</b>
          <span>${DS.esc(sale.title)} · balance now ${inr(sale.student.dues)}</span>
        </div>
        ${owes ? `<button type="button" class="btn xs primary" id="collectSaleBtn" style="flex-shrink:0">${DS.icon('payments', 'sm')}Collect</button>` : `<span class="tag mint">Settled</span>`}
      </div>`;
    const btn = $('collectSaleBtn');
    if (btn) btn.addEventListener('click', () => openPayModal(sale.student, Math.min(sale.amount, sale.student.dues), sale));
  }

  function renderSales() {
    const host = $('salesList');
    if (!sales.length) { host.innerHTML = '<div class="recent-empty">No sales yet — pick a student and ring up the first order.</div>'; return; }
    host.innerHTML = sales.map((s, i) => `
      <div class="recent-item ok">
        ${DS.icon(s.receipt ? 'task_alt' : 'receipt_long', 'fill')}
        <div class="ri-main">
          <b>${DS.esc(s.name)} · ${inr(s.amount)}</b>
          <span>${DS.esc(s.title)} · ${DS.timeAgo(s.at)} · bal ${inr(s.balance)}</span>
        </div>
        ${s.receipt ? `<button type="button" class="btn xs ghost" data-receipt="${i}"><span class="icon">picture_as_pdf</span>Receipt</button>` : '<span class="tag amber">Unpaid</span>'}
      </div>`).join('');
  }

  $('salesList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-receipt]');
    if (!b) return;
    const s = sales[Number(b.dataset.receipt)];
    if (s && s.receipt) openReceiptModal(s.receipt, s.name);
  });

  /* -------------------------------- payment -------------------------------- */
  function payModalHTML(student, suggested) {
    const out = Number(student.dues || 0);
    return {
      out,
      body: `
        <div class="pay-due-box">
          <span>Outstanding cafe balance</span>
          <b>${inr(out)}</b>
        </div>
        <div class="field" style="margin-top:12px">
          <label for="cpAmount">Amount received <span class="hint" id="cpRemain"></span></label>
          <div class="input-wrap">
            <span class="icon">currency_rupee</span>
            <input class="input" id="cpAmount" type="number" min="1" step="0.01" inputmode="decimal" value="${Math.round(Math.min(suggested, out) * 100) / 100}" aria-describedby="cpHint">
          </div>
          <div class="hint" id="cpHint">Full or partial payments are allowed — a receipt is generated instantly.</div>
        </div>
        <div class="field">
          <label>Payment method <span class="hint">simulated</span></label>
          <div class="pay-method-row" id="cpMethods">
            ${PAY_METHODS.map((m) => `<button type="button" data-method="${m}" class="${m === 'Cash' ? 'on' : ''}" aria-pressed="${m === 'Cash'}">${m}</button>`).join('')}
          </div>
        </div>
        <div class="field">
          <label for="cpNote">Note <span class="hint">optional</span></label>
          <input class="input" id="cpNote" type="text" maxlength="80" placeholder="e.g. Lunch combo" autocomplete="off">
        </div>
        <div class="modal-error" id="cpError" hidden></div>
        <div class="pay-note">${DS.icon('lock')}Simulated payment — card, UPI and wallet are recorded locally; no gateway is contacted.</div>`,
    };
  }

  function openPayModal(student, suggested, sale = null) {
    const out = Number(student.dues || 0);
    if (out <= 0.001) { DS.toast(`${student.name} has no outstanding dues.`, 'success', 'task_alt'); return; }
    const tpl = payModalHTML(student, suggested || out);
    let method = 'Cash';
    let submitting = false;
    DS.modal({
      title: 'Collect payment',
      subtitle: `${student.name} · ${student.roll}`,
      body: tpl.body,
      footer: `<button type="button" class="btn primary grow" id="cpSubmit">${DS.icon('payments', 'fill')}Record payment</button>`,
      onOpen(sheet) {
        const amountEl = sheet.querySelector('#cpAmount');
        const errEl = sheet.querySelector('#cpError');
        const remain = sheet.querySelector('#cpRemain');
        const methodsEl = sheet.querySelector('#cpMethods');
        const noteEl = sheet.querySelector('#cpNote');
        const submit = sheet.querySelector('#cpSubmit');
        const showErr = (msg) => { errEl.hidden = !msg; errEl.innerHTML = msg ? `${DS.icon('error')}<span>${DS.esc(msg)}</span>` : ''; };
        const sync = () => {
          const v = Number(amountEl.value);
          const valid = Number.isFinite(v) && v > 0;
          submit.innerHTML = `${DS.icon('payments', 'fill')}${valid ? `Record ${inr(Math.min(v, out))}` : 'Record payment'}`;
          if (valid && v < out - 0.001) remain.textContent = `· leaves ${inr(out - v)}`;
          else if (valid) remain.textContent = '· settles in full';
          else remain.textContent = '';
        };
        amountEl.addEventListener('input', () => { showErr(''); sync(); });
        methodsEl.addEventListener('click', (e) => {
          const b = e.target.closest('[data-method]');
          if (!b) return;
          method = b.dataset.method;
          methodsEl.querySelectorAll('button').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
        });
        amountEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit.click(); } });
        submit.addEventListener('click', async () => {
          if (submitting) return;
          const amount = Math.round(Number(amountEl.value) * 100) / 100;
          if (!Number.isFinite(amount) || amount <= 0) { showErr('Enter an amount greater than zero.'); amountEl.focus(); return; }
          if (amount > out + 0.001) { showErr(`Payment cannot exceed the outstanding balance of ${inr(out)}.`); amountEl.focus(); return; }
          submitting = true; showErr(''); DS.setBusy(submit, true);
          try {
            const res = await DS.api('/api/payment', { method: 'POST', body: { studentId: student.id, amount, method: METHOD_SEND[method] || method, note: noteEl.value.trim() } });
            if (picked && picked.id === student.id) { picked.dues = res.balance; renderPicked(); }
            if (sale) { sale.student.dues = res.balance; sale.receipt = res.receipt; sale.balance = res.balance; renderLastSale(sale); renderSales(); }
            sales.forEach((s) => { if (s.student.id === student.id && !s.receipt) { s.balance = res.balance; s.student.dues = res.balance; } });
            if (!sale) renderSales();
            DS.closeModal();
            DS.toast(`${inr(res.receipt.amount)} collected via ${res.receipt.method}`, 'success', 'task_alt');
            if (duesLoaded) loadDues({ silent: true });
            setTimeout(() => openReceiptModal(res.receipt, student.name), 240);
          } catch (err) {
            const map = { INVALID_AMOUNT: 'Enter an amount greater than zero.', AMOUNT_EXCEEDS_DUE: `Payment cannot exceed the outstanding balance of ${inr(out)}.` };
            showErr(map[err.code] || err.message);
            submitting = false; DS.setBusy(submit, false);
          }
        });
        sync();
      },
    });
  }

  function openReceiptModal(r, studentName) {
    DS.modal({
      title: 'Payment received',
      subtitle: r.number,
      body: `
        <div class="receipt-head">
          <span class="receipt-check">${DS.icon('check', 'fill')}</span>
          <b>${inr(r.amount)}</b>
          <span>${DS.esc(r.method)} · ${DS.fmtDateTime(r.at)}</span>
        </div>
        <div class="receipt-paper">
          <dl class="kv"><dt>Receipt number</dt><dd style="font-family:var(--font-mono);font-size:11.5px">${DS.esc(r.number)}</dd></dl>
          <dl class="kv"><dt>Student</dt><dd>${DS.esc(r.studentName || studentName || '')} · ${DS.esc(r.studentRoll || '')}</dd></dl>
          <dl class="kv"><dt>Method</dt><dd>${DS.esc(r.method)} <span class="hint">(simulated)</span></dd></dl>
          <dl class="kv"><dt>Reference</dt><dd style="font-family:var(--font-mono);font-size:11px">${DS.esc(r.ref)}</dd></dl>
          <dl class="kv"><dt>Note</dt><dd>${DS.esc(r.note || 'Allocated to outstanding dues')}</dd></dl>
          <hr class="receipt-dash">
          <dl class="kv"><dt>Amount received</dt><dd style="color:var(--mint-ink)">− ${inr(r.amount)}</dd></dl>
          <dl class="kv"><dt><b>Balance after payment</b></dt><dd><b>${inr(r.balanceAfter)}</b>${r.balanceAfter <= 0.001 ? ' <span class="tag mint" style="font-size:9px;padding:1px 6px">Settled</span>' : ''}</dd></dl>
        </div>`,
      footer: `<button type="button" class="btn primary grow" id="cpPdf">${DS.icon('picture_as_pdf')}Download PDF</button><button type="button" class="btn soft" data-close>Done</button>`,
      onOpen(sheet) {
        const btn = sheet.querySelector('#cpPdf');
        btn.addEventListener('click', async () => {
          DS.setBusy(btn, true);
          try { const name = await DS.download(`/api/receipts/${encodeURIComponent(r.id)}/pdf`, `${r.number}.pdf`); DS.toast(`Receipt saved · ${name}`, 'success', 'download_done'); }
          catch (err) { DS.toast(err.message, 'danger'); }
          finally { DS.setBusy(btn, false); }
        });
      },
    });
  }

  /* ------------------------------ dues board ------------------------------- */
  async function loadDues({ silent = false } = {}) {
    if (!silent) $('duesCount').hidden = true;
    try {
      dues = await DS.api('/api/canteen/dues');
      renderDues();
    } catch (err) {
      if (silent) return;
      $('duesHero').innerHTML = '';
      $('duesList').innerHTML = DS.errorCard(err.message, 'retryDues');
      const retry = $('retryDues');
      if (retry) retry.addEventListener('click', () => loadDues());
    }
  }

  function renderDues() {
    const d = dues;
    $('duesHero').innerHTML = `
      <div class="card ink dues-hero">
        <div class="label">Total outstanding · all students</div>
        <div class="dues-amt">${inr(d.totalOutstanding)}</div>
        <div class="dues-meta">
          <span class="tag glass">${DS.icon('groups', 'sm')}${d.count} ${d.count === 1 ? 'account' : 'accounts'}</span>
          <span class="tag glass">${DS.icon('schedule', 'sm')}Updated ${DS.timeAgo(d.generatedAt)}</span>
        </div>
        <div class="section-sub" style="margin-top:10px;color:rgba(220,233,250,.74)">Top ${d.students.length} balances shown, highest first. Collect full or partial payment to settle a ledger instantly.</div>
      </div>`;
    const countEl = $('duesCount');
    countEl.hidden = false;
    countEl.innerHTML = `<span>${d.students.length} of ${d.count} ${d.count === 1 ? 'student' : 'students'} listed</span><span class="tag">${DS.icon('lock', 'sm')}No attendance or docs visible</span>`;
    const host = $('duesList');
    if (!d.students.length) {
      host.innerHTML = DS.emptyState({ icon: 'task_alt', tone: 'mint', title: 'All dues cleared', text: 'No student has an outstanding cafe balance right now.' });
      return;
    }
    host.innerHTML = d.students.map((s, i) => `
      <div class="dues-row">
        <span class="dues-rank">${String(i + 1).padStart(2, '0')}</span>
        <span class="avatar">${DS.esc(DS.initials(s.name))}</span>
        <div class="d-main">
          <b>${DS.esc(s.name)}</b>
          <span>${DS.esc(s.roll)} · ${DS.esc(s.deptCode)} · ${DS.esc(s.year)}</span>
        </div>
        <div class="d-side">
          <b>${inr(s.dues)}</b>
          <button type="button" data-collect="${DS.esc(s.id)}">Collect<span class="icon">chevron_right</span></button>
        </div>
      </div>`).join('');
    host.dataset.rows = JSON.stringify(d.students);
  }

  $('duesList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-collect]');
    if (!btn) return;
    let rows = [];
    try { rows = JSON.parse($('duesList').dataset.rows || '[]'); } catch (_) { /* ignore */ }
    const s = rows.find((x) => x.id === btn.dataset.collect);
    if (s) openPayModal(s, s.dues, null);
  });

  /* --------------------------------- boot --------------------------------- */
  async function loadItems() {
    try {
      const data = await DS.api('/api/canteen/items');
      items = data.items || [];
      if (picked) { renderMenu(); renderCart(); }
    } catch (err) {
      DS.toast(err.message, 'danger');
    }
  }

  applyTab(location.hash === '#dues' ? 'dues' : 'counter', { updateHash: false });
  const tasks = [loadItems(), runLookup('')];
  if (location.hash === '#dues') { duesLoaded = true; tasks.push(loadDues()); }
  await Promise.all(tasks);
})();
