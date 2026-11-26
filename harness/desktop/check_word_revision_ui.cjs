// Run with the unpacked Windows runtime (QX_QA_PAYLOAD). The app uses an isolated data directory.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {pathToFileURL} = require('node:url');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');
const payload = process.env.QX_QA_PAYLOAD;
const sessionId = 'session-' + randomUUID();
const title = '两份历史合同审查意见';
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

// Replay the actual MCP receipts in the native session format used by check_contract_source_ui.
async function saveHistory(data, fixture) {
  const cwd = path.join(data, 'workspace');
  const time = Date.now();
  const rows = [{type:'session', version:4, id:sessionId, createdAt:time, cwd, isSeeded:false,
    delegationDepth:0, agentPreset:'qunxing'}];
  function event(type, data, extra = {}) {
    const seq = rows.length - 1;
    rows.push({type, data, seq, time, ...extra});
    return seq;
  }
  const turns = fixture.opinions.map(note => ({tool:'read_case_note', args:note.args,
    result:note.result, prompt:'请回读'+note.label+'审查意见。', answer:note.result.content}));
  turns.push({tool:'get_case', args:{case_id:fixture.caseId,include_history:true},result:fixture.history,
    prompt:'打开这个案件，列出两份已保存的审查意见。',answer:'本案已保存原始稿和接受修订稿两份意见。'});
  const callIds = [];
  for (const [index, replay] of turns.entries()) {
    const turn = index + 1, source = {kind:'model',provider:'fixture',model:'fixture'};
    const assistant = (step, content) => event('assistant/message', {turn, step,
      message:{id:randomUUID(), role:'assistant', source, content},
      usage:{inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, totalTokens:0}, stream:[]},
    {surfaceOp:'append'});
    event('turn/start', {turn});
    event('step/start', {turn, step:1});
    const userSeq = event('user/message', {id:randomUUID(), role:'user', source:{kind:'user'},
      content:[{type:'text', text:replay.prompt}]}, {surfaceOp:'append'});
    if (turn === 1) event('session/title', {title, messageSeqs:[userSeq], source:{kind:'fallback'}});
    const callId = randomUUID(), name = 'mcp__qx_legal__'+replay.tool, args = JSON.stringify(replay.args);
    callIds.push(callId);
    assistant(1, [{type:'tool-call', id:callId, name, arguments:args}]);
    const seq = event('tool/call', {turn, step:1, callId, name, arguments:args});
    event('tool/result', {turn, step:1, message:{id:randomUUID(), role:'tool', isError:false,
      toolCallId:callId, source:{kind:'tool',callId}, content:[{type:'text', text:JSON.stringify(replay.result)}]}},
    {surfaceOp:'append', sourceEventSeqs:[seq]});
    event('step/end', {turn, step:1});
    event('step/start', {turn, step:2});
    assistant(2, [{type:'text',text:replay.answer}]);
    event('step/end', {turn, step:2});
    event('turn/end', {turn, reason:{kind:'completed'}});
  }
  event('session/end-seed', {});
  const bucket = cwd.replace(/[:\\/]+/g, '-').replace(/[^A-Za-z0-9._-]/g,
    c => '~'+c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0'));
  const home = path.join(data, '.local/dsh-home');
  const folder = path.join(home,'sessions','--'+bucket.slice(0,251)+'--',sessionId);
  fs.mkdirSync(folder, {recursive:true});
  const journal = path.join(folder, 'session.v4.jsonl.zstd');
  fs.writeFileSync(journal, Buffer.concat(rows.map(row => zlib.zstdCompressSync(JSON.stringify(row)+'\n',
    {params:{[zlib.constants.ZSTD_c_checksumFlag]:1}}))));
  const workId = randomUUID();
  writeJson(path.join(home, 'storages/workspace.json'), {unit:{name:'workspace',version:2},
    global:{initialized:true,workspaceIds:[workId],archivedSessionIds:[],pinnedSessionIds:[],defaultWorkspaceId:workId},
    tables:{workspaces:{[workId]:{path:cwd,title:'验收工作区',sessionIds:[sessionId],createdAt:new Date(time),updatedAt:new Date(time)}}}});
  const {KnowledgeStore} = await import(pathToFileURL(path.join(root, 'desktop/integration/knowledge-store.mjs')));
  const knowledge = new KnowledgeStore(path.join(data, '.local/layered-knowledge.sqlite'));
  try {
    knowledge.project({id:fixture.caseId,title});
    knowledge.bind(sessionId,fixture.caseId);
  } finally { knowledge.close(); }
  const {WorkflowStore} = await import(pathToFileURL(path.join(root,'desktop/integration/business-workflows.mjs')));
  new WorkflowStore(path.join(data,'.local/business-flows')).update(sessionId,{mode:'contract',revision:0});
  return callIds;
}

async function run() {
  assert.ok(payload && path.isAbsolute(payload), 'Set QX_QA_PAYLOAD to an unpacked Windows workbench directory');
  const scratch = path.join(root, '.local');
  fs.mkdirSync(scratch, {recursive:true});
  const run = fs.mkdtempSync(path.join(scratch, 'word-revision-ui-'));
  const data = path.join(run, 'data'), workspace = path.join(data,'workspace');
  fs.mkdirSync(workspace, {recursive:true});
  console.log('验收目录 '+run);
  const fixture = JSON.parse(execFileSync(path.join(payload,'runtime/python/python.exe'),
    ['-X','utf8',path.join(__dirname,'seed_word_revision_ui.py'),workspace],{encoding:'utf8',windowsHide:true,
      env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',QX_LEGACY_ROOT:path.join(root,'legacy')}}));
  const callIds = await saveHistory(data, fixture);
  const host = spawn(process.execPath,[path.join(__dirname,'check_business_host.cjs')],{
    stdio:'inherit', windowsHide:true, env:{...process.env, QX_QA_DATA:data, QX_QA_INSTALLED:'0',
      NODE_PATH:path.join(payload,'node_modules')}});
  let runtime, browser, page;
  try {
    const file = path.join(data,'.local/runtime.json');
    for (let i=0; i<360 && !runtime?.url; i++) {
      if (host.exitCode !== null) throw Error('Isolated host exited '+host.exitCode);
      if (fs.existsSync(file)) {
        try { runtime = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
      }
      if (!runtime?.url) await delay(250);
    }
    assert.ok(runtime?.url, 'No local runtime URL');
    const url = new URL(runtime.url);
    assert.equal(url.hostname, '127.0.0.1');
    const {chromium} = require(path.join(payload,'runtime/scrapling/Lib/site-packages/playwright/driver/package'));
    browser = await chromium.launch({executablePath:process.env.QX_QA_BROWSER ||
      path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'), headless:true,
      args:['--disable-gpu','--in-process-gpu']});
    const context = await browser.newContext({locale:'zh-CN',viewport:{width:1280,height:800}});
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      if (target.origin !== url.origin) return route.abort();
      if (target.pathname === '/api/qx-account/balance') return route.fulfill({json:{status:'unavailable',balances:[]}});
      return route.continue();
    });
    await context.addInitScript(() => {window.__DSH_LOCALE__={read:async()=>({languages:['zh-CN'],preference:'zh'}),onChange(){}};});
    page = await context.newPage();
    page.setDefaultTimeout(18000);
    await page.goto(url.href, {waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'开始使用',exact:true}).click();
    await page.getByRole('button',{name:'合同审查历史对话',exact:true}).click();
    // This fresh workspace contains exactly one contract conversation.
    await page.locator('.qx-business-history').getByRole('button').click();
    await page.waitForFunction(id => document.documentElement.dataset.qxSessionId === id, sessionId);
    const checked = [];
    for (const tool of ['read_case_note','get_case']) for (const [index,opinion] of fixture.opinions.entries()) {
      const buttons = page.getByRole('region',{name:'合同审查意见依据'})
        .getByRole('button',{name:'查看'+opinion.label+'原文',exact:true});
      const button = tool === 'read_case_note' ? buttons.first() : buttons.last();
      const [reply] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/qx-compare/note-source'),
        button.click()
      ]);
      const opened = await reply.json();
      assert.equal(reply.status(), 200, JSON.stringify(opened));
      const request = reply.request().postDataJSON();
      assert.equal(request.callId, tool === 'get_case' ? callIds[2] : callIds[index]);
      if (tool === 'get_case') assert.equal(request.noteId, opinion.noteId);
      assert.equal(opened.reference.revision_mode, opinion.view);
      assert.equal(opened.reference.sha256, fixture.sha256);
      assert.equal(opened.reference.version, 1);
      assert.equal(opened.absolutePath, undefined);
      assert.equal(opened.quote, opinion.quote);
      const detail = page.getByRole('region',{name:'已核验原文位置'}).filter({visible:true});
      await detail.waitFor();
      assert.ok((await detail.getByRole('heading').first().innerText()).includes(opinion.label));
      const highlighted = await detail.locator('mark:visible').first().innerText();
      assert.equal(highlighted, opinion.quote);
      assert.ok(!(await detail.innerText()).includes(opinion.view === 'original' ? '50%' : '60%'));
      await detail.getByText('查看上下文与文件信息').click();
      assert.ok((await detail.innerText()).includes('本合同仅用于虚构采购案验收。'));
      assert.ok(!(await detail.innerText()).includes(opinion.view === 'original' ? '50%' : '60%'));
      const shot = tool+'-'+opinion.view+'.png';
      await page.screenshot({path:path.join(run,shot)});
      await detail.getByRole('button',{name:'返回意见引文'}).click();
      assert.ok(await button.evaluate(el => document.activeElement === el));
      checked.push({tool,noteId:opinion.noteId,view:opinion.view,version:opened.reference.version,highlighted,
        paragraph:opened.reference.paragraph,otherRateAbsent:true,returnedFocus:true,screenshot:shot});
    }
    assert.equal(new Set(checked.map(result=>result.noteId)).size,2);
    const shaAfter = digest(fixture.source);
    assert.equal(shaAfter, fixture.sha256);
    const modelCalls = fs.readdirSync(data).filter(file=>/^mock-\d+\.json$/.test(file)).length;
    assert.equal(modelCalls, 0);
    writeJson(path.join(run,'report.json'),{status:'passed',source:path.basename(fixture.source),shaBefore:fixture.sha256,
      shaAfter,caseId:fixture.caseId,freshMcpRead:true,checked,modelCalls,externalBrowserRequestsAllowed:false});
    console.log('两份已保存意见，两个修订视图，原件摘要和零模型请求全部通过。');
  } catch (error) {
    if (page) {
      await page.screenshot({path:path.join(run,'failure.png')}).catch(()=>{});
      fs.writeFileSync(path.join(run,'failure.txt'),await page.locator('body').ariaSnapshot().catch(()=>''));
    }
    throw error;
  } finally {
    try { await browser?.close(); } finally {
      if (runtime?.controlUrl && runtime.launcherPid === host.pid) {
        const stopped = await fetch(runtime.controlUrl,{method:'POST',headers:{Authorization:'Bearer '+runtime.controlToken}});
        assert.ok(stopped.ok,'Isolated host failed to stop');
      } else if (host.exitCode === null) host.kill();
    }
  }
}

run().catch(error=>{process.exitCode=1;console.error((error.stack||String(error)).replace(/token=[^&\s]+/gi,'token=[omitted]'));});
