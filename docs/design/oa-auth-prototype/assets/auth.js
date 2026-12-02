/* ===========================================================
   OA 认证演示 - 交互逻辑
   纯前端模拟：账号存在 localStorage，验证码固定值
   对接真实后端时，只需替换 DB.* 里的几个函数为 fetch 调用
   =========================================================== */

(function () {
  'use strict';

  /* ---------------- 通用工具 ---------------- */

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const DEMO_CODE = '8888';        // 短信验证码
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

  const DB_KEY = 'oa_demo_users';
  const SESSION_KEY = 'oa_demo_session';

  const SEED = [
    { account: 'admin', name: '张管理', phone: '13800138000', dept: '信息中心', pwd: '123456', role: '系统管理员' },
    { account: 'lawyer01', name: '李律师', phone: '13900139000', dept: '诉讼一部', pwd: '123456', role: '普通用户' }
  ];

  /* ---------------- 数据层（替换这里即接后端） ---------------- */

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
        u.account.toLowerCase() === v || u.phone === v
      ) || null;
    },
    byPhone(phone) {
      return DB.users().find(u => u.phone === phone) || null;
    },
    login(account, pwd) {
      const u = DB.byAccount(account);
      if (!u) return { ok: false, msg: '工号或手机号不存在，请确认后重试' };
      if (u.pwd !== pwd) return { ok: false, msg: '密码不正确，请重新输入（连续 5 次错误将锁定 15 分钟）' };
      return { ok: true, user: u };
    },
    session() {
      const raw = store.get(SESSION_KEY);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch (e) { return null; }
    },
    setSession(u) {
      store.set(SESSION_KEY, JSON.stringify({ account: u.account, name: u.name, dept: u.dept, role: u.role, at: Date.now() }));
    },
    clearSession() { store.del(SESSION_KEY); }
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
    const wrap = input.closest('.control');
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

    const rnd = () => Math.random() > 0.52;

    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const inFinder =
          (x < 8 && y < 8) ||
          (x > cells - 9 && y < 8) ||
          (x < 8 && y > cells - 9);
        if (inFinder) continue;
        if (rnd()) ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }

    // 三个定位角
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

    // 中心 logo 留白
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

    if (accForm) {
      accForm.addEventListener('submit', e => {
        e.preventDefault();
        hideNotice(accNotice);

        const acc = accInput.value.trim();
        const pwd = pwdInput.value;
        const cap = capInput.value.trim();

        if (!acc) return fail('请输入工号或手机号', accInput);
        if (!pwd) return fail('请输入登录密码', pwdInput);
        if (pwd.length < 6) return fail('密码长度不足 6 位', pwdInput);
        if (!cap) return fail('请输入图形验证码', capInput);
        if (!captchaOK(capInput)) {
          newCaptcha(capImg);
          capInput.value = '';
          return fail('图形验证码不正确，已刷新，请重新输入', capInput);
        }

        const r = DB.login(acc, pwd);
        if (!r.ok) {
          newCaptcha(capImg);
          capInput.value = '';
          return fail(r.msg, pwdInput);
        }

        loading(accBtn, true, '登录中');
        DB.setSession(r.user);
        setTimeout(() => {
          location.href = 'dashboard.html?u=' + encodeURIComponent(r.user.account);
        }, 620);

        function fail(msg, input) {
          notice(accNotice, 'error', msg);
          markError(input, true);
          input.focus();
        }
      });
    }

    /* --- 短信验证码登录 --- */
    const smsForm = $('#form-sms');
    const smsPhone = $('#sms-phone');
    const smsCode = $('#sms-code');
    const smsBtn = $('#btn-sms');
    const sendBtn = $('#btn-send-code');
    const smsNotice = $('#notice-sms');

    [smsPhone, smsCode].forEach(clearOnInput);

    if (sendBtn) {
      sendBtn.addEventListener('click', () => {
        hideNotice(smsNotice);
        const p = smsPhone.value.trim();
        if (!/^1[3-9]\d{9}$/.test(p)) {
          markError(smsPhone, true);
          return notice(smsNotice, 'error', '请输入正确的 11 位手机号');
        }
        const u = DB.byPhone(p);
        if (!u) {
          markError(smsPhone, true);
          return notice(smsNotice, 'error', '该手机号尚未绑定 OA 账号，请联系管理员');
        }
        countdown(sendBtn, 60, '获取验证码');
        notice(smsNotice, 'info', '验证码已发送至 ' + p.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2') + '，演示环境固定为 <b>' + DEMO_CODE + '</b>');
        smsCode.focus();
      });
    }

    if (smsForm) {
      smsForm.addEventListener('submit', e => {
        e.preventDefault();
        hideNotice(smsNotice);
        const p = smsPhone.value.trim();
        const c = smsCode.value.trim();

        if (!/^1[3-9]\d{9}$/.test(p)) {
          markError(smsPhone, true);
          return notice(smsNotice, 'error', '请输入正确的 11 位手机号');
        }
        if (c.length !== 4) {
          markError(smsCode, true);
          return notice(smsNotice, 'error', '请输入 4 位短信验证码');
        }
        if (c !== DEMO_CODE) {
          markError(smsCode, true);
          return notice(smsNotice, 'error', '验证码不正确或已过期，请重新获取');
        }

        const u = DB.byPhone(p);
        if (!u) {
          markError(smsPhone, true);
          return notice(smsNotice, 'error', '该手机号尚未绑定 OA 账号，请联系管理员');
        }

        loading(smsBtn, true, '登录中');
        DB.setSession(u);
        setTimeout(() => {
          location.href = 'dashboard.html?u=' + encodeURIComponent(u.account);
        }, 620);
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

    const maskBtn = $('#btn-qr-reload');
    if (maskBtn) maskBtn.addEventListener('click', startQr);

    // 默认展示账号登录，扫码面板按需初始化
    if (panes.qr) panes.qr.hidden = true;

    /* --- 顶部提示：重置成功 / 未登录 --- */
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
        notice(flash, 'info', '您已安全退出登录。');
      } else if (q.get('need') === '1') {
        notice(flash, 'info', '请先登录后再访问工作台。');
      }
    }

    /* --- 演示参数：index.html?tab=sms|qr 直接切到指定登录方式 --- */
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

    let target = null;   // 正在重置的账号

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
      steps.forEach(s => s.classList.add('is-done'));
      steps.forEach(s => s.classList.remove('is-active'));
      Object.keys(panels).forEach(k => { panels[k].hidden = true; });
      if (donePanel) donePanel.hidden = false;
    }

    /* --- 第一步：验证身份 --- */
    const phoneInput = $('#fp-phone');
    const s1Notice = $('#notice-step1');
    const s1Btn = $('#btn-step1');

    // 身份验证方式切换
    $$('input[name="verify-way"]', root).forEach(r => {
      r.addEventListener('change', () => {
        const byMail = r.value === 'mail' && r.checked;
        const label = $('#fp-identity-label');
        const input = $('#fp-phone');
        if (label) label.textContent = byMail ? '企业邮箱' : '手机号';
        if (input) {
          input.value = '';
          input.placeholder = byMail ? 'name@firm.com' : '请输入登录时绑定的手机号';
          input.type = byMail ? 'email' : 'tel';
          input.maxLength = byMail ? 60 : 11;
          input.inputMode = byMail ? 'email' : 'numeric';
        }
        hideNotice(s1Notice);
      });
    });

    if (phoneInput) clearOnInput(phoneInput);

    if (s1Btn) {
      s1Btn.addEventListener('click', () => {
        hideNotice(s1Notice);
        const way = ($('input[name="verify-way"]:checked', root) || {}).value || 'phone';
        const v = phoneInput.value.trim();

        if (way === 'phone') {
          if (!/^1[3-9]\d{9}$/.test(v)) {
            markError(phoneInput, true);
            return notice(s1Notice, 'error', '请输入正确的 11 位手机号');
          }
          const u = DB.byPhone(v);
          if (!u) {
            markError(phoneInput, true);
            return notice(s1Notice, 'error', '该手机号未开通 OA 账号，请检查或联系管理员');
          }
          target = u;
        } else {
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
            markError(phoneInput, true);
            return notice(s1Notice, 'error', '请输入正确的企业邮箱地址');
          }
          // 演示环境：邮箱不校验存在性，统一进入下一步
          target = { account: v.split('@')[0], phone: '' };
        }

        const masked = way === 'phone'
          ? v.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2')
          : v.replace(/^(.)(.*)(@.*)$/, (m, a, b, c) => a + '*'.repeat(Math.min(b.length, 4)) + c);

        $('#fp-target').textContent = masked;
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

    function otpValue() { return otpInputs.map(i => i.value).join(''); }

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

    // 返回上一步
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
          const users = DB.users();
          const hit = users.find(u =>
            (target.phone && u.phone === target.phone) ||
            u.account.toLowerCase() === String(target.account).toLowerCase()
          );
          if (hit) {
            hit.pwd = p1;
            DB.save(users);
          }
          loading(s3Btn, false);
          done();
          const back = $('#btn-back-login');
          if (back) {
            back.href = 'index.html?reset=ok&u=' + encodeURIComponent((hit && hit.account) || target.account || '');
          }
        }, 560);
      });
    }

    /* --- 演示参数：forgot-password.html?step=2|3 直接跳到指定步骤 --- */
    const wantStep = Number(new URLSearchParams(location.search).get('step'));
    if (wantStep === 2 || wantStep === 3) {
      go(wantStep);
      if (wantStep === 2) startOtpCountdown();
    }
  }

  /* ===========================================================
     页面：开通账号（注册）
     =========================================================== */

  function initRegister() {
    const form = $('#form-register');
    if (!form) return;

    const f = {
      account: $('#reg-account'),
      name: $('#reg-name'),
      phone: $('#reg-phone'),
      dept: $('#reg-dept'),
      pwd: $('#reg-password'),
      pwd2: $('#reg-confirm'),
      cap: $('#reg-captcha')
    };
    const agree = $('#reg-agree');

    const capImg = $('#reg-captcha-img');
    const noticeEl = $('#notice-register');
    const btn = $('#btn-register');

    newCaptcha(capImg);
    if (capImg) capImg.addEventListener('click', () => newCaptcha(capImg));
    bindStrength(f.pwd, $('#reg-strength'));
    bindReveal($('#reg-toggle-pwd'), f.pwd);
    Object.keys(f).forEach(k => clearOnInput(f[k]));

    function fail(msg, input) {
      notice(noticeEl, 'error', msg);
      markError(input, true);
      input.focus();
    }

    if (btn) {
      btn.addEventListener('click', e => {
        e.preventDefault();
        hideNotice(noticeEl);

        const account = f.account.value.trim();
        const name = f.name.value.trim();
        const phone = f.phone.value.trim();
        const dept = f.dept.value;
        const pwd = f.pwd.value;
        const pwd2 = f.pwd2.value;
        const cap = f.cap.value.trim();

        if (!/^[a-zA-Z0-9._-]{3,20}$/.test(account)) {
          return fail('工号需为 3–20 位字母、数字或 . _ -', f.account);
        }
        if (name.length < 2) return fail('请输入真实姓名', f.name);
        if (!/^1[3-9]\d{9}$/.test(phone)) return fail('请输入正确的 11 位手机号', f.phone);
        if (!dept) return fail('请选择所属部门', f.dept);
        if (pwd.length < 8) return fail('密码至少 8 位', f.pwd);
        if (!/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) return fail('密码需同时包含字母和数字', f.pwd);
        if (pwd !== pwd2) return fail('两次输入的密码不一致', f.pwd2);
        if (!captchaOK(f.cap)) {
          newCaptcha(capImg);
          f.cap.value = '';
          return fail('图形验证码不正确，已刷新', f.cap);
        }
        if (agree && !agree.checked) {
          return fail('请先阅读并同意《信息系统使用与保密承诺》', agree);
        }

        const users = DB.users();
        if (users.some(u => u.account.toLowerCase() === account.toLowerCase())) {
          return fail('该工号已存在，请直接登录或联系管理员', f.account);
        }
        if (users.some(u => u.phone === phone)) {
          return fail('该手机号已绑定其他账号', f.phone);
        }

        loading(btn, true, '提交中');
        setTimeout(() => {
          users.push({ account, name, phone, dept, pwd, role: '普通用户', pending: true });
          DB.save(users);
          loading(btn, false);

          const box = $('#register-done');
          if (box) {
            form.hidden = true;
            $('.head', box).hidden = false;
            box.hidden = false;
            $('#done-account').textContent = account;
          } else {
            notice(noticeEl, 'success', '申请已提交，待管理员审批后即可登录。');
          }
        }, 620);
      });
    }
  }

  /* ===========================================================
     页面：工作台（登录守卫）
     =========================================================== */

  function initDashboard() {
    const app = $('#app');
    if (!app) return;

    const q = new URLSearchParams(location.search);
    let s = DB.session();

    // 存储被禁用时用 URL 参数兜底
    if (!s) {
      const u = q.get('u');
      if (u) {
        const user = DB.byAccount(u);
        if (user) {
          s = { account: user.account, name: user.name, dept: user.dept, role: user.role };
          DB.setSession(user);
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
        DB.clearSession();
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
