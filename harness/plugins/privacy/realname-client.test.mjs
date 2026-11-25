import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('./realname-client.js', import.meta.url), 'utf8');
const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const path = 'C:\\fixture\\workspace\\drafts\\代理意见.docx';
const matched = {id:'p1', status:'matched', candidates:['合成甲']};
const conflict = {id:'p2', status:'conflict', candidates:['合成乙', '合成丙']};
const unknown = {id:'p4', status:'unknown', candidates:[]};

// Drive the registered preview action with a local session store and transport.
function fixture(occurrences) {
  let selected = 'session', component, cursor = 0;
  const state = [], requests = [], downloads = [];
  const document = {head:{append(){}}, body:{append(){}}, createElement: tag =>
    tag === 'a' ? {click(){downloads.push(this.download);}, remove(){}} : {remove(){}}};
  const react = {
    createElement: (type, props, ...children) => ({type, props, children}),
    useSyncExternalStore: (_, get) => get(),
    useRef: value => {const i = cursor++; return state[i] ??= {current:value};},
    useState: initial => {
      const i = cursor++;
      if (!(i in state)) state[i] = initial;
      return [state[i], next => {state[i] = typeof next === 'function' ? next(state[i]) : next;}];
    },
    useLayoutEffect() {}
  };
  const ctx = {
    sessions:{list:{getSnapshot:() => ({byId:{selected:{id:selected, retainedBy:{mainView:1}}}})}},
    slots:{inject:(_, setup) => setup(), register:(spec, view) => {
      assert.equal(spec.name, 'sidebar.right.tab.document.actions');
      component = view; return () => {};
    }}
  };
  const local = {window:{}, document, Response, AbortController, setTimeout(){}, clearTimeout(){},
    URL:{createObjectURL:() => 'blob:local-only', revokeObjectURL(){}},
    async fetch(url, args) {
      const body = JSON.parse(args.body);
      assert.equal(args.credentials, 'same-origin');
      assert.equal(args.headers['x-qx-privacy'], '1');
      requests.push({url, body});
      if (url.endsWith('/realname-preview'))
        return Response.json({planId:'plan', filename:'代理意见.docx', occurrences});
      assert.equal(url, '/api/qx-privacy/realname-export');
      return new Response('fixture', {headers:{'content-type':mime}});
    }};
  vm.runInNewContext(source, local);
  local.window.qxInstallRealnameExport(ctx, react);
  const entry = (file = path) => component({ownerSessionId:'session', absolutePath:file});
  function render() {
    cursor = 0;
    const action = entry();
    const [button, review] = action.type(action.props).children;
    return {button:button.props, review:review?.props};
  }
  return {requests, downloads, entry, render, select:id => {selected = id;}};
}

test('only active Word draft previews can export, and one click downloads unique matches', async () => {
  const view = fixture([matched]);
  assert.equal(view.entry('C:/fixture/uploads/代理意见.docx'), null);
  assert.equal(view.entry('C:/fixture/drafts/代理意见.pdf'), null);
  view.select('other'); assert.equal(view.entry(), null);
  view.select('session'); const action = view.render();
  assert.equal(view.requests.length, 0);
  await action.button.onClick();
  assert.deepEqual(view.requests.map(r => r.url), ['/api/qx-privacy/realname-preview', '/api/qx-privacy/realname-export']);
  assert.deepEqual(view.requests[1].body, {sessionId:'session', path, planId:'plan',
    decisions:[{id:'p1', action:'restore', value:'合成甲'}]});
  assert.deepEqual(view.downloads, ['代理意见-实名副本.docx']);
});

test('a repeated alias requires separate choices and unknown placeholders default to keep', async () => {
  const view = fixture([matched, conflict, {...conflict, id:'p3'}, unknown]);
  await view.render().button.onClick();
  assert.equal(view.requests.length, 1);
  const review = view.render().review;
  assert.equal(review.choices.p4.action, 'keep');
  assert.equal(review.choices.p2, undefined);
  review.onChoice('p2', {action:'restore', value:'合成乙'});
  review.onChoice('p3', {action:'manual', value:'合成丁'});
  await view.render().review.onSave();
  assert.deepEqual(view.requests[1].body.decisions, [
    {id:'p1', action:'restore', value:'合成甲'}, {id:'p2', action:'restore', value:'合成乙'},
    {id:'p3', action:'manual', value:'合成丁'}, {id:'p4', action:'keep'}]);
});

test('leaving the active case during preview prevents export and download', async () => {
  const view = fixture([matched]);
  const pending = view.render().button.onClick();
  view.select('other');
  await pending;
  assert.equal(view.requests.length, 1);
  assert.equal(view.downloads.length, 0);
});
