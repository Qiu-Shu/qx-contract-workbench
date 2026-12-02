/* ===========================================================
   法律工作 Agent · 登录 / 注册 / 找回密码
   纯前端演示：账号存在 localStorage，验证码为固定值
   对接真实 DSH 服务只改 DSH 对象里的方法，页面不用动
   =========================================================== */

(function () {
  'use strict';

  /* ---------------- 通用工具 ---------------- */

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const DEMO_CODE = '8888';        // 登录 / 注册验证码
  const DEMO_OTP = '888888';       // 找回密码分格验证码
  const QR_TTL = 90;               // 二维码有效期（秒）

  /* 存储兜底：某些浏览器 file:// 下禁用 localStorage */
  const mem = {};
  const store = {
    get(k) {
      try { return localStorage.getItem(k); } catch (e) { return mem[k] || null; }
    },
    set(k, v) {
      try { localStorage.setItem(k, v); } catch (e) { mem[k] = v; }
    },
    del(k) {
      try { localStorage.removeItem(k); } catch (e) { delete mem[k]; }
    }
  };

  const DB_KEY = 'legal_agent_users';
  const SESSION_KEY = 'legal_agent_session';

  const SEED = [
    {
      account: 'admin@dsh.local', email: 'admin@dsh.local', phone: '13800138000',
      name: '张管理', dept: '工作区管理员', pwd: '123456', role: '系统管理员'
    },
    {
      account: 'lawyer01@dsh.local', email: 'lawyer01@dsh.local', phone: '13900139000',
      name: '李律师', dept: '诉讼一部', pwd: '123456', role: '普通用户'
    }
  ];

  const isEmail = v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v).trim());
  const isPhone = v => /^1[3-9]\d{9}$/.test(String(v).trim());
  const isAccount = v => isEmail(v) || isPhone(v);

  const maskAccount = v => {
    const s = String(v).trim();
    if (isEmail(s)) {
      return s.replace(/^(.)(.*)(@.*)$/, (m, a, b, c) => a + '*'.repeat(Math.min(b.length, 4)) + c);
    }
    return s.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2');
  };

  /* ---------------- 数据层（接后端时连同 DSH 一起替换） ---------------- */

  const DB = {
    users() {
      const raw = store.get(DB_KEY);
      if (!raw) {
        store.set(DB_KEY, JSON.stringify(SEED));
        return SEED.slice();
      }
      try { return JSON.parse(raw); } catch (e) { return SEED.slice(); }
    },
    save(users) { store.set(DB_KEY, JSON.stringify(users)); },

    byAccount(val) {
      const v = String(val).trim().toLowerCase();
      return DB.users().find(u =>
        String(u.account || '').toLowerCase() === v ||
        String(u.email || '').toLowerCase() === v ||
        u.phone === v
      ) || null;
    },
    byPhone(phone) {
      return DB.users().find(u => u.phone === String(phone).trim()) || null;
    },
    byEmail(email) {
      const v = String(email).trim().toLowerCase();
      return DB.users().find(u => String(u.email || '').toLowerCase() === v) || null;
    },

    login(account, pwd) {
      const u = DB.byAccount(account);
      if (!u) return { ok: false, msg: '该邮箱或手机号尚未开通工作区，请检查后重试' };
      if (u.pwd !== pwd) return { ok: false, msg: '密码不正确，请重新输入（连续 5 次错误将暂时锁定）' };
      return { ok: true, user: u };
    },

    session() {
      const raw = store.get(SESSION_KEY);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch (e) { return null; }
    },
    setSession(u) {
      store.set(SESSION_KEY, JSON.stringify({
        account: u.account, name: u.name, dept: u.dept, role: u.role, at: Date.now()
      }));
    },
    clearSession() { store.del(SESSION_KEY); }
  };

  /* ===========================================================
     DSH 对接层：接后端只改这一块
     =========================================================== */

  const DSH = {
    baseUrl: '',
    // 登录成功后跳转的真实 DSH 地址；留空则进本地演示工作区
    // 例：'https://dsh.your-domain.com'
    entryUrl: '',

    async login(account, password) {
      return DB.login(account, password);
    },
    session() { return DB.session(); },
    setSession(user) { DB.setSession(user); },
    clearSession() { DB.clearSession(); },
    byAccount(val) { return DB.byAccount(val); },
    byPhone(phone) { return DB.byPhone(phone); },
    byEmail(email) { return DB.byEmail(email); },
    users() { return DB.users(); },
    save(users) { DB.save(users); },

    // 登录成功后的落点：填了 entryUrl 就跳真实 DSH，否则回本地演示工作区
    buildEntryUrl(user) {
      if (this.entryUrl) return this.entryUrl;
      return 'dashboard.html?u=' + encodeURIComponent(user.account);
    },

    async sendMessage(payload) {
      // TODO: POST `${DSH.baseUrl}/chat`，把 payload.message / workspaceId 传过去
      return { ok: false, msg: '尚未接入 DSH 后端' };
    }
  };

  /* ---------------- 提示条 ---------------- */

  function notice(el, type, html) {
    if (!el) return;
    el.className = 'notice notice--' + type;
    el.innerHTML = icon(type) + '<div>' + html + '</div>';
    el.hidden = false;
  }
  function hideNotice(el) { if (el) el.hidden = true; }

  function icon(type) {
    if (type === 'error') {
      return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>';
    }
    if (type === 'success') {
      return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/></svg>';
    }
    return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';
  }

  /* ---------------- 图形验证码 ---------------- */

  const CAPTCHA_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXY3456789';
  let captchaValue = '';

  function newCaptcha(el) {
    let s = '';
    for (let i = 0; i < 4; i++) {
      s += CAPTCHA_CHARS[Math.floor(Math.random() * CAPTCHA_CHARS.length)];
    }
    captchaValue = s;
    if (el) {
      el.textContent = s;
      el.style.transform = 'rotate(' + (Math.random() * 3 - 1.5).toFixed(2) + 'deg)';
    }
    return s;
  }

  function captchaOK(input) {
    if (!input) return true;
    return String(input.value).trim().toUpperCase() === captchaValue;
  }

  /* ---------------- 密码强度 ---------------- */

  function strengthOf(pwd) {
    let score = 0;
    if (pwd.length >= 8) score++;
    if (pwd.length >= 12) score++;
    if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) score++;
    if (/\d/.test(pwd)) score++;
    if (/[^A-Za-z0-9]/.test(pwd)) score++;
    return Math.min(4, Math.max(pwd.length ? 1 : 0, score - 1));
  }

  const STRENGTH_TEXT = ['', '弱', '中', '强', '很强'];

  function bindStrength(input, box) {
    if (!input || !box) return;
    const txt = $('.strength__text span:last-child', box);
    const upd = () => {
      const lv = strengthOf(input.value);
      box.dataset.level = String(lv);
      if (txt) txt.textContent = input.value ? '密码强度：' + STRENGTH_TEXT[lv] : '';
    };
    input.addEventListener('input', upd);
    upd();
  }

  /* ---------------- 倒计时 ---------------- */

  function countdown(btn, seconds, label) {
    let left = seconds;
    btn.disabled = true;
    btn.textContent = left + 's 后重发';
    const t = setInterval(() => {
      left--;
      if (left <= 0) {
        clearInterval(t);
        btn.disabled = false;
        btn.textContent = label;
        return;
      }
      btn.textContent = left + 's 后重发';
    }, 1000);
  }

  /* ---------------- 密码可见切换 ---------------- */

  function bindReveal(btn, input) {
    if (!btn || !input) return;
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      btn.innerHTML = show
        ? '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12s3.6-6 9-6 9 6 9 6-3.6 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.6"/><path d="M4 4l16 16"/></svg>'
        : '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12s3.6-6 9-6 9 6 9 6-3.6 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.6"/></svg>';
    });
  }

  /* ---------------- 按钮 loading ---------------- */

  function loading(btn, on, text) {
    if (!btn) return;
    if (on) {
      btn.dataset.text = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<i class="btn__spinner"></i>' + (text || '处理中');
    } else {
      btn.disabled = false;
      btn.textContent = btn.dataset.text || text || '提交';
    }
  }

  /* ---------------- 字段错误标记 ---------------- */

  function markError(input, isErr) {
    if (!input) return;
    const wrap = input.closest && input.closest('.control');
    if (wrap) wrap.classList.toggle('is-error', !!isErr);
  }

  function clearOnInput(input) {
    if (!input) return;
    input.addEventListener('input', () => markError(input, false));
  }

  /* ---------------- 二维码（Canvas 绘制） ---------------- */

  function drawQR(canvas) {
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext('2d');
    const size = 162;
    const cells = 25;
    const cell = size / cells;

    canvas.width = size;
    canvas.height = size;

    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#101b2b';

    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const inFinder =
          (x < 8 && y < 8) ||
          (x > cells - 9 && y < 8) ||
          (x < 8 && y > cells - 9);
        if (inFinder) continue;
        if (Math.random() > 0.52) ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }

    const finder = (ox, oy) => {
      ctx.fillStyle = '#101b2b';
      ctx.fillRect(ox * cell, oy * cell, 7 * cell, 7 * cell);
      ctx.fillStyle = '#fff';
      ctx.fillRect((ox + 1) * cell, (oy + 1) * cell, 5 * cell, 5 * cell);
      ctx.fillStyle = '#101b2b';
      ctx.fillRect((ox + 2) * cell, (oy + 2) * cell, 3 * cell, 3 * cell);
    };
    finder(0, 0);
    finder(cells - 7, 0);
    finder(0, cells - 7);

    ctx.fillStyle = '#fff';
    ctx.fillRect(size / 2 - 14, size / 2 - 14, 28, 28);
    ctx.fillStyle = '#16528c';
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 11, 0, Math.PI * 2);
    ctx.fill();
  }

  /* ===========================================================
     页面：登录
     =========================================================== */

  function initLogin() {
    const page = $('#form-login');
    if (!page) return;

    const tabs = $$('.tab');
    const panes = { account: $('#pane-account'), sms: $('#pane-sms'), qr: $('#pane-qr') };

    /* --- 标签切换 --- */
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        tabs.forEach(t => {
          const on = t === tab;
          t.classList.toggle('is-active', on);
          t.setAttribute('aria-selected', String(on));
        });
        Object.keys(panes).forEach(k => {
          if (panes[k]) panes[k].hidden = k !== tab.dataset.tab;
        });
        if (tab.dataset.tab === 'qr') startQr();
      });
    });

    /* --- 账号密码登录 --- */
    const accForm = $('#form-account');
    const accInput = $('#acc-account');
    const pwdInput = $('#acc-password');
    const capInput = $('#acc-captcha');
    const capImg = $('#captcha-img');
    const accNotice = $('#notice-account');
    const accBtn = $('#btn-account');

    newCaptcha(capImg);
    if (capImg) capImg.addEventListener('click', () => newCaptcha(capImg));
    bindReveal($('#toggle-pwd'), pwdInput);
    [accInput, pwdInput, capInput].forEach(clearOnInput);

    function failAcc(msg, input) {
      notice(accNotice, 'error', msg);
      markError(input, true);
      if (input && input.focus) input.focus();
    }

    if (accForm) {
      accForm.addEventListener('submit', e => {
        e.preventDefault();
        hideNotice(accNotice);

        const acc = accInput.value.trim();
        const pwd = pwdInput.value;
        const cap = capInput.value.trim();

        if (!acc) return failAcc('请输入邮箱或手机号', accInput);
        if (!isAccount(acc)) return failAcc('请输入正确的邮箱或 11 位手机号', accInput);
        if (!pwd) return failAcc('请输入登录密码', pwdInput);
        if (pwd.length < 6) return failAcc('密码长度不足 6 位', pwdInput);
        if (!cap) return failAcc('请输入图形验证码', capInput);
        if (!captchaOK(capInput)) {
          newCaptcha(capImg);
          capInput.value = '';
          return failAcc('图形验证码不正确，已刷新，请重新输入', capInput);
        }

        const r = DB.login(acc, pwd);
        if (!r.ok) {
          newCaptcha(capImg);
          capInput.value = '';
          return failAcc(r.msg, pwdInput);
        }

        loading(accBtn, true, '登录中');
        DSH.setSession(r.user);
        setTimeout(() => { location.href = DSH.buildEntryUrl(r.user); }, 620);
      });
    }

    /* --- 验证码登录 --- */
    const smsForm = $('#form-sms');
    const smsAccount = $('#sms-account');
    const smsCode = $('#sms-code');
    const smsBtn = $('#btn-sms');
    const sendBtn = $('#btn-send-code');
    const smsNotice = $('#notice-sms');

    [smsAccount, smsCode].forEach(clearOnInput);

    if (sendBtn) {
      sendBtn.addEventListener('click', () => {
        hideNotice(smsNotice);
        const v = smsAccount.value.trim();
        if (!isAccount(v)) {
          markError(smsAccount, true);
          return notice(smsNotice, 'error', '请输入正确的邮箱或 11 位手机号');
        }
        const u = DSH.byAccount(v);
        if (!u) {
          markError(smsAccount, true);
          return notice(smsNotice, 'error', '该账号尚未开通工作区，请先申请开通');
        }
        countdown(sendBtn, 60, '获取验证码');
        notice(smsNotice, 'info',
          '验证码已发送至 ' + maskAccount(v) + '，演示环境固定为 <b>' + DEMO_CODE + '</b>');
        smsCode.focus();
      });
    }

    if (smsForm) {
      smsForm.addEventListener('submit', e => {
        e.preventDefault();
        hideNotice(smsNotice);
        const v = smsAccount.value.trim();
        const c = smsCode.value.trim();

        if (!isAccount(v)) {
          markError(smsAccount, true);
          return notice(smsNotice, 'error', '请输入正确的邮箱或 11 位手机号');
        }
        if (c.length !== 4) {
          markError(smsCode, true);
          return notice(smsNotice, 'error', '请输入 4 位验证码');
        }
        if (c !== DEMO_CODE) {
          markError(smsCode, true);
          return notice(smsNotice, 'error', '验证码不正确或已过期，请重新获取');
        }

        const u = DSH.byAccount(v);
        if (!u) {
          markError(smsAccount, true);
          return notice(smsNotice, 'error', '该账号尚未开通工作区，请先申请开通');
        }

        loading(smsBtn, true, '登录中');
        DSH.setSession(u);
        setTimeout(() => { location.href = DSH.buildEntryUrl(u); }, 620);
      });
    }

    /* --- 扫码登录 --- */
    const canvas = $('#qr-canvas');
    const qrBox = $('#qr-box');
    const qrStatus = $('#qr-status');
    let qrTimer = null;

    function startQr() {
      if (!canvas) return;
      clearInterval(qrTimer);
      qrBox.classList.remove('is-expired');
      drawQR(canvas);

      let left = QR_TTL;
      if (qrStatus) qrStatus.textContent = left + ' 秒后失效';

      qrTimer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(qrTimer);
          qrBox.classList.add('is-expired');
          if (qrStatus) qrStatus.textContent = '二维码已失效';
          return;
        }
        if (qrStatus) qrStatus.textContent = left + ' 秒后失效';
      }, 1000);
    }

    const refresh = $('#btn-qr-refresh');
    if (refresh) refresh.addEventListener('click', startQr);
    const reload = $('#btn-qr-reload');
    if (reload) reload.addEventListener('click', startQr);

    if (panes.qr) panes.qr.hidden = true;

    /* --- 顶部提示 --- */
    const flash = $('#notice-flash');
    const q = new URLSearchParams(location.search);
    if (flash) {
      if (q.get('reset') === 'ok') {
        notice(flash, 'success', '密码已重置，请使用新密码登录。');
        if (accInput && q.get('u')) {
          accInput.value = q.get('u');
          pwdInput.focus();
        }
      } else if (q.get('logout') === '1') {
        notice(flash, 'info', '你已退出登录。');
      } else if (q.get('need') === '1') {
        notice(flash, 'info', '请先登录后再进入工作区。');
      }
    }

    /* --- 演示参数：index.html?tab=sms|qr --- */
    const wantTab = q.get('tab');
    if (wantTab) {
      const t = tabs.find(x => x.dataset.tab === wantTab);
      if (t) t.click();
    }
  }

  /* ===========================================================
     页面：找回密码（三步向导）
     =========================================================== */

  function initForgot() {
    const root = $('#forgot');
    if (!root) return;

    const steps = $$('.step', root);
    const panels = { 1: $('#step-1'), 2: $('#step-2'), 3: $('#step-3') };
    const donePanel = $('#step-done');

    let target = null;

    function go(n) {
      steps.forEach(s => {
        const i = Number(s.dataset.step);
        s.classList.toggle('is-active', i === n);
        s.classList.toggle('is-done', i < n);
      });
      Object.keys(panels).forEach(k => { panels[k].hidden = Number(k) !== n; });
      if (donePanel) donePanel.hidden = true;
    }

    function done() {
      steps.forEach(s => { s.classList.add('is-done'); s.classList.remove('is-active'); });
      Object.keys(panels).forEach(k => { panels[k].hidden = true; });
      if (donePanel) donePanel.hidden = false;
    }

    /* --- 第一步：验证身份 --- */
    const idInput = $('#fp-account');
    const s1Notice = $('#notice-step1');
    const s1Btn = $('#btn-step1');

    $$('input[name="verify-way"]', root).forEach(r => {
      r.addEventListener('change', () => {
        if (!r.checked) return;
        const byMail = r.value === 'mail';
        const label = $('#fp-identity-label');
        if (label) label.textContent = byMail ? '邮箱' : '手机号';
        if (idInput) {
          idInput.value = '';
          idInput.placeholder = byMail ? '请输入注册时绑定的邮箱' : '请输入注册时绑定的手机号';
          idInput.type = byMail ? 'email' : 'tel';
          idInput.maxLength = byMail ? 60 : 11;
          idInput.inputMode = byMail ? 'email' : 'numeric';
        }
        hideNotice(s1Notice);
      });
    });

    if (idInput) clearOnInput(idInput);

    if (s1Btn) {
      s1Btn.addEventListener('click', () => {
        hideNotice(s1Notice);
        const way = ($('input[name="verify-way"]:checked', root) || {}).value || 'phone';
        const v = idInput.value.trim();

        if (way === 'phone') {
          if (!isPhone(v)) {
            markError(idInput, true);
            return notice(s1Notice, 'error', '请输入正确的 11 位手机号');
          }
          const u = DB.byPhone(v);
          if (!u) {
            markError(idInput, true);
            return notice(s1Notice, 'error', '该手机号未绑定工作区账号，请检查或联系管理员');
          }
          target = u;
        } else {
          if (!isEmail(v)) {
            markError(idInput, true);
            return notice(s1Notice, 'error', '请输入正确的邮箱地址');
          }
          const u = DB.byEmail(v);
          if (!u) {
            markError(idInput, true);
            return notice(s1Notice, 'error', '该邮箱未绑定工作区账号，请检查或联系管理员');
          }
          target = u;
        }

        $('#fp-target').textContent = maskAccount(v);
        go(2);
        startOtpCountdown();
        const first = $('.otp input', root);
        if (first) first.focus();
      });
    }

    /* --- 第二步：验证码 --- */
    const otpInputs = $$('.otp input', root);
    otpInputs.forEach((inp, i) => {
      inp.addEventListener('input', () => {
        inp.value = inp.value.replace(/\D/g, '').slice(0, 1);
        inp.classList.toggle('is-filled', !!inp.value);
        if (inp.value && i < otpInputs.length - 1) otpInputs[i + 1].focus();
      });
      inp.addEventListener('keydown', e => {
        if (e.key === 'Backspace' && !inp.value && i > 0) otpInputs[i - 1].focus();
      });
      inp.addEventListener('paste', e => {
        const text = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
        if (!text) return;
        e.preventDefault();
        otpInputs.forEach((box, idx) => {
          box.value = text[idx] || '';
          box.classList.toggle('is-filled', !!box.value);
        });
        otpInputs[Math.min(text.length, otpInputs.length - 1)].focus();
      });
    });

    const otpValue = () => otpInputs.map(i => i.value).join('');

    let otpTimer = null;
    const resend = $('#btn-otp-resend');
    function startOtpCountdown() {
      if (!resend) return;
      clearInterval(otpTimer);
      countdown(resend, 60, '重新发送');
    }
    if (resend) {
      resend.addEventListener('click', () => {
        otpInputs.forEach(i => { i.value = ''; i.classList.remove('is-filled'); });
        otpInputs[0].focus();
        startOtpCountdown();
      });
    }

    const s2Notice = $('#notice-step2');
    const s2Btn = $('#btn-step2');

    if (s2Btn) {
      s2Btn.addEventListener('click', () => {
        hideNotice(s2Notice);
        const v = otpValue();
        if (v.length !== 6) return notice(s2Notice, 'error', '请输入完整的 6 位验证码');
        if (v !== DEMO_OTP) {
          return notice(s2Notice, 'error', '验证码不正确，请重新输入（演示环境固定为 ' + DEMO_OTP + '）');
        }
        go(3);
        const np = $('#new-password');
        if (np) np.focus();
      });
    }

    $$('[data-back]', root).forEach(b => {
      b.addEventListener('click', () => go(Number(b.dataset.back)));
    });

    /* --- 第三步：设置新密码 --- */
    const np = $('#new-password');
    const np2 = $('#confirm-password');
    bindStrength(np, $('#new-strength'));
    [np, np2].forEach(clearOnInput);

    const s3Notice = $('#notice-step3');
    const s3Btn = $('#btn-step3');

    if (s3Btn) {
      s3Btn.addEventListener('click', () => {
        hideNotice(s3Notice);
        const p1 = np.value;
        const p2 = np2.value;

        if (p1.length < 8) {
          markError(np, true);
          return notice(s3Notice, 'error', '新密码至少 8 位');
        }
        if (!/[A-Za-z]/.test(p1) || !/\d/.test(p1)) {
          markError(np, true);
          return notice(s3Notice, 'error', '新密码需同时包含字母和数字');
        }
        if (p1 !== p2) {
          markError(np2, true);
          return notice(s3Notice, 'error', '两次输入的密码不一致');
        }
        if (target && target.pwd && p1 === target.pwd) {
          markError(np, true);
          return notice(s3Notice, 'error', '新密码不能与原密码相同');
        }

        loading(s3Btn, true, '提交中');
        setTimeout(() => {
          const users = DSH.users();
          const hit = users.find(u =>
            (target.account && String(u.account).toLowerCase() === String(target.account).toLowerCase()) ||
            (target.phone && u.phone === target.phone) ||
            (target.email && String(u.email || '').toLowerCase() === String(target.email).toLowerCase())
          );
          if (hit) {
            hit.pwd = p1;
            DSH.save(users);
          }
          loading(s3Btn, false);
          done();
          const back = $('#btn-back-login');
          if (back) {
            back.href = 'index.html?reset=ok&u=' + encodeURIComponent((hit && hit.account) || '');
          }
        }, 560);
      });
    }

    /* --- 演示参数：forgot-password.html?step=2|3 --- */
    const wantStep = Number(new URLSearchParams(location.search).get('step'));
    if (wantStep === 2 || wantStep === 3) {
      go(wantStep);
      if (wantStep === 2) startOtpCountdown();
    }
  }

  /* ===========================================================
     页面：申请开通
     =========================================================== */

  function initRegister() {
    const form = $('#form-register');
    if (!form) return;

    const f = {
      name: $('#reg-name'),
      account: $('#reg-account'),
      code: $('#reg-code'),
      pwd: $('#reg-password'),
      pwd2: $('#reg-confirm')
    };
    const agree = $('#reg-agree');
    const sendBtn = $('#reg-send-code');
    const noticeEl = $('#notice-register');
    const btn = $('#btn-register');

    bindStrength(f.pwd, $('#reg-strength'));
    bindReveal($('#reg-toggle-pwd'), f.pwd);
    Object.keys(f).forEach(k => clearOnInput(f[k]));

    function fail(msg, input) {
      notice(noticeEl, 'error', msg);
      markError(input, true);
      if (input && input.focus) input.focus();
    }

    if (sendBtn) {
      sendBtn.addEventListener('click', () => {
        hideNotice(noticeEl);
        const v = f.account.value.trim();
        if (!isAccount(v)) {
          return fail('请输入正确的邮箱或 11 位手机号', f.account);
        }
        if (DSH.byAccount(v)) {
          return fail('该账号已开通，请直接登录或使用找回密码', f.account);
        }
        countdown(sendBtn, 60, '获取验证码');
        notice(noticeEl, 'info', '验证码已发送至 ' + maskAccount(v) + '，演示环境固定为 <b>' + DEMO_CODE + '</b>');
        f.code.focus();
      });
    }

    if (btn) {
      btn.addEventListener('click', e => {
        e.preventDefault();
        hideNotice(noticeEl);

        const name = f.name.value.trim();
        const account = f.account.value.trim();
        const code = f.code.value.trim();
        const pwd = f.pwd.value;
        const pwd2 = f.pwd2.value;

        if (name.length < 2) return fail('请输入真实姓名', f.name);
        if (!isAccount(account)) return fail('请输入正确的邮箱或 11 位手机号', f.account);
        if (DSH.byAccount(account)) return fail('该账号已开通，请直接登录或使用找回密码', f.account);
        if (code.length !== 4) return fail('请输入 4 位验证码', f.code);
        if (code !== DEMO_CODE) return fail('验证码不正确，请重新获取（演示环境固定为 ' + DEMO_CODE + '）', f.code);
        if (pwd.length < 8) return fail('密码至少 8 位', f.pwd);
        if (!/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) return fail('密码需同时包含字母和数字', f.pwd);
        if (pwd !== pwd2) return fail('两次输入的密码不一致', f.pwd2);
        if (agree && !agree.checked) return fail('请先阅读并同意《服务条款与保密承诺》', agree);

        loading(btn, true, '提交中');
        setTimeout(() => {
          const users = DSH.users();
          users.push({
            account: account,
            email: isEmail(account) ? account : '',
            phone: isPhone(account) ? account : '',
            name: name,
            dept: '待分配',
            pwd: pwd,
            role: '普通用户',
            pending: true
          });
          DSH.save(users);
          loading(btn, false);

          const box = $('#register-done');
          if (box) {
            form.hidden = true;
            box.hidden = false;
            const acc = $('#done-account');
            if (acc) acc.textContent = account;
          } else {
            notice(noticeEl, 'success', '申请已提交，待管理员审批后即可登录。');
          }
        }, 620);
      });
    }
  }

  /* ===========================================================
     页面：工作区（登录守卫 + DSH 对话）
     =========================================================== */

  function initDashboard() {
    const app = $('#app');
    if (!app) return;

    const q = new URLSearchParams(location.search);
    let s = DSH.session();

    // 存储被禁用时用 URL 参数兜底
    if (!s) {
      const u = q.get('u');
      if (u) {
        const user = DSH.byAccount(u);
        if (user) {
          s = { account: user.account, name: user.name, dept: user.dept, role: user.role };
          DSH.setSession(user);
        }
      }
    }

    if (!s) {
      location.replace('index.html?need=1');
      return;
    }

    const setText = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
    setText('#user-name', s.name);
    setText('#user-dept', s.dept);
    setText('#user-role', s.role);
    setText('#welcome', s.name + '，欢迎回来');
    const av = $('#user-avatar');
    if (av) av.textContent = String(s.name || '用').slice(-2);

    const out = $('#btn-logout');
    if (out) {
      out.addEventListener('click', () => {
        DSH.clearSession();
        location.href = 'index.html?logout=1';
      });
    }

    // 顶栏时钟
    const clock = $('#clock');
    if (clock) {
      const tick = () => {
        const d = new Date();
        const pad = n => String(n).padStart(2, '0');
        const week = '日一二三四五六'[d.getDay()];
        clock.textContent = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
          ' 星期' + week + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      };
      tick();
      setInterval(tick, 30000);
    }

    // 工作区输入框：统一走 DSH.sendMessage，后续接后端只改 DSH 对接层
    const form = $('#dsh-form');
    const input = $('#dsh-input');
    const messages = $('#dsh-messages');

    const appendMsg = (who, text) => {
      if (!messages) return;
      messages.hidden = false;
      const box = document.createElement('div');
      box.className = 'dsh-msg dsh-msg--' + who;
      box.textContent = text;
      messages.appendChild(box);
      messages.scrollTop = messages.scrollHeight;
    };

    if (form) {
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const text = input ? input.value.trim() : '';
        if (!text) return;
        if (input) input.value = '';
        appendMsg('user', text);

        try {
          const res = await DSH.sendMessage({ message: text, workspaceId: 'default' });
          appendMsg('agent', res && res.ok && res.reply
            ? res.reply
            : '已收到。这条消息会交给内置的 DSH 服务处理，后端接口接上后这里就是它的回复。');
        } catch (err) {
          appendMsg('agent', 'DSH 服务暂时连不上，请稍后重试。');
        }
      });
    }

    const newBtn = $('#dsh-new');
    if (newBtn && messages) {
      newBtn.addEventListener('click', () => {
        messages.innerHTML = '';
        messages.hidden = true;
        if (input) { input.value = ''; input.focus(); }
      });
    }
  }

  /* ---------------- 启动 ---------------- */

  document.addEventListener('DOMContentLoaded', () => {
    const page = document.body.dataset.page;
    if (page === 'login') initLogin();
    if (page === 'forgot') initForgot();
    if (page === 'register') initRegister();
    if (page === 'dashboard') initDashboard();
  });
})();
