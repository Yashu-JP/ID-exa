/* Cafe Ledger — balance, timeline, full/partial payments (simulated), receipts + statement PDFs */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const user = await DS.requireSession(['student']);
  DS.mountChrome(user, { active: 'ledger' });

  const METHODS = [
    { id: 'UPI', icon: 'qr_code_2', hint: 'Simulated UPI collect' },
    { id: 'Cash', icon: 'payments', hint: 'Cash at counter' },
    { id: 'Campus Wallet', icon: 'account_balance_wallet', hint: 'Campus wallet' },
    { id: 'Card', icon: 'credit_card', hint: 'Simulated card' },
  ];

  let ledger = null;
  let bill = null;

  const inr = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const due = () => Math.max(0, Number(ledger?.running_balance) || 0);
  const isPaid = () => due() <= 0.001;

  /* --------------------------------- hero -------------------------------- */
  function renderHero() {
    const l = ledger;
    const paid = isPaid();
    const dueDate = l.cycle.dueDate;
    $('ledgerSub').textContent = `${l.student.name} · ${l.student.roll} · ${l.cycle.label}`;
    $('ledgerHero').innerHTML = `
      <div class="card ink ledger-hero">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
          <div>
            <div class="label">${paid ? 'Outstanding balance' : 'Amount due'} · ${DS.esc(l.cycle.shortLabel)} cycle</div>
            <div class="ledger-amt"><small>₹</small>${inr(due())}</div>
            <div class="ledger-due">${DS.icon(paid ? 'task_alt' : 'event')}${paid ? 'All settled — nothing due this cycle' : `Pay by ${DS.fmtDate(dueDate)} · full or partial`}</div>
          </div>
          <span class="tag ${paid ? 'glass' : 'glass'}">${DS.icon(paid ? 'verified' : 'schedule', 'sm fill')}${paid ? 'Paid' : 'Due'}</span>
        </div>
        <div class="ledger-stats">
          <div class="ledger-stat"><i style="background:#FB7185"></i><div><span>Purchases</span><b>${DS.fmtMoney(l.monthly_purchases)}</b></div></div>
          <div class="ledger-stat"><i style="background:#34D399"></i><div><span>Payments</span><b>${DS.fmtMoney(l.payments_allocated)}</b></div></div>
          <div class="ledger-stat"><i style="background:#FBBF24"></i><div><span>Opening</span><b>${DS.fmtMoney(l.opening_balance)}</b></div></div>
          <div class="ledger-stat"><i style="background:#7DD3FC"></i><div><span>Entries</span><b>${l.entries.length}</b></div></div>
        </div>
        <div class="ledger-actions">
          <button type="button" class="btn white" id="payBtn" ${paid ? 'disabled' : ''}>${DS.icon('payments', 'fill')}${paid ? 'Nothing due' : `Pay ${DS.fmtMoney(due())}`}</button>
          <button type="button" class="btn glass" id="stmtBtn">${DS.icon('receipt_long')}Statement</button>
        </div>
      </div>`;
    const payBtn = $('payBtn');
    if (payBtn && !paid) payBtn.addEventListener('click', openPayModal);
    const stmtBtn = $('stmtBtn');
    if (stmtBtn) stmtBtn.addEventListener('click', openBillModal);
  }

  /* ------------------------------- entries ------------------------------- */
  function renderEntries() {
    const entries = ledger.entries;
    $('entryCount').innerHTML = `${DS.icon('receipt_long', 'sm')}${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;
    const host = $('entryList');
    if (!entries.length) {
      host.innerHTML = DS.emptyState({ icon: 'receipt_long', tone: 'rose', title: 'No activity yet', text: 'Canteen purchases and payments will appear here as they happen.' });
      return;
    }
    host.innerHTML = entries.map((e) => {
      const credit = e.type === 'credit';
      const when = DS.fmtDate(e.at, { day: '2-digit', month: 'short' });
      const receipt = credit && e.receiptId ? `<button type="button" class="link" data-receipt="${DS.esc(e.receiptId)}" style="font-size:10px;font-weight:700;margin-left:4px">Receipt</button>` : '';
      return `
        <div class="entry-row">
          <span class="bubble ${credit ? 'mint' : 'rose'}"><span class="icon">${DS.esc(e.icon || (credit ? 'payments' : 'restaurant'))}</span></span>
          <div class="grow" style="min-width:0">
            <div class="entry-title">${DS.esc(e.title)}</div>
            ${e.detail ? `<div class="entry-sub">${DS.esc(e.detail)}</div>` : ''}
            <div class="entry-bal">${DS.icon('schedule')}${when}${e.method ? ` · ${DS.esc(e.method)}` : ''}${e.ref ? ` · ${DS.esc(e.ref)}` : ''}${receipt}</div>
          </div>
          <div class="entry-amt ${credit ? 'credit' : 'debit'}">${credit ? '+' : '−'}${DS.fmtMoney(e.amount)}</div>
        </div>`;
    }).join('');
  }

  $('entryList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-receipt]');
    if (!btn) return;
    const r = ledger.receipts.find((x) => x.id === btn.dataset.receipt);
    if (r) openReceiptModal(r, { justPaid: false });
  });

  /* ------------------------------- receipts ------------------------------ */
  function renderReceipts() {
    const receipts = ledger.receipts || [];
    $('receiptCount').innerHTML = `${DS.icon('task_alt', 'sm')}${receipts.length} ${receipts.length === 1 ? 'receipt' : 'receipts'}`;
    const host = $('receiptList');
    if (!receipts.length) {
      host.innerHTML = DS.emptyState({ icon: 'receipt', tone: 'mint', title: 'No receipts yet', text: 'Make a payment and your receipt will be ready to download as a PDF.' });
      return;
    }
    host.innerHTML = receipts.map((r) => `
      <div class="tile tap receipt-tile" role="button" tabindex="0" data-receipt="${DS.esc(r.id)}" aria-label="Open receipt ${DS.esc(r.number)}">
        <span class="bubble mint"><span class="icon">receipt_long</span></span>
        <div class="grow" style="min-width:0">
          <div class="entry-title">${DS.esc(r.number)} <span class="tag mint" style="font-size:9px;padding:1px 6px;margin-left:3px">Paid</span></div>
          <div class="entry-sub">${DS.esc(r.method)} · ${DS.fmtDateTime(r.at)}</div>
          <div class="entry-bal">${DS.icon('notes')}${DS.esc(r.note || 'Allocated to outstanding dues')}</div>
        </div>
        <div class="side" style="text-align:right;flex-shrink:0">
          <div class="amt">${DS.fmtMoney(r.amount)}</div>
          <div class="entry-bal" style="justify-content:flex-end">Bal ${DS.fmtMoney(r.balanceAfter)}</div>
        </div>
      </div>`).join('');
  }

  $('receiptList').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-receipt]');
    if (!tile) return;
    const r = ledger.receipts.find((x) => x.id === tile.dataset.receipt);
    if (r) openReceiptModal(r, { justPaid: false });
  });
  $('receiptList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tile = e.target.closest('[data-receipt]');
    if (!tile) return;
    e.preventDefault(); tile.click();
  });

  /* ------------------------------ statement ------------------------------ */
  function renderStatementBox() {
    if (!bill) return;
    const b = bill.bill;
    const paid = b.status === 'PAID';
    $('stmtSub').textContent = `${b.number} · ${b.cycle.label}`;
    $('stmtBox').innerHTML = `
      <div class="pay-due-box" style="border-radius:14px">
        <div>
          <span style="display:block">Statement ${DS.esc(b.number)}</span>
          <b style="font-size:20px">${DS.fmtMoney(b.closing)}</b>
        </div>
        <span class="tag ${paid ? 'mint' : 'amber'}">${DS.icon(paid ? 'task_alt' : 'hourglass_top', 'sm')}${DS.esc(b.status)}</span>
      </div>
      <dl class="kv" style="margin-top:8px"><dt>Opening balance</dt><dd>${DS.fmtMoney(b.opening)}</dd></dl>
      <dl class="kv"><dt>Purchases this cycle</dt><dd>${DS.fmtMoney(b.purchases)}</dd></dl>
      <dl class="kv"><dt>Payments allocated</dt><dd>− ${DS.fmtMoney(b.payments)}</dd></dl>
      <dl class="kv"><dt>Closing amount ${paid ? 'due' : 'due'}</dt><dd>${DS.fmtMoney(b.closing)}</dd></dl>
      <dl class="kv"><dt>Due date</dt><dd>${DS.fmtDate(b.dueDate)}</dd></dl>`;
  }

  async function openBillModal() {
    if (!bill) return;
    const b = bill.bill;
    const paid = b.status === 'PAID';
    const rows = b.entries.slice().reverse().map((e) => `
      <dl class="kv"><dt>${DS.fmtDate(e.at, { day: '2-digit', month: 'short' })} · ${DS.esc(e.title)}</dt><dd style="color:${e.type === 'credit' ? 'var(--mint-ink)' : 'var(--coral-ink)'}">${e.type === 'credit' ? '+' : '−'}${DS.fmtMoney(e.amount)}</dd></dl>`).join('');
    DS.modal({
      title: 'Monthly statement',
      subtitle: `${b.cycle.label} · generated by ${b.institution}`,
      body: `
        <div class="receipt-head" style="padding-bottom:8px">
          <span class="receipt-check">${DS.icon('receipt_long', 'fill')}</span>
          <b>${DS.fmtMoney(b.closing)}</b>
          <span>${paid ? 'Settled' : 'Outstanding'} · due ${DS.fmtDate(b.dueDate)}</span>
          <span class="tag ${paid ? 'mint' : 'amber'}" style="margin-top:4px">${DS.esc(b.status)}</span>
        </div>
        <div class="receipt-paper">
          <dl class="kv"><dt>Bill number</dt><dd class="mono" style="font-family:var(--font-mono);font-size:11px">${DS.esc(b.number)}</dd></dl>
          <dl class="kv"><dt>Student</dt><dd>${DS.esc(b.student.name)} · ${DS.esc(b.student.roll)}</dd></dl>
          <dl class="kv"><dt>Cycle</dt><dd>${DS.esc(b.cycle.label)}</dd></dl>
          <hr class="receipt-dash">
          <dl class="kv"><dt>Opening balance</dt><dd>${DS.fmtMoney(b.opening)}</dd></dl>
          <dl class="kv"><dt>Purchases</dt><dd>+ ${DS.fmtMoney(b.purchases)}</dd></dl>
          <dl class="kv"><dt>Payments</dt><dd>− ${DS.fmtMoney(b.payments)}</dd></dl>
          <dl class="kv"><dt><b>Closing amount due</b></dt><dd><b>${DS.fmtMoney(b.closing)}</b></dd></dl>
          <hr class="receipt-dash">
          <div class="v-sub" style="margin-bottom:2px">Entries this cycle</div>
          ${rows}
          <p class="hint" style="margin-top:10px">Payments can be made in full or in part at the canteen counter or in Cafe Ledger. This is a simulated statement.</p>
        </div>`,
      footer: `<button type="button" class="btn dark grow" id="billPdfBtn">${DS.icon('picture_as_pdf')}Download PDF</button><button type="button" class="btn soft" data-close>Close</button>`,
      onOpen(sheet) {
        const btn = sheet.querySelector('#billPdfBtn');
        btn.addEventListener('click', async () => {
          DS.setBusy(btn, true);
          try {
            const name = await DS.download('/api/ledger/me/bill.pdf', `${b.number}.pdf`);
            DS.toast(`Statement downloaded · ${name}`, 'success', 'download_done');
          } catch (err) { DS.toast(err.message, 'danger'); }
          finally { DS.setBusy(btn, false); }
        });
      },
    });
  }

  /* ------------------------------- payment ------------------------------- */
  function openPayModal() {
    const outstanding = due();
    if (outstanding <= 0.001) { DS.toast('Nothing due — your ledger is settled.', 'success', 'task_alt'); return; }
    const half = Math.max(1, Math.round((outstanding / 2) * 100) / 100);
    const extras = [100, 50, 20, 10].filter((x) => x < outstanding - 0.001).slice(0, 2);
    const presets = [];
    const push = (label, value) => { if (!presets.some((p) => Math.abs(p.value - value) < 0.001)) presets.push({ label, value: Math.round(value * 100) / 100 }); };
    push('Full', outstanding);
    push('Half', half);
    extras.forEach((x) => push(`₹${x}`, x));
    let method = 'UPI';

    const modal = DS.modal({
      title: 'Pay canteen dues',
      subtitle: `${ledger.student.name} · ${ledger.student.roll}`,
      body: `
        <div class="pay-due-box">
          <span>Amount due</span>
          <b id="payDueLabel">${DS.fmtMoney(outstanding)}</b>
        </div>
        <div class="field" style="margin-top:12px">
          <label for="payAmount">Amount to pay <span class="hint" id="payRemain"></span></label>
          <div class="input-wrap">
            <span class="icon">currency_rupee</span>
            <input class="input" id="payAmount" type="number" min="1" step="0.01" inputmode="decimal" value="${outstanding}" aria-describedby="payHint">
          </div>
          <div class="hint" id="payHint">Pay in full or enter a part amount — your balance and a receipt update instantly.</div>
        </div>
        <div class="field">
          <label>Quick amounts</label>
          <div class="pay-presets" id="payPresets">
            ${presets.map((p, i) => `<button type="button" class="preset ${i === 0 ? 'on' : ''}" data-amt="${p.value}">${DS.esc(p.label)}${p.label !== 'Full' && p.label !== 'Half' ? '' : ` · ${DS.fmtMoney(p.value)}`}</button>`).join('')}
          </div>
        </div>
        <div class="field">
          <label>Payment method <span class="hint">simulated</span></label>
          <div class="method-grid" id="payMethods">
            ${METHODS.map((m) => `<button type="button" class="method-opt ${m.id === method ? 'on' : ''}" data-method="${DS.esc(m.id)}" title="${DS.esc(m.hint)}" aria-pressed="${m.id === method}">${DS.icon(m.icon)}<span>${DS.esc(m.id === 'Campus Wallet' ? 'Wallet' : m.id)}</span></button>`).join('')}
          </div>
        </div>
        <div class="field">
          <label for="payNote">Note <span class="hint">optional</span></label>
          <input class="input" id="payNote" type="text" maxlength="90" placeholder="e.g. Cleared lunch dues" autocomplete="off">
        </div>
        <div class="modal-error" id="payError" hidden></div>
        <div class="pay-note">${DS.icon('lock')}Simulated payment — UPI, cards and wallets are recorded locally; no real gateway is contacted.</div>`,
      footer: `<button type="button" class="btn primary grow" id="paySubmit">${DS.icon('payments', 'fill')}Pay now</button>`,
      onOpen(sheet) {
        const amountEl = sheet.querySelector('#payAmount');
        const errEl = sheet.querySelector('#payError');
        const submit = sheet.querySelector('#paySubmit');
        const remain = sheet.querySelector('#payRemain');
        const presetsEl = sheet.querySelector('#payPresets');
        const methodsEl = sheet.querySelector('#payMethods');
        const noteEl = sheet.querySelector('#payNote');
        let submitting = false;

        function showErr(msg) { errEl.hidden = !msg; errEl.innerHTML = msg ? `${DS.icon('error')}<span>${DS.esc(msg)}</span>` : ''; }
        function sync() {
          const v = Number(amountEl.value);
          const valid = Number.isFinite(v) && v > 0;
          submit.innerHTML = `${DS.icon('payments', 'fill')}${valid ? `Pay ${DS.fmtMoney(Math.min(v, outstanding))}` : 'Pay now'}`;
          if (valid && v < outstanding - 0.001) remain.textContent = `· leaves ${DS.fmtMoney(outstanding - v)}`;
          else if (valid) remain.textContent = '· settles in full';
          else remain.textContent = '';
          presetsEl.querySelectorAll('.preset').forEach((b) => b.classList.toggle('on', Math.abs(Number(b.dataset.amt) - v) < 0.005));
        }
        amountEl.addEventListener('input', () => { showErr(''); sync(); });
        presetsEl.addEventListener('click', (e) => {
          const b = e.target.closest('.preset');
          if (!b) return;
          amountEl.value = b.dataset.amt; showErr(''); sync();
        });
        methodsEl.addEventListener('click', (e) => {
          const b = e.target.closest('.method-opt');
          if (!b) return;
          method = b.dataset.method;
          methodsEl.querySelectorAll('.method-opt').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
        });
        amountEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit.click(); } });
        submit.addEventListener('click', async () => {
          if (submitting) return;
          const amount = Math.round(Number(amountEl.value) * 100) / 100;
          if (!Number.isFinite(amount) || amount <= 0) { showErr('Enter a payment amount greater than zero.'); amountEl.focus(); return; }
          if (amount > outstanding + 0.001) { showErr(`Payment cannot exceed the outstanding balance of ${DS.fmtMoney(outstanding)}.`); amountEl.focus(); return; }
          submitting = true; showErr(''); DS.setBusy(submit, true);
          try {
            const res = await DS.api('/api/payment', { method: 'POST', body: { amount, method, note: noteEl.value.trim() } });
            ledger = res.ledger;
            renderHero(); renderEntries(); renderReceipts();
            try { bill = await DS.api('/api/ledger/me/bill'); renderStatementBox(); } catch (_) { /* keep previous bill */ }
            DS.refreshUnread();
            DS.closeModal();
            DS.toast(`${DS.fmtMoney(res.receipt.amount)} paid via ${res.receipt.method}`, 'success', 'task_alt');
            setTimeout(() => openReceiptModal(res.receipt, { justPaid: true, balance: res.balance }), 260);
          } catch (err) {
            const map = { INVALID_AMOUNT: 'Enter a payment amount greater than zero.', AMOUNT_EXCEEDS_DUE: `Payment cannot exceed the outstanding balance of ${DS.fmtMoney(outstanding)}.` };
            showErr(map[err.code] || err.message);
            submitting = false; DS.setBusy(submit, false);
          }
        });
        sync();
      },
    });
    return modal;
  }

  function openReceiptModal(r, { justPaid = false, balance = null } = {}) {
    const bal = balance === null ? r.balanceAfter : balance;
    DS.modal({
      title: justPaid ? 'Payment successful' : 'Payment receipt',
      subtitle: r.number,
      body: `
        <div class="receipt-head">
          <span class="receipt-check">${DS.icon('check', 'fill')}</span>
          <b>${DS.fmtMoney(r.amount)}</b>
          <span>${justPaid ? 'Paid' : 'Received'} via ${DS.esc(r.method)} · ${DS.fmtDateTime(r.at)}</span>
        </div>
        <div class="receipt-paper">
          <dl class="kv"><dt>Receipt number</dt><dd style="font-family:var(--font-mono);font-size:11.5px">${DS.esc(r.number)}</dd></dl>
          <dl class="kv"><dt>Student</dt><dd>${DS.esc(r.studentName || ledger.student.name)} · ${DS.esc(r.studentRoll || ledger.student.roll)}</dd></dl>
          <dl class="kv"><dt>Payment method</dt><dd>${DS.esc(r.method)} <span class="hint">(simulated)</span></dd></dl>
          <dl class="kv"><dt>Reference</dt><dd style="font-family:var(--font-mono);font-size:11px">${DS.esc(r.ref)}</dd></dl>
          <dl class="kv"><dt>Note</dt><dd>${DS.esc(r.note || 'Allocated to outstanding dues')}</dd></dl>
          <dl class="kv"><dt>Cycle</dt><dd>${DS.esc(r.cycleLabel)}</dd></dl>
          <hr class="receipt-dash">
          <dl class="kv"><dt>Amount paid</dt><dd style="color:var(--mint-ink)">− ${DS.fmtMoney(r.amount)}</dd></dl>
          <dl class="kv"><dt><b>Balance after payment</b></dt><dd><b>${DS.fmtMoney(bal)}</b>${bal <= 0.001 ? ' <span class="tag mint" style="font-size:9px;padding:1px 6px">Settled</span>' : ''}</dd></dl>
        </div>
        ${Array.isArray(r.lines) && r.lines.length ? `<div style="height:10px"></div>` : ''}`,
      footer: `<button type="button" class="btn primary grow" id="rcptPdfBtn">${DS.icon('picture_as_pdf')}Download PDF</button><button type="button" class="btn soft" data-close>Done</button>`,
      onOpen(sheet) {
        const btn = sheet.querySelector('#rcptPdfBtn');
        btn.addEventListener('click', async () => {
          DS.setBusy(btn, true);
          try {
            const name = await DS.download(`/api/receipts/${encodeURIComponent(r.id)}/pdf`, `${r.number}.pdf`);
            DS.toast(`Receipt saved · ${name}`, 'success', 'download_done');
          } catch (err) { DS.toast(err.message, 'danger'); }
          finally { DS.setBusy(btn, false); }
        });
      },
    });
  }

  /* -------------------------------- boot --------------------------------- */
  async function refreshBill() {
    try { bill = await DS.api('/api/ledger/me/bill'); renderStatementBox(); }
    catch (err) { $('stmtBox').innerHTML = `<div class="notice danger">${DS.icon('error')}<span>${DS.esc(err.message)}</span></div>`; }
  }

  async function load() {
    try {
      ledger = await DS.api('/api/ledger/me');
      renderHero(); renderEntries(); renderReceipts();
      await refreshBill();
    } catch (err) {
      $('entryList').innerHTML = DS.errorCard(err.message, 'retryLedger');
      const retry = $('retryLedger');
      if (retry) retry.addEventListener('click', load);
    }
  }

  $('previewBillBtn').addEventListener('click', openBillModal);
  $('downloadBillBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    DS.setBusy(btn, true);
    try {
      const name = await DS.download('/api/ledger/me/bill.pdf', 'statement.pdf');
      DS.toast(`Statement saved · ${name}`, 'success', 'download_done');
    } catch (err) { DS.toast(err.message, 'danger'); }
    finally { DS.setBusy(btn, false); }
  });

  await load();
})();
