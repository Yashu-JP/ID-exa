/* Login & Student Sign-Up with email verification */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const themeBtn = $('loginThemeBtn');
  const instEl = $('loginInst');
  const modeTabs = $('authModeTabs');
  const signinPanel = $('signinPanel');
  const signupPanel = $('signupPanel');
  const verifyPanel = $('verifyPanel');
  const forgotPanel = $('forgotPanel');
  const resetPanel = $('resetPanel');

  // Sign-in controls
  const loginForm = $('loginForm');
  const identifier = $('identifier');
  const password = $('password');
  const authFeedback = $('authFeedback');
  const loginBtn = $('loginBtn');

  // Sign-up controls
  const signupForm = $('signupForm');
  const suName = $('suName');
  const suEmail = $('suEmail');
  const suEmailMsg = $('suEmailMsg');
  const suRoll = $('suRoll');
  const suYear = $('suYear');
  const suDept = $('suDept');
  const suPassword = $('suPassword');
  const suConfirm = $('suConfirm');
  const pwMeter = $('pwMeter');
  const pwHint = $('pwHint');
  const suFeedback = $('suFeedback');
  const signupBtn = $('signupBtn');

  // Verify controls
  const verifyForm = $('verifyForm');
  const verifySub = $('verifySub');
  const verifyCode = $('verifyCode');
  const verifyFeedback = $('verifyFeedback');
  const verifyBtn = $('verifyBtn');
  const resendBtn = $('resendBtn');
  const devCodeBanner = $('devCodeBanner');
  const devCodeValue = $('devCodeValue');

  // Forgot / Reset controls
  const forgotForm = $('forgotForm');
  const fpIdentifier = $('fpIdentifier');
  const fpFeedback = $('fpFeedback');
  const forgotBtn = $('forgotBtn');

  const resetForm = $('resetForm');
  const resetSub = $('resetSub');
  const resetCode = $('resetCode');
  const resetPassword = $('resetPassword');
  const resetConfirm = $('resetConfirm');
  const resetPwMeter = $('resetPwMeter');
  const resetPwHint = $('resetPwHint');
  const resetFeedback = $('resetFeedback');
  const resetBtn = $('resetBtn');
  const resetResendBtn = $('resetResendBtn');
  const resetDevBanner = $('resetDevBanner');
  const resetDevValue = $('resetDevValue');

  let pendingEmail = '';
  let resendTimer = null;
  let pendingResetEmail = '';
  let resetResendTimer = null;

  function paintTheme(theme) {
    if (!themeBtn) return;
    themeBtn.querySelector('[data-theme-icon]').textContent = DS.themeIcon(theme);
    themeBtn.querySelector('[data-theme-label]').textContent = theme === 'midnight' ? 'Daylight' : 'Midnight';
  }
  DS.onTheme(paintTheme);
  themeBtn.addEventListener('click', DS.toggleTheme);

  function showErr(el, msg) {
    el.hidden = false;
    el.innerHTML = `${DS.icon('error')}<span>${DS.esc(msg)}</span>`;
  }
  function clearErr(el) { el.hidden = true; el.innerHTML = ''; }

  function setMode(mode) {
    clearErr(authFeedback);
    clearErr(suFeedback);
    clearErr(verifyFeedback);
    clearErr(fpFeedback);
    clearErr(resetFeedback);
    signinPanel.hidden = mode !== 'signin';
    signupPanel.hidden = mode !== 'signup';
    verifyPanel.hidden = mode !== 'verify';
    forgotPanel.hidden = mode !== 'forgot';
    resetPanel.hidden = mode !== 'reset';
    modeTabs.hidden = mode === 'verify' || mode === 'forgot' || mode === 'reset';
    modeTabs.querySelectorAll('[data-mode]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    });
    if (mode === 'signin') identifier.focus();
    else if (mode === 'signup') suName.focus();
    else if (mode === 'verify') verifyCode.focus();
    else if (mode === 'forgot') {
      if (!fpIdentifier.value && identifier.value.trim()) fpIdentifier.value = identifier.value.trim();
      fpIdentifier.focus();
    } else if (mode === 'reset') resetCode.focus();
  }

  modeTabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-switch]');
    if (b) setMode(b.dataset.switch);
  });

  function wirePwToggle(btnId, inputEl) {
    const btn = $(btnId);
    if (!btn) return;
    btn.addEventListener('click', () => {
      const show = inputEl.type === 'password';
      inputEl.type = show ? 'text' : 'password';
      btn.innerHTML = `<span class="icon">${show ? 'visibility_off' : 'visibility'}</span>`;
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  }
  wirePwToggle('pwToggle', password);
  wirePwToggle('suPwToggle', suPassword);
  wirePwToggle('resetPwToggle', resetPassword);

  // Warn clearly if opened directly from disk instead of the Node server
  if (location.protocol === 'file:') {
    showErr(authFeedback, 'Open this app through the running server at http://localhost:4173/app/index.html (not directly as a file:// page).');
  }

  // Load institution profile & departments
  DS.api('/api/public/institution', { allow401: true }).then((inst) => {
    if (instEl && inst && inst.name && inst.name !== 'Your Institution') {
      instEl.textContent = inst.name;
    }
    const depts = inst?.departments || [{ code: 'CSE', name: 'Computer Science & Engineering' }];
    suDept.innerHTML = depts.map((d) => `<option value="${DS.esc(d.code)}">${DS.esc(d.code)} — ${DS.esc(d.name)}</option>`).join('');
  }).catch(() => {
    suDept.innerHTML = '<option value="CSE">CSE — Computer Science &amp; Engineering</option>';
  });

  // Redirect if already signed in
  const existing = await DS.session();
  if (existing) { location.replace(existing.home || '/app/dashboard.html'); return; }

  // Live email check
  const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  suEmail.addEventListener('input', () => {
    const val = suEmail.value.trim();
    if (!val) { suEmailMsg.hidden = true; return; }
    if (EMAIL_RE.test(val)) {
      suEmailMsg.hidden = false;
      suEmailMsg.className = 'field-msg ok';
      suEmailMsg.textContent = 'Looks good — we will verify this address.';
    } else {
      suEmailMsg.hidden = false;
      suEmailMsg.className = 'field-msg';
      suEmailMsg.textContent = 'Enter a valid email address (example: name@gmail.com).';
    }
  });

  // Password strength meter
  function scorePassword(pw) {
    let s = 0;
    if (pw.length >= 8) s++;
    if (/[A-Za-z]/.test(pw) && /\d/.test(pw)) s++;
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
    if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 12) s++;
    return s;
  }
  suPassword.addEventListener('input', () => {
    const pw = suPassword.value;
    const score = pw ? Math.max(1, scorePassword(pw)) : 0;
    pwMeter.className = score ? `pw-meter s${score}` : 'pw-meter';
    const labels = ['Use at least 8 characters with letters and numbers.', 'Weak — add more characters and a number.', 'Fair — mix uppercase or symbols for stronger security.', 'Good password.', 'Strong password.'];
    pwHint.textContent = labels[score];
  });

  function startResendCooldown(seconds = 30) {
    if (resendTimer) clearInterval(resendTimer);
    let left = seconds;
    resendBtn.disabled = true;
    const label = resendBtn.querySelector('span:last-child');
    label.textContent = `Resend (${left}s)`;
    resendTimer = setInterval(() => {
      left--;
      if (left <= 0) {
        clearInterval(resendTimer);
        resendTimer = null;
        resendBtn.disabled = false;
        label.textContent = 'Resend code';
      } else {
        label.textContent = `Resend (${left}s)`;
      }
    }, 1000);
  }

  function openVerifyStep({ email, message, devCode }) {
    pendingEmail = email;
    verifySub.textContent = message || `Enter the 6-digit verification code sent to ${email}.`;
    verifyCode.value = '';
    if (devCode) {
      devCodeBanner.hidden = false;
      devCodeValue.textContent = devCode;
    } else {
      devCodeBanner.hidden = true;
      devCodeValue.textContent = '';
    }
    setMode('verify');
    startResendCooldown(30);
  }

  /* ---- Sign in submit ---- */
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErr(authFeedback);
    const id = identifier.value.trim();
    const pw = password.value;
    if (!id || !pw) { showErr(authFeedback, 'Enter both your email (or roll number) and password.'); return; }
    DS.setBusy(loginBtn, true);
    try {
      const data = await DS.api('/api/auth/login', { method: 'POST', body: { identifier: id, password: pw }, allow401: true });
      DS.toast(`Welcome back, ${data.user.name.split(' ')[0]}`, 'success', 'verified_user');
      setTimeout(() => location.replace(data.redirectUrl || data.user.home || '/app/dashboard.html'), 250);
    } catch (err) {
      DS.setBusy(loginBtn, false);
      if (err.code === 'EMAIL_NOT_VERIFIED' && err.data?.email) {
        DS.toast('Please verify your email to finish signing in.', 'warn', 'mark_email_unread');
        openVerifyStep({ email: err.data.email, message: `Your email (${err.data.email}) is not verified yet. Enter your code or click Resend code.` });
        return;
      }
      showErr(authFeedback, err.message || 'Sign-in failed. Please try again.');
      loginForm.classList.remove('shake');
      void loginForm.offsetWidth;
      loginForm.classList.add('shake');
    }
  });

  /* ---- Sign up submit ---- */
  signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErr(suFeedback);
    const name = suName.value.trim();
    const email = suEmail.value.trim().toLowerCase();
    const roll = suRoll.value.trim().toUpperCase();
    const pw = suPassword.value;
    const confirm = suConfirm.value;
    if (name.length < 2) { showErr(suFeedback, 'Enter your full name.'); return; }
    if (!EMAIL_RE.test(email)) { showErr(suFeedback, 'Enter a valid email address.'); return; }
    if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
      showErr(suFeedback, 'Password must be at least 8 characters and include letters and numbers.'); return;
    }
    if (pw !== confirm) { showErr(suFeedback, 'Passwords do not match.'); return; }
    DS.setBusy(signupBtn, true);
    try {
      const data = await DS.api('/api/auth/signup', {
        method: 'POST',
        body: { name, email, roll, deptCode: suDept.value, year: suYear.value, password: pw, confirmPassword: confirm },
        allow401: true,
      });
      DS.setBusy(signupBtn, false);
      DS.toast('Account created! Verify your email to continue.', 'success', 'mark_email_read');
      openVerifyStep({ email: data.email, message: data.message, devCode: data.devCode });
    } catch (err) {
      DS.setBusy(signupBtn, false);
      showErr(suFeedback, err.message || 'Could not create your account.');
    }
  });

  /* ---- Verify email submit ---- */
  verifyCode.addEventListener('input', () => {
    verifyCode.value = verifyCode.value.replace(/\D/g, '').slice(0, 6);
  });
  verifyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErr(verifyFeedback);
    const code = verifyCode.value.replace(/\D/g, '');
    if (code.length !== 6) { showErr(verifyFeedback, 'Enter the 6-digit verification code.'); return; }
    DS.setBusy(verifyBtn, true);
    try {
      const data = await DS.api('/api/auth/verify-email', { method: 'POST', body: { email: pendingEmail, code }, allow401: true });
      DS.toast('Email verified! Opening your dashboard…', 'success', 'verified');
      setTimeout(() => location.replace(data.redirectUrl || '/app/dashboard.html'), 250);
    } catch (err) {
      DS.setBusy(verifyBtn, false);
      showErr(verifyFeedback, err.message || 'Verification failed.');
    }
  });

  /* ---- Resend code ---- */
  resendBtn.addEventListener('click', async () => {
    if (!pendingEmail || resendBtn.disabled) return;
    clearErr(verifyFeedback);
    try {
      const data = await DS.api('/api/auth/resend-verification', { method: 'POST', body: { email: pendingEmail }, allow401: true });
      if (data.alreadyVerified) {
        DS.toast(data.message, 'success');
        setMode('signin');
        return;
      }
      if (data.devCode) {
        devCodeBanner.hidden = false;
        devCodeValue.textContent = data.devCode;
      }
      DS.toast(data.message, 'info', 'mail');
      startResendCooldown(30);
    } catch (err) {
      showErr(verifyFeedback, err.message || 'Could not resend code.');
    }
  });

  /* ---- Forgot & Reset Password ---- */
  function startResetResendCooldown(seconds = 30) {
    if (resetResendTimer) clearInterval(resetResendTimer);
    let left = seconds;
    resetResendBtn.disabled = true;
    const label = resetResendBtn.querySelector('span:last-child');
    label.textContent = `Resend (${left}s)`;
    resetResendTimer = setInterval(() => {
      left--;
      if (left <= 0) {
        clearInterval(resetResendTimer);
        resetResendTimer = null;
        resetResendBtn.disabled = false;
        label.textContent = 'Resend code';
      } else {
        label.textContent = `Resend (${left}s)`;
      }
    }, 1000);
  }

  function openResetStep({ email, message, devCode }) {
    pendingResetEmail = email;
    resetSub.textContent = message || `Enter the 6-digit reset code sent to ${email} and choose a new password.`;
    resetCode.value = '';
    resetPassword.value = '';
    resetConfirm.value = '';
    resetPwMeter.className = 'pw-meter';
    resetPwHint.textContent = 'Use at least 8 characters with letters and numbers.';
    if (devCode) {
      resetDevBanner.hidden = false;
      resetDevValue.textContent = devCode;
    } else {
      resetDevBanner.hidden = true;
      resetDevValue.textContent = '';
    }
    setMode('reset');
    startResetResendCooldown(30);
  }

  resetPassword.addEventListener('input', () => {
    const pw = resetPassword.value;
    const score = pw ? Math.max(1, scorePassword(pw)) : 0;
    resetPwMeter.className = score ? `pw-meter s${score}` : 'pw-meter';
    const labels = ['Use at least 8 characters with letters and numbers.', 'Weak — add more characters and a number.', 'Fair — mix uppercase or symbols for stronger security.', 'Good password.', 'Strong password.'];
    resetPwHint.textContent = labels[score];
  });

  resetCode.addEventListener('input', () => {
    resetCode.value = resetCode.value.replace(/\D/g, '').slice(0, 6);
  });

  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErr(fpFeedback);
    const id = fpIdentifier.value.trim();
    if (!id) { showErr(fpFeedback, 'Enter your registered email address or roll number.'); return; }
    DS.setBusy(forgotBtn, true);
    try {
      const data = await DS.api('/api/auth/forgot-password', { method: 'POST', body: { email: id }, allow401: true });
      DS.setBusy(forgotBtn, false);
      DS.toast('Reset code generated! Enter it below.', 'success', 'lock_reset');
      openResetStep({ email: data.email || id, message: data.message, devCode: data.devCode });
    } catch (err) {
      DS.setBusy(forgotBtn, false);
      showErr(fpFeedback, err.message || 'Could not start password reset.');
    }
  });

  resetForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErr(resetFeedback);
    const code = resetCode.value.replace(/\D/g, '');
    const pw = resetPassword.value;
    const confirm = resetConfirm.value;
    if (code.length !== 6) { showErr(resetFeedback, 'Enter the 6-digit reset code.'); return; }
    if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
      showErr(resetFeedback, 'New password must be at least 8 characters and include letters and numbers.'); return;
    }
    if (pw !== confirm) { showErr(resetFeedback, 'Passwords do not match.'); return; }
    DS.setBusy(resetBtn, true);
    try {
      const data = await DS.api('/api/auth/reset-password', {
        method: 'POST',
        body: { email: pendingResetEmail, code, newPassword: pw, confirmPassword: confirm },
        allow401: true,
      });
      DS.toast('Password updated! Signing you in…', 'success', 'verified_user');
      setTimeout(() => location.replace(data.redirectUrl || data.user.home || '/app/dashboard.html'), 250);
    } catch (err) {
      DS.setBusy(resetBtn, false);
      showErr(resetFeedback, err.message || 'Could not reset password.');
    }
  });

  resetResendBtn.addEventListener('click', async () => {
    if (!pendingResetEmail || resetResendBtn.disabled) return;
    clearErr(resetFeedback);
    try {
      const data = await DS.api('/api/auth/forgot-password', { method: 'POST', body: { email: pendingResetEmail }, allow401: true });
      if (data.devCode) {
        resetDevBanner.hidden = false;
        resetDevValue.textContent = data.devCode;
      }
      DS.toast(data.message, 'info', 'mail');
      startResetResendCooldown(30);
    } catch (err) {
      showErr(resetFeedback, err.message || 'Could not resend reset code.');
    }
  });
})();
