// This local-only action deliberately returns a download, never a workspace resource or chat attachment.
window.qxInstallRealnameExport = function(ctx, React) {
  const h = React.createElement;
  const slot = 'sidebar.right.tab.document.actions';
  const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const sessions = ctx.sessions.list;
  const activeSession = () => Object.values(sessions.getSnapshot().byId)
    .find(row => (row.retainedBy?.mainView || 0) > 0)?.id;
  const subscribe = listener => sessions.subscribe(listener);

  async function post(route, body, signal) {
    const response = await fetch('/api/qx-privacy/realname-' + route, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: {'x-qx-privacy': '1', 'content-type': 'application/json'},
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw Object.assign(Error(failure.error || '本机未能处理这份文书，请重新打开 Word 预览后重试。'), {status: response.status});
    }
    return response;
  }

  function Review({plan, choices, onChoice, onSave, onClose, trigger, busy, error}) {
    const dialog = React.useRef(null);
    const headingId = React.useId();
    React.useLayoutEffect(() => {
      const element = dialog.current;
      element.showModal();
      return () => {
        element.close();
        if (trigger.current?.isConnected) trigger.current.focus({preventScroll: true});
      };
    }, []);
    const pending = plan?.occurrences.filter(item => item.status !== 'matched') || [];
    const valid = pending.every(item => {
      const choice = choices[item.id];
      return choice && (choice.action !== 'manual' || choice.value.trim());
    });
    return h('dialog', {ref: dialog, className: 'qx-rn-dialog', 'aria-labelledby': headingId,
      onCancel: event => {event.preventDefault(); onClose();}},
      h('header', null, h('h2', {id: headingId}, plan ? '核对实名副本' : '导出实名副本'),
        plan && h('p', {className: 'qx-rn-file'}, plan.filename)),
      h('div', {className: 'qx-rn-body'},
        error && h('p', {role: 'alert'}, error),
        plan && h('p', {className: 'qx-rn-summary'},
          '已匹配 ' + (plan.occurrences.length - pending.length) + ' 处。请核对以下 ' + pending.length + ' 处。'),
        pending.map((item, index) => {
          const choice = choices[item.id];
          const selected = !choice ? '' : choice.action === 'restore'
            ? 'candidate-' + item.candidates.indexOf(choice.value) : choice.action;
          return h('fieldset', {key: item.id},
            h('legend', null, '第 ' + (index + 1) + ' 处 · ' + item.token),
            h('p', {className: 'qx-rn-context'},
              typeof item.contextBefore === 'string' && typeof item.contextAfter === 'string'
                ? [item.contextBefore, h('mark', {key: 'token'}, item.token), item.contextAfter] : item.context),
            h('label', null, item.status === 'conflict' ? '有多个候选' : '未找到已确认的映射',
              h('select', {value: selected, disabled: busy, onChange: event => {
                const value = event.target.value;
                if (value === 'manual') onChoice(item.id, {action: 'manual', value: ''});
                else if (value === 'keep') onChoice(item.id, {action: 'keep'});
                else onChoice(item.id, {action: 'restore', value: item.candidates[Number(value.slice(10))]});
              }},
              !selected && h('option', {value: '', disabled: true}, '请选择此处对应的实名'),
              item.candidates.map((value, i) => h('option', {key: value, value: 'candidate-' + i}, value)),
              h('option', {value: 'keep'}, '保留占位符'), h('option', {value: 'manual'}, '手工填写'))),
            choice?.action === 'manual' && h('label', null, '此处实名',
              h('input', {value: choice.value, autoComplete: 'off', disabled: busy,
                onChange: event => onChoice(item.id, {action: 'manual', value: event.target.value})})));
        })),
      h('footer', null, h('button', {type: 'button', onClick: onClose}, plan ? '取消' : '关闭'),
        h('button', {type: 'button', className: 'qx-rn-primary', disabled: busy || !valid,
          onClick: onSave}, !plan ? '重新核对' : busy ? '正在导出…' : '下载实名副本')));
  }

  function ExportAction({sessionId, path}) {
    const [plan, setPlan] = React.useState(null);
    const [choices, setChoices] = React.useState({});
    const [error, setError] = React.useState('');
    const [phase, setPhase] = React.useState('');
    const operation = React.useRef(null);
    const entry = React.useRef(null);
    const timer = React.useRef(null);
    const close = () => {
      operation.current?.abort();
      operation.current = null;
      clearTimeout(timer.current);
      setPlan(null); setChoices({}); setError(''); setPhase('');
    };
    React.useLayoutEffect(() => {
      const scopeChanged = event => {
        if (!event.detail?.sessionId || event.detail.sessionId === sessionId) close();
      };
      window.addEventListener('qx-knowledge-binding-changed', scopeChanged);
      window.addEventListener('qx-comparison-scope-changed', scopeChanged);
      return () => {
        operation.current?.abort();
        clearTimeout(timer.current);
        window.removeEventListener('qx-knowledge-binding-changed', scopeChanged);
        window.removeEventListener('qx-comparison-scope-changed', scopeChanged);
      };
    }, [sessionId]);
    const current = controller => operation.current === controller && !controller.signal.aborted && activeSession() === sessionId;

    async function save(preview, decisions, controller) {
      setPhase('export');
      const response = await post('export', {sessionId, path, planId: preview.planId, decisions}, controller.signal);
      if (response.headers.get('content-type')?.split(';')[0] !== mime) throw Error('未收到 Word 文件，请重新核对后再试。');
      const blob = await response.blob();
      if (!current(controller)) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = preview.filename.split(/[\\/]/).pop().replace(/\.docx$/i, '') + '-实名副本.docx';
      try {document.body.append(link); link.click();}
      finally {link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);}
      setPlan(null); setChoices({}); setPhase('done');
      timer.current = setTimeout(() => setPhase(''), 4000);
    }

    async function run(existingPlan) {
      if (operation.current || activeSession() !== sessionId) return;
      clearTimeout(timer.current);
      const controller = new AbortController();
      operation.current = controller;
      setError('');
      try {
        let preview = existingPlan;
        if (!preview) {
          setPhase('preview');
          const response = await post('preview', {sessionId, path}, controller.signal);
          preview = await response.json();
          if (!current(controller)) return;
          if (!preview.planId || !/\.docx$/i.test(preview.filename) || !Array.isArray(preview.occurrences))
            throw Error('未收到完整的核对结果，请重新打开 Word 预览后重试。');
          if (!preview.occurrences.length) throw Error('这份文书未找到可还原的占位符。请核对当前打开的 Word 成果。');
          if (preview.occurrences.some(item => item.status !== 'matched')) {
            setChoices(Object.fromEntries(preview.occurrences.filter(item => item.status === 'unknown')
              .map(item => [item.id, {action: 'keep'}])));
            setPlan(preview); setPhase(''); return;
          }
        }
        const decisions = preview.occurrences.map(item => {
          if (item.status === 'matched' && item.candidates.length === 1)
            return {id: item.id, action: 'restore', value: item.candidates[0]};
          const decision = choices[item.id];
          if (!decision || (decision.action === 'manual' && !decision.value.trim()))
            throw Error('请先核对每处有多个候选的占位符，并补全手工填写的实名。');
          return {...decision, id: item.id};
        });
        await save(preview, decisions, controller);
      } catch (failure) {
        if (current(controller)) {
          if (failure.status === 409) {setPlan(null); setChoices({});}
          setError(failure instanceof TypeError ? '本机连接中断，请恢复连接后重试。' : failure.message);
          setPhase('');
        }
      } finally {if (operation.current === controller) operation.current = null;}
    }

    const busy = phase === 'preview' || phase === 'export';
    const label = {preview: '正在核对…', export: '正在导出…', done: '已发起下载'}[phase] || '导出实名副本';
    return h(React.Fragment, null,
      h('button', {type: 'button', ref: entry, className: 'qx-rn-entry', 'aria-live': 'polite',
        title: '用本案已确认的映射另存一份 Word，保留当前匿名稿',
        disabled: busy, onClick: () => run(null)}, label),
      (plan || error) && h(Review, {plan, choices, busy, error, trigger: entry, onClose: close,
        onChoice: (id, choice) => setChoices(previous => ({...previous, [id]: choice})), onSave: () => run(plan)}));
  }

  function PreviewEntry({ownerSessionId, absolutePath}) {
    const selected = React.useSyncExternalStore(subscribe, activeSession);
    if (!ownerSessionId || ownerSessionId !== selected || typeof absolutePath !== 'string'
      || !/(?:^|[\\/])drafts[\\/].+\.docx$/i.test(absolutePath)) return null;
    return h(ExportAction, {key: JSON.stringify([ownerSessionId, absolutePath]), sessionId: ownerSessionId, path: absolutePath});
  }
  const dispose = ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, id: 'qx-realname-export', order: 30, inject: id => ({ownerSessionId: id})
  }, PreviewEntry));
  const style = document.createElement('style');
  style.textContent = `
    .qx-rn-dialog,.qx-rn-entry{font:13px/1.6 var(--qx-ui-font);color:var(--qx-ui-text)}
    .qx-rn-dialog{box-sizing:border-box;padding:0;width:min(540px,calc(100vw - 28px));max-height:min(82vh,720px);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-bg)}
    .qx-rn-dialog[open]{display:flex;flex-direction:column}.qx-rn-dialog::backdrop{background:var(--qx-ui-backdrop)}
    .qx-rn-dialog *{box-sizing:border-box}.qx-rn-dialog header,.qx-rn-dialog footer,.qx-rn-body{padding:16px 20px}
    .qx-rn-dialog h2{font-size:19px;margin:0;font-weight:650}.qx-rn-file,.qx-rn-summary{color:var(--qx-ui-muted)}
    .qx-rn-file{margin:3px 0 0;overflow-wrap:anywhere}.qx-rn-body{overflow:auto;border-block:1px solid var(--qx-ui-border)}
    .qx-rn-summary,.qx-rn-body [role=alert]{margin:0}.qx-rn-body [role=alert]{color:var(--qx-ui-danger)}
    .qx-rn-dialog fieldset{min-width:0;border:0;padding:0;margin:18px 0 0}.qx-rn-dialog legend{font-weight:650;padding:0;overflow-wrap:anywhere}
    .qx-rn-context{font-size:14px;line-height:1.7;margin:5px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}
    .qx-rn-context mark{color:var(--qx-ui-text);background:var(--qx-ui-highlight);font-weight:650}
    .qx-rn-dialog label{display:grid;grid-template-columns:9em minmax(0,1fr);align-items:center;gap:8px;margin:6px 0;color:var(--qx-ui-muted)}
    .qx-rn-entry,.qx-rn-dialog button,.qx-rn-dialog select,.qx-rn-dialog input{font:inherit;color:inherit;border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);min-height:34px;padding:4px 9px}
    .qx-rn-entry,.qx-rn-dialog button{white-space:nowrap;cursor:pointer}.qx-rn-entry:hover:enabled,.qx-rn-dialog button:hover:enabled{background:var(--qx-ui-hover)}
    .qx-rn-dialog footer{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}.qx-rn-dialog .qx-rn-primary{background:var(--qx-ui-primary);color:var(--qx-ui-on-primary);border-color:var(--qx-ui-primary)}
    .qx-rn-dialog .qx-rn-primary:hover:enabled{background:var(--qx-ui-primary-hover)}
    .qx-rn-dialog :disabled,.qx-rn-entry:disabled{opacity:.58;cursor:default}.qx-rn-dialog :focus-visible,.qx-rn-entry:focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:2px}
    @media(max-width:450px){.qx-rn-dialog header,.qx-rn-dialog footer,.qx-rn-body{padding:12px 15px}.qx-rn-dialog label{grid-template-columns:minmax(0,1fr);gap:3px}}
  `;
  document.head.append(style);
  return () => {dispose(); style.remove();};
};
