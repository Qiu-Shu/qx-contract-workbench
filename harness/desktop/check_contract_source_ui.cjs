// Windows offline replay. Set QX_QA_PAYLOAD to an unpacked Harness workbench directory.
// Optional QX_QA_BROWSER selects the Chromium executable. Run with Node 24+.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');
const payload = process.env.QX_QA_PAYLOAD;
const title = '合成采购订单两处付款比例核对';
const file = '合成付款订单.docx';
const id = 'session-' + randomUUID();

function writeJson(name, value) {
  fs.mkdirSync(path.dirname(name), {recursive:true});
  fs.writeFileSync(name, JSON.stringify(value));
}

function seed(data) {
  const cwd = path.join(data, 'workspace');
  fs.mkdirSync(cwd, {recursive:true});
  fs.copyFileSync(path.join(root, '../tests/fixtures/acceptance/synthetic/sales-dev-1.docx'), path.join(cwd, file));
  const parseDocx = [
    'import json, sys',
    'from pathlib import Path',
    'sys.path.insert(0, sys.argv[1])',
    'from reader import parse',
    'from store import MaterialStore',
    'store = MaterialStore(Path(sys.argv[2]))',
    'store.register(sys.argv[3])',
    'parse(store, sys.argv[3])',
    'print(json.dumps(store.read(sys.argv[3], 0, 40)))'
  ].join('\n');
  const receipt = JSON.parse(execFileSync(path.join(payload, 'runtime/python/python.exe'),
    ['-X', 'utf8', '-c', parseDocx, path.join(root, 'bridge'), cwd, file],
    {encoding:'utf8', windowsHide:true, env:{...process.env, QX_LEGACY_ROOT:path.join(root, 'legacy')}}));
  assert.equal(receipt.total_chunks, 11);
  const clauses = receipt.chunks.slice(6, 8);
  assert.deepEqual(clauses.map(c => c.text), ['付款比例：60%。', '付款比例：50%。']);

  const time = Date.now();
  const rows = [{type:'session', version:4, id, createdAt:time, cwd, isSeeded:false, delegationDepth:0, agentPreset:'qunxing'}];
  function event(type, data, extra = {}) {
    const seq = rows.length - 1;
    rows.push({type, data, seq, time, ...extra});
    return seq;
  }
  function assistant(step, content) {
    event('assistant/message', {turn:1, step, message:{id:randomUUID(), role:'assistant', source:{kind:'model', provider:'fixture', model:'fixture'}, content},
      usage:{inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, totalTokens:0}, stream:[]}, {surfaceOp:'append'});
  }
  event('turn/start', {turn:1});
  event('step/start', {turn:1, step:1});
  const userSeq = event('user/message', {id:randomUUID(), role:'user', source:{kind:'user'},
    content:[{type:'text', text:'请核对两处付款条款。'}]}, {surfaceOp:'append'});
  event('session/title', {title, messageSeqs:[userSeq], source:{kind:'fallback'}});
  const tool = 'mcp__qx_materials__read_material';
  const call = {id:'read-order', name:tool, arguments:JSON.stringify({path:file})};
  assistant(1, [{type:'tool-call', ...call}]);
  const sourceSeq = event('tool/call', {turn:1, step:1, callId:call.id, name:tool, arguments:call.arguments});
  event('tool/result', {turn:1, step:1, message:{id:randomUUID(), role:'tool', toolCallId:call.id, isError:false,
    source:{kind:'tool', callId:call.id}, content:[{type:'text', text:JSON.stringify(receipt)}]}},
    {surfaceOp:'append', sourceEventSeqs:[sourceSeq]});
  event('step/end', {turn:1, step:1});
  event('step/start', {turn:1, step:2});
  assistant(2, [{type:'text', text:clauses.map(c => c.text + ' `' + c.location + '`').join('\n\n')}]);
  event('step/end', {turn:1, step:2});
  event('turn/end', {turn:1, reason:{kind:'completed'}});
  event('session/end-seed', {});

  const bucket = cwd.replace(/[:\\/]+/g, '-').replace(/[^A-Za-z0-9._-]/g,
    c => '~' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
  const home = path.join(data, '.local/dsh-home');
  const session = path.join(home, 'sessions', '--' + bucket.slice(0, 251) + '--', id);
  fs.mkdirSync(session, {recursive:true});
  const frames = rows.map(row => zlib.zstdCompressSync(JSON.stringify(row) + '\n',
    {params:{[zlib.constants.ZSTD_c_checksumFlag]:1}}));
  fs.writeFileSync(path.join(session, 'session.v4.jsonl.zstd'), Buffer.concat(frames));
  const workId = randomUUID();
  writeJson(path.join(home, 'storages/workspace.json'), {unit:{name:'workspace', version:2},
    global:{initialized:true, workspaceIds:[workId], archivedSessionIds:[], pinnedSessionIds:[], defaultWorkspaceId:workId},
    tables:{workspaces:{[workId]:{path:cwd, title:'合同验收', sessionIds:[id], createdAt:new Date(time), updatedAt:new Date(time)}}}});
  writeJson(path.join(data, '.local/business-flows', id+'.json'), {sessionId:id, mode:'contract', stage:'new', party:'采购方',
    review:'full', confirmed:false, revision:2, updatedAt:time, draft:{contract_options:{party:'采购方'}}});
}

async function verify(context, url, run, width, height) {
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await context.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
  await context.route('**/api/qx-account/balance*', route => route.fulfill({json:{status:'unavailable', balances:[]}}));
  // Open the saved synthetic session with the same workspace service used by check_business_ui.py.
  await context.route('**/*.js*', async route => {
    if (new URL(route.request().url()).origin !== url.origin) return route.abort();
    const response = await route.fetch();
    const marker = "return {inject:['sessions','uiWorkspace','slots','sidebarRight'],apply(ctx){";
    const body = (await response.text()).replace(marker, marker+'window.__qxTest=ctx;');
    await route.fulfill({response, body});
  });
  await context.addInitScript(() => { window.__DSH_LOCALE__ = {read:async()=>({languages:['zh-CN'], preference:'zh'}), onChange(){}}; });
  await page.goto(url.href, {waitUntil:'domcontentloaded'});
  const start = page.getByRole('button', {name:'开始使用', exact:true});
  await page.waitForFunction(() => window.__qxTest);
  if (await start.isVisible()) await start.click();
  await page.waitForFunction(id => window.__qxTest.sessions.list.getSnapshot().byId[id], id);
  await page.evaluate(id => window.__qxTest.uiWorkspace.openSession(id), id);
  await page.waitForFunction(id => document.documentElement.dataset.qxSessionId === id, id);
  const nav = page.getByRole('navigation', {name:'本条回答的原文'}).last();
  const detail = page.getByRole('region', {name:'已核验原文位置'});
  const inline = page.locator('.qx-contract-reply code[data-qx-source-label]').last();
  await inline.waitFor();
  assert.ok(await inline.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint((r.left+r.right)/2, (r.top+r.bottom)/2));
  }), '回答末行被遮挡');
  for (const [paragraph, quote] of [[7, '付款比例：60%。'], [8, '付款比例：50%。']]) {
    const button = nav.getByRole('button', {name:'核对第 '+paragraph+' 段原文'});
    await button.waitFor();
    const uncovered = await button.evaluate(el => {
      const r = el.getBoundingClientRect();
      return [r.left+3, (r.left+r.right)/2, r.right-3].every(x =>
        el.contains(document.elementFromPoint(x, (r.top+r.bottom)/2)));
    });
    assert.ok(uncovered, width+'×'+height+' 第'+paragraph+'段的按钮被遮挡');
    if (paragraph === 7) await page.screenshot({path:path.join(run, width+'x'+height+'-reply.png')});
    if (paragraph === 7) await button.click();
    else { await button.focus(); await button.press('Enter'); }
    await detail.waitFor();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await detail.locator('mark:visible').first().innerText(), quote);
    assert.ok(await detail.getByText(file, {exact:true}).filter({visible:true}).count());
    assert.equal(await detail.locator('details[open]').count(), 0);
    await page.waitForFunction(text => [...(CSS.highlights.get('qx-contract-quote') || [])]
      .some(range => range.toString() === text), quote);
    await page.screenshot({path:path.join(run, width+'x'+height+'-p'+paragraph+'.png')});
    const back = detail.getByRole('button', {name:'返回回答中的引文'});
    await back.click();
    assert.ok(await button.evaluate(el => document.activeElement === el));
    console.log(width+'×'+height+' 第'+paragraph+'段 '+quote+'；按钮可点、原件高亮、返回焦点通过');
  }
  const dock = page.getByRole('region', {name:'合同审查业务引导'});
  await dock.getByText('合同审查选项', {exact:true}).click();
  const buyer = dock.getByRole('button', {name:'采购方', exact:true});
  const full = dock.getByRole('button', {name:'全面审查（推荐）'});
  assert.equal(await buyer.getAttribute('aria-pressed'), 'true');
  assert.equal(await full.getAttribute('aria-pressed'), 'true');
  assert.equal(await dock.getByRole('textbox').count(), 0);
  await dock.getByRole('button', {name:'其他立场'}).click();
  const other = dock.getByRole('textbox', {name:'其他我方立场'});
  assert.equal(await dock.getByRole('textbox').count(), 1);
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '其他我方立场',
    undefined, {timeout:3000});
  assert.ok(await other.evaluate(el => document.activeElement === el));
  await buyer.click();
  const focused = dock.getByRole('button', {name:'重点审查', exact:true});
  await focused.click();
  await dock.getByRole('textbox', {name:'重点审查事项'}).waitFor();
  assert.equal(await dock.getByRole('textbox').count(), 1);
  const colors = button => button.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
  await focused.hover();
  assert.deepEqual(await colors(focused), await colors(buyer), '已选项的悬浮样式丢失了前景或背景色');
  await page.screenshot({path:path.join(run, width+'x'+height+'-settings.png')});
  await full.click();
  await dock.getByRole('textbox', {name:'重点审查事项'}).waitFor({state:'hidden'});
  await dock.getByText('合同审查选项', {exact:true}).click();
  console.log(width+'×'+height+' 表单、默认选择与其他立场焦点通过');
}

async function main() {
  assert.ok(payload && path.isAbsolute(payload), 'Set QX_QA_PAYLOAD to an absolute unpacked Windows workbench path');
  const {chromium} = require(path.join(payload, 'runtime/scrapling/Lib/site-packages/playwright/driver/package'));
  const scratch = path.join(root, '.local');
  fs.mkdirSync(scratch, {recursive:true});
  const run = fs.mkdtempSync(path.join(scratch, 'contract-source-ui-'));
  const evidence = path.join(run, 'evidence');
  fs.mkdirSync(evidence);
  console.log('可分享的验收截图 '+evidence);
  const data = path.join(run, 'data');
  seed(data);
  const host = spawn(process.execPath, [path.join(__dirname,'check_business_host.cjs')], {
    windowsHide:true, stdio:'inherit', env:{...process.env, QX_QA_DATA:data, NODE_PATH:path.join(payload, 'node_modules')}});
  const runtimeFile = path.join(data, '.local/runtime.json');
  let runtime, browser;
  try {
    for (let n = 0; n < 240 && !runtime?.url; n++) {
      if (host.exitCode !== null) throw Error('Test host exited: '+host.exitCode);
      if (fs.existsSync(runtimeFile)) {
        try { runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
      }
      if (!runtime?.url) await delay(250);
    }
    assert.ok(runtime?.url, 'Test host produced no URL');
    const url = new URL(runtime.url);
    assert.equal(url.hostname, '127.0.0.1');
    browser = await chromium.launch({headless:true, executablePath:process.env.QX_QA_BROWSER ||
      path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), args:['--disable-gpu', '--in-process-gpu']});
    for (const [width, height] of [[1267,691], [1152,660]]) {
      const context = await browser.newContext({locale:'zh-CN', viewport:{width,height}});
      try { await verify(context, url, evidence, width, height); } finally { await context.close(); }
    }
    assert.equal(fs.readdirSync(data).filter(name => /^mock-\d+\.json$/.test(name)).length, 0);
    writeJson(path.join(evidence, 'report.json'), {status:'passed', source:'synthetic saved reply; real DOCX parse and Chromium Word preview',
      modelCalls:0, viewports:[[1267,691],[1152,660]], highlightedText:{7:'付款比例：60%。',8:'付款比例：50%。'},
      checks:['reply and button hit testing','filename and excerpt visible without expansion','Word text range','return focus','contract settings','selected button hover colors']});
  } finally {
    try { await browser?.close(); } finally {
      if (runtime?.controlUrl && runtime.launcherPid === host.pid) {
        const response = await fetch(runtime.controlUrl, {method:'POST', headers:{Authorization:'Bearer '+runtime.controlToken}});
        assert.ok(response.ok, 'Synthetic host failed to stop');
      } else if (host.exitCode === null) host.kill();
    }
  }
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }, error => {
  console.error(String(error).replace(/token=[^&\s]+/gi, 'token=[omitted]'));
});
