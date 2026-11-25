// Offline saved-session replay in the packaged Harness host. Only synthetic case data is created.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const zlib = require('node:zlib');
const {pathToFileURL} = require('node:url');

const root = path.resolve(__dirname, '..');
const payload = process.env.QX_QA_PAYLOAD;
const title = '合成交付验收案';
const sessionId = 'session-' + randomUUID();
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function saveSession(data, fixture) {
  const cwd = path.join(data, 'workspace');
  const home = path.join(data, '.local/dsh-home');
  const time = Date.now();
  const rows = [{type:'session', version:4, id:sessionId, createdAt:time, cwd,
    isSeeded:false, delegationDepth:0, agentPreset:'qunxing'}];
  function event(type, data, extra = {}) {
    const seq = rows.length - 1;
    rows.push({type, data, seq, time, ...extra});
    return seq;
  }
  function assistant(step, content) {
    event('assistant/message', {turn:1, step, message:{id:randomUUID(), role:'assistant',
      source:{kind:'model', provider:'fixture', model:'fixture'}, content},
      usage:{inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,totalTokens:0}, stream:[]},
      {surfaceOp:'append'});
  }
  event('turn/start', {turn:1});
  event('step/start', {turn:1,step:1});
  const userSeq = event('user/message', {id:randomUUID(), role:'user', source:{kind:'user'},
    content:[{type:'text',text:'请生成合成开庭提纲和匿名意见。'},{type:'file',attachment:fixture.attachment}]}, {surfaceOp:'append'});
  event('session/title', {title, messageSeqs:[userSeq], source:{kind:'fallback'}});
  let step = 1;
  for (const {name,args,result} of fixture.calls) {
    if (step > 1) event('step/start', {turn:1,step});
    const call = {id:randomUUID(),name,arguments:JSON.stringify(args)};
    assistant(step,[{type:'tool-call',...call}]);
    const sourceSeq = event('tool/call', {turn:1,step,callId:call.id,name,arguments:call.arguments});
    event('tool/result', {turn:1,step,message:{id:randomUUID(),role:'tool',toolCallId:call.id,isError:false,
      source:{kind:'tool',callId:call.id},content:[{type:'text',text:JSON.stringify(result)}]}},
      {surfaceOp:'append',sourceEventSeqs:[sourceSeq]});
    event('step/end', {turn:1,step});
    step++;
  }
  event('step/start', {turn:1,step});
  assistant(step,[{type:'text',text:[fixture.word,fixture.secondary].map(file=>'['+path.basename(file)+']('+file.replaceAll('\\','/')+')').join('\n\n')}]);
  event('step/end', {turn:1,step});
  event('turn/end', {turn:1, reason:{kind:'completed'}});
  event('session/end-seed',{});
  const bucket = cwd.replace(/[:\\/]+/g, '-').replace(/[^A-Za-z0-9._-]/g,
    c => '~' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0'));
  const folder = path.join(home,'sessions','--'+bucket.slice(0,251)+'--',sessionId);
  fs.mkdirSync(folder,{recursive:true});
  const frames = rows.map(r=>zlib.zstdCompressSync(JSON.stringify(r)+'\n',{params:{[zlib.constants.ZSTD_c_checksumFlag]:1}}));
  fs.writeFileSync(path.join(folder,'session.v4.jsonl.zstd'),Buffer.concat(frames));
  const workId = randomUUID();
  fs.mkdirSync(path.join(home,'storages'),{recursive:true});
  fs.writeFileSync(path.join(home,'storages/workspace.json'),JSON.stringify({unit:{name:'workspace',version:2},
    global:{initialized:true,workspaceIds:[workId],archivedSessionIds:[],pinnedSessionIds:[],defaultWorkspaceId:workId},
    tables:{workspaces:{[workId]:{path:cwd,title,sessionIds:[sessionId],createdAt:new Date(time),updatedAt:new Date(time)}}}}));
  const {KnowledgeStore} = await import(pathToFileURL(path.join(payload,'desktop/integration/knowledge-store.mjs')));
  const store = new KnowledgeStore(path.join(data,'.local/layered-knowledge.sqlite'));
  try {
    store.project({id:fixture.caseId,title});
    store.bind(sessionId,fixture.caseId);
    assert.equal(store.bindingInfo(sessionId).revision,1);
    const {installRealnameReceipts} = await import(pathToFileURL(path.join(payload,'desktop/integration/realname-scope.mjs')));
    const handlers = new Map();
    installRealnameReceipts({on:(name,handler)=>handlers.set(name,handler)},store,async()=>fixture.caseId);
    for (const {name,result} of fixture.calls) {
      await handlers.get('tools/execute')({name,agent:{session:{id:sessionId}}},async()=>result);
    }
  } finally {store.close();}
}

function documentText(python, file) {
  return execFileSync(python,['-X','utf8','-c',
    'from docx import Document; import sys; print("\\n".join(p.text for p in Document(sys.argv[1]).paragraphs))',file],
  {encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
}

async function verify(page, url, fixture, run, python) {
  const context = page.context();
  const remote = [];
  await context.route('**/*',async route => {
    const request = new URL(route.request().url());
    if (request.origin !== url.origin) {remote.push(request.hostname); return route.abort();}
    if (request.pathname === '/api/qx-account/balance') return route.fulfill({json:{status:'unavailable',balances:[]}});
    if (route.request().resourceType()==='script' || request.href.includes('.js')) {
      const response = await route.fetch();
      const marker = "return {inject:['sessions','uiWorkspace','slots','sidebarRight'],apply(ctx){";
      const body = (await response.text()).replace(marker,marker+'window.__qxReplay=ctx;');
      return route.fulfill({response,body});
    }
    return route.continue();
  });
  await context.addInitScript(()=>{window.__DSH_LOCALE__={read:async()=>({languages:['zh-CN'],preference:'zh'}),onChange(){}};});
  await page.goto(url.href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__qxReplay).catch(()=>{throw Error('Session UI service unavailable');});
  const start = page.getByRole('button',{name:'开始使用',exact:true});
  if (await start.isVisible()) await start.click();
  await page.waitForFunction(id=>window.__qxReplay.sessions.list.getSnapshot().byId[id],sessionId).catch(()=>{throw Error('Saved synthetic session missing from sidebar');});
  await page.evaluate(id=>window.__qxReplay.uiWorkspace.openSession(id),sessionId);
  await page.waitForFunction(id=>document.documentElement.dataset.qxSessionId===id,sessionId).catch(()=>{throw Error('Saved session did not open');});
  const card = page.getByRole('region',{name:'开庭提纲判断依据'});
  await card.waitFor();
  assert.equal(await card.getByRole('listitem').count(),3);
  assert.ok((await card.innerText()).includes('客户称已交接'));
  assert.ok((await card.innerText()).includes('签收人身份待核'));
  assert.equal(await card.getByRole('button',{name:/查看第.*项原文/}).count(),1);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(run,'judge-ledger.png')});
  const open = card.getByRole('button',{name:'查看第 1 项原文'});
  await open.focus();
  await open.press('Enter');
  const detail = page.getByRole('region',{name:'已核验原文位置'});
  await detail.waitFor();
  assert.equal(await detail.locator('mark:visible').first().innerText(),fixture.quote);
  assert.ok((await detail.innerText()).includes(path.basename(fixture.original)));
  await page.waitForFunction(quote=>[...(CSS.highlights.get('qx-contract-quote')||[])].some(r=>r.toString()===quote),fixture.quote);
  await page.screenshot({path:path.join(run,'judge-original.png')});
  await detail.getByRole('button',{name:/返回/}).click();
  console.log('开庭提纲三类依据、键盘打开来源、文档原文高亮通过');
  await page.getByText(path.basename(fixture.word),{exact:true}).last().click();
  const button = page.getByRole('button',{name:'导出实名副本',exact:true});
  await button.waitFor();
  await page.screenshot({path:path.join(run,'anonymous-word.png')});
  const download = page.waitForEvent('download');
  await button.click();
  const copy = await download;
  const file = path.join(run,'合成验收-实名副本.docx');
  assert.match(copy.suggestedFilename(),/实名副本\.docx$/);
  await copy.saveAs(file);
  const content = documentText(python,file);
  assert.ok(content.includes('林晓岚')&&!content.includes(fixture.token));
  const anonymous = documentText(python,fixture.word);
  assert.ok(anonymous.includes(fixture.token)&&!anonymous.includes('林晓岚'));
  assert.equal(digest(fixture.original),fixture.originalSha);
  assert.equal(digest(fixture.word),fixture.wordSha);
  assert.equal(await page.getByRole('dialog',{name:'核对实名副本'}).count(),0);
  assert.equal(await page.getByText('林晓岚',{exact:true}).count(),0);
  console.log('Word 正常预览下载实名副本、已确认单一映射、原件和匿名稿摘要通过');
  await page.getByRole('button',{name:path.basename(fixture.secondary),exact:true}).click();
  await page.getByRole('button',{name:'导出实名副本',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'核对实名副本'});
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('combobox').count(),2);
  await dialog.getByLabel('有多个候选').selectOption({label:'合成乙'});
  assert.equal(await dialog.getByLabel('未找到已确认的映射').inputValue(),'keep');
  await page.screenshot({path:path.join(run,'conflict.png')});
  const chosen=page.waitForEvent('download');
  await dialog.getByRole('button',{name:'下载实名副本'}).click();
  const secondFile=path.join(run,'合成冲突验收-实名副本.docx');
  await (await chosen).saveAs(secondFile);
  const secondText=documentText(python,secondFile);
  assert.ok(secondText.includes('林晓岚')&&secondText.includes('合成乙')&&secondText.includes(fixture.unknown));
  assert.equal(digest(fixture.secondary),fixture.secondarySha);
  console.log('逐处选择、保留未识别占位符、再次导出后匿名底稿摘要通过');
  return {judgeStatuses:['material','oral','pending'],sourceHighlighted:fixture.quote,
    namedCopyDownloaded:true,sourceAndDraftHashesUnchanged:true,unambiguousMappingPromptCount:0,
    conflictResolutionVerified:true,unknownTokenPreserved:true,blockedExternalHosts:[...new Set(remote)]};
}

async function main() {
  assert.ok(payload&&path.isAbsolute(payload),'Set QX_QA_PAYLOAD to the absolute unpacked workbench path');
  const scratch = path.join(root,'.local');
  fs.mkdirSync(scratch,{recursive:true});
  const run = fs.mkdtempSync(path.join(scratch,'case-delivery-ui-'));
  const data = path.join(run,'data');
  console.log('合成验收目录 '+run);
  const python = path.join(payload,'runtime/python/python.exe');
  const fixture = JSON.parse(execFileSync(python,['-X','utf8',path.join(__dirname,'seed_case_delivery_ui.py'),data,sessionId],
    {encoding:'utf8',windowsHide:true,env:{...process.env,QX_LEGACY_ROOT:path.join(payload,'legacy')}}));
  await saveSession(data,fixture);
  const host = spawn(process.execPath,[path.join(__dirname,'check_business_host.cjs')],{windowsHide:true,stdio:'inherit',env:{
    ...process.env,QX_QA_DATA:data,QX_QA_INSTALLED:'1',NODE_PATH:path.join(payload,'node_modules')}});
  let runtime, browser, page;
  try {
    const runtimeFile = path.join(data,'.local/runtime.json');
    for (let index=0; index<240&&!runtime?.url; index++) {
      if (host.exitCode!==null) throw Error('Test host exited: '+host.exitCode);
      if (fs.existsSync(runtimeFile)) try {runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));} catch(e) { if (!(e instanceof SyntaxError)) throw e;}
      if (!runtime?.url) await delay(250);
    }
    assert.ok(runtime?.url,'Local host unavailable');
    const url = new URL(runtime.url);
    assert.equal(url.hostname,'127.0.0.1');
    const {chromium} = require(path.join(payload,'runtime/scrapling/Lib/site-packages/playwright/driver/package'));
    browser = await chromium.launch({executablePath:process.env.QX_QA_BROWSER||path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),
      headless:true,args:['--disable-gpu','--in-process-gpu']});
    const context = await browser.newContext({locale:'zh-CN',viewport:{width:1267,height:691}});
    page = await context.newPage();
    page.setDefaultTimeout(18000);
    const report = await verify(page,url,fixture,run,python);
    const modelCalls = fs.readdirSync(data).filter(file=>/^mock-\d+\.json$/.test(file)).length;
    assert.equal(modelCalls,0);
    fs.writeFileSync(path.join(run,'report.json'),JSON.stringify({...report,modelCalls},null,2));
  } catch (error) {
    if (page) {
      await page.screenshot({path:path.join(run,'failure.png')}).catch(()=>{});
      fs.writeFileSync(path.join(run,'failure.txt'),await page.locator('body').innerText().catch(()=>''));
      fs.writeFileSync(path.join(run,'accessible-failure.txt'),await page.locator('body').ariaSnapshot().catch(()=>''));
    }
    throw error;
  } finally {
    try {await browser?.close();} finally {
      if (runtime?.controlUrl&&runtime.launcherPid===host.pid) {
        const stopped=await fetch(runtime.controlUrl,{method:'POST',headers:{Authorization:'Bearer '+runtime.controlToken}});
        assert.ok(stopped.ok,'Isolated host failed to stop');
      } else if (host.exitCode===null) host.kill();
    }
  }
}
main().catch(error=>{process.exitCode=1; console.error(String(error).replace(/token=[^&\s]+/gi,'token=[omitted]'));});
