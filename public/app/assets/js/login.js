/* Login screen — credential sign-in + one-tap demo roles */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const form = $('loginForm');
  const identifier = $('identifier');
  const password = $('password');
  const feedback = $('authFeedback');
  const loginBtn = $('loginBtn');
  const themeBtn = $('loginThemeBtn');

  function paintTheme(theme) {
    if (!themeBtn) return;
    themeBtn.querySelector('[data-theme-icon]').textContent = DS.themeIcon(theme);
    themeBtn.querySelector('[data-theme-label]').textContent = theme === 'midnight' ? 'Daylight' : 'Midnight';
  }
  DS.onTheme(paintTheme);
  themeBtn.addEventListener('click', DS.toggleTheme);

  function showError(message) {
    feedback.hidden = false;
    feedback.innerHTML = `${DS.icon('error')}<span>${DS.esc(message)}</span>`;
  }
  function clearError() { feedback.hidden = true; feedback.innerHTML = ''; }

  // If already signed in, go straight to the role workspace.
  const existing = await DS.session();
  if (existing) { location.replace(existing.home || '/app/dashboard.html'); return; }

  // Password visibility
  $('pwToggle').addEventListener('click', () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    $('pwToggle').innerHTML = `<span class="icon">${show ? 'visibility_off' : 'visibility'}</span>`;
    $('pwToggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });

  // Fill the student demo credentials
  $('fillDemoBtn').addEventListener('click', () => {
    identifier.value = 'dhanush.be01@gmail.com';
    password.value = 'dhanush@123456';
    clearError();
    identifier.focus();
    DS.toast('Student demo credentials filled in', 'info', 'bolt');
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();
    const id = identifier.value.trim();
    const pw = password.value;
    if (!id || !pw) { showError('Enter both your institutional ID and password.'); return; }
    DS.setBusy(loginBtn, true);
    try {
      const data = await DS.api('/api/auth/login', { method: 'POST', body: { identifier: id, password: pw } });
      DS.toast(`Welcome, ${data.user.name.split(' ')[0]}`, 'success', 'verified_user');
      setTimeout(() => location.replace(data.redirectUrl || data.user.home || '/app/dashboard.html'), 250);
    } catch (err) {
      DS.setBusy(loginBtn, false);
      showError(err.message || 'Sign-in failed. Please try again.');
      form.classList.remove('shake');
      void form.offsetWidth;
      form.classList.add('shake');
    }
  });

  // One-tap demo roles
  document.querySelectorAll('#demoRoles [data-role]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const role = btn.dataset.role;
      document.querySelectorAll('#demoRoles [data-role]').forEach((b) => { if (b !== btn) b.disabled = true; });
      btn.disabled = true;
      try {
        const data = await DS.api('/api/auth/demo', { method: 'POST', body: { role } });
        DS.toast(`Signed in as ${data.user.roleLabel}`, 'success', 'verified_user');
        setTimeout(() => location.replace(data.redirectUrl || data.user.home), 200);
      } catch (err) {
        showError(err.message || 'Could not start the demo session.');
        document.querySelectorAll('#demoRoles [data-role]').forEach((b) => { b.disabled = false; });
      }
    });
  });
})();
