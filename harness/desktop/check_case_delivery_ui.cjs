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
const sourceRun = process.env.QX_QA_SOURCE==='1';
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
  const {KnowledgeStore} = await import(pathToFileURL(path.join(sourceRun?root:payload,'desktop/integration/knowledge-store.mjs')));
  const store = new KnowledgeStore(path.join(data,'.local/layered-knowledge.sqlite'));
  try {
    store.project({id:fixture.caseId,title});
    store.bind(sessionId,fixture.caseId);
    assert.equal(store.bindingInfo(sessionId).revision,1);
    const {installRealnameReceipts} = await import(pathToFileURL(path.join(sourceRun?root:payload,'desktop/integration/realname-scope.mjs')));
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

async function assertVisibleAcross(locator,label) {
  const hit=await locator.evaluate(el=>[...el.getClientRects()].filter(r=>r.width&&r.height).map(r=>({
    x:r.left,y:r.top,width:r.width,
    visible:[r.left+2,r.left+r.width/2,r.right-2].every(x=>el.contains(document.elementFromPoint(x,r.top+r.height/2)))
  })));
  assert.ok(hit.length&&hit.every(line=>line.visible),label+' 被遮挡 '+JSON.stringify(hit));
  return hit[0].x;
}

async function verifyLibrary(page,run,python) {
  await page.getByRole('button',{name:'资料库',exact:true}).click();
  const library=page.locator('dialog.qx-kb');
  const click=name=>library.getByRole('button',{name,exact:true}).click();
  const chooser=page.waitForEvent('filechooser');
  await library.getByRole('checkbox',{name:'上传前脱敏'}).check();
  await library.getByLabel('脱敏方式').selectOption('deep');
  await library.getByText('说明与敏感词',{exact:true}).click();
  await library.getByRole('textbox',{name:/补充需要脱敏/}).fill('合成青砚计划');
  await library.getByText('说明与敏感词',{exact:true}).click();
  await click('上传资料');
  const filename='合成青砚计划-李明.txt';
  const original='姓名：李明。电话：13800138000。合成青砚计划。交付价款8400元。';
  await (await chooser).setFiles({name:filename,mimeType:'text/plain',buffer:Buffer.from(original)});
  const review=library.getByRole('dialog',{name:'脱敏复核'}),editor=review.getByLabel('最终入库文字');
  const edited=(await editor.inputValue())+'\n验收条款合成标记';
  assert.match(await review.innerText(),/存入资料库/);
  assert.notEqual(await review.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
  await page.screenshot({path:path.join(run,'knowledge-review.png')});
  assert.doesNotMatch(edited,/李明|13800138000|合成青砚计划/);
  assert.match(edited,/8400元/);
  await editor.fill(edited);
  await review.getByRole('button',{name:'确认使用此版本'}).click();
  await library.getByText(/已上传 1 份/).waitFor();
  const row=library.getByRole('row').filter({hasText:'已复核脱敏文字'});
  await row.getByRole('button',{name:'归档',exact:true}).click({trial:true});
  const href=await row.getByRole('link',{name:'下载原件'}).getAttribute('href');
  const id=new URL(href,page.url()).searchParams.get('id');
  const saved=await page.evaluate(async url=>(await fetch(url)).text(),href);
  assert.equal(saved,edited);
  await library.getByRole('searchbox').fill('验收条款合成标记');
  await click('检索');await click('定位引用原文');
  const originalPanel=library.getByRole('region',{name:'资料原文'});
  await originalPanel.getByText(/验收条款合成标记/).waitFor();
  assert.doesNotMatch(await originalPanel.innerText(),/李明|13800138000|合成青砚计划/);
  await page.screenshot({path:path.join(run,'knowledge-citation.png')});
  await click('收起原文');await click('返回列表');await click('归档');
  await library.getByText('已归档',{exact:true}).waitFor({state:'attached'});
  await click('检索');await library.getByText(/没有找到匹配原文/).waitFor();
  await click('返回列表');
  await library.getByText('资料管理与备份',{exact:true}).click();
  await click('已归档');await click('恢复到库');await click('返回资料库');
  await row.waitFor();await click('备份知识库');
  const download=page.waitForEvent('download');
  await library.getByRole('link',{name:'下载备份'}).click();
  const backup=path.join(run,'synthetic-library.zip');
  await (await download).saveAs(backup);
  execFileSync(python,['-X','utf8','-c',[
    'import sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    '    contents="".join(z.namelist()) + b"".join(z.read(p) for p in z.namelist()).decode("utf-8")',
    '    assert "验收条款合成标记" in contents and not any(t in contents for t in ("合成青砚计划","李明","13800138000"))',
  ].join('\n'),backup],{windowsHide:true});
  const restore=page.waitForEvent('filechooser');
  await click('从备份恢复');await (await restore).setFiles(backup);
  await library.getByText(/已恢复 0 份资料，跳过 1 份/).waitFor();
  await click('返回知识库');
  console.log('资料库复核、原文检索与引用、归档恢复和脱敏备份逐项核验通过');
  return async()=>page.evaluate(async id=>{
    const answer=await fetch('/api/qx-knowledge/read?id='+id,{headers:{'x-qx-session':document.documentElement.dataset.qxSessionId}});
    const body=await answer.text();
    if(!answer.ok){
      if(answer.status!==400||!body.includes('未找到这份知识库资料')||body.includes('验收条款合成标记'))throw Error('资料访问未按预期隔离');
      return false;
    }
    if(!body.includes('验收条款合成标记'))throw Error('未读到复核版本');
    return true;
  },id);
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
      const marker = "ctx.effect(()=>installReconnect(ctx),'qunxing: reconnect in place');";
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
  const citationChecks=[];
  if(sourceRun){
    const review=page.getByRole('region',{name:'合同审查意见依据'}).last();
    await review.waitFor();
    assert.match(await review.innerText(),/60%.*50%.*适用比例待核/);
    const quotes=['第七段：预付款按合同总价的60%支付。','附件一：同一笔预付款按合同总价的50%支付。'];
    const sessionTitle=page.locator('[data-slot="main.conversation"] header').getByText(title,{exact:true});
    for(const [width,height] of [[1267,691],[1060,650]]) {
      await page.setViewportSize({width,height});
      await page.emulateMedia({colorScheme:width===1060?'light':'dark'});
      for(const [i,quote] of quotes.entries()){
        const trigger=review.locator('[data-citation-row="'+i+'"] button').first();
        if(i===0)await trigger.click(); else {await trigger.focus();await trigger.press('Enter');}
        const source=review.getByRole('region',{name:'已核验原文位置'});
        await source.waitFor();
        assert.equal(await source.locator('mark:visible').first().innerText(),quote);
        assert.equal(await trigger.getAttribute('aria-expanded'),'true');
        await source.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
        assert.equal(await source.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
        const paragraph=i?11:7;
        assert.ok((await source.locator('h3').innerText()).includes('第 '+paragraph+' 段'));
        const titleLeft=await assertVisibleAcross(sessionTitle,'会话标题');
        await assertVisibleAcross(source.locator('h3'),'归档原文标题');
        await assertVisibleAcross(source.locator('mark:visible').first(),'引文');
        await assertVisibleAcross(source.getByRole('button',{name:'返回意见引文'}),'返回意见引文');
        await page.screenshot({path:path.join(run,`contract-${width}-p${paragraph}.png`)});
        if(i===0)await source.getByRole('button',{name:'返回意见引文'}).click();
        else await source.press('Escape');
        await source.waitFor({state:'hidden'});
        assert.equal(await trigger.getAttribute('aria-expanded'),'false');
        assert.ok(await trigger.evaluate(button=>button===document.activeElement));
        const afterReturnLeft=await assertVisibleAcross(sessionTitle,'返回后会话标题');
        await assertVisibleAcross(trigger,'查看原文按钮');
        citationChecks.push({width,height,paragraph,theme:await page.evaluate(()=>document.body.hasAttribute('data-ds-dark-theme')?'dark':'light'),
          titleLeft,afterReturnLeft,input:i?'Enter/Escape':'click',focusReturned:true});
      }
    }
    await page.setViewportSize({width:1267,height:691});
    const exportButton=review.getByRole('button',{name:'导出 Word'});
    await exportButton.scrollIntoViewIfNeeded();
    await assertVisibleAcross(exportButton,'导出 Word');
    await page.route('**/api/qx-compare/note-word',route=>route.fulfill({status:409,json:{error:'合成导出中断，请重试。'}}),{times:1});
    await exportButton.click();
    await review.getByText('合成导出中断，请重试。').waitFor();
    assert.match(await review.innerText(),/总价101元/);
    const download=page.waitForEvent('download');
    await exportButton.click();
    const report=path.join(run,'合成审查意见.docx');
    await (await download).saveAs(report);
    const body=documentText(python,report);
    for(const text of ['101元',...quotes,'适用比例待核'])assert.ok(body.includes(text),text);
    console.log('采购订单第 7、11 段的选中、切回、键盘焦点与中断后重试下载通过');
  }
  await page.getByText(path.basename(fixture.word),{exact:true}).last().click();
  const button = page.getByRole('button',{name:'导出实名副本',exact:true});
  await button.waitFor();
  await assertVisibleAcross(button,'导出实名副本');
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
  if(sourceRun){
    const previewStatus=()=>page.evaluate(async data=>{
      const response=await fetch('/api/qx-privacy/realname-preview',{method:'POST',credentials:'same-origin',
        headers:{'content-type':'application/json','x-qx-privacy':'1'},body:JSON.stringify(data)});
      const result=await response.json();
      return {status:response.status,available:Array.isArray(result.occurrences)};
    },{sessionId,path:fixture.word});
    assert.deepEqual(await previewStatus(),{status:200,available:true});
    await page.locator('.qx-more-trigger').press('Enter');
    await page.getByRole('group',{name:'其他功能'}).getByText('知识库',{exact:true}).click();
    const canReadLibraryDocument=await verifyLibrary(page,run,python);
    assert.equal(await canReadLibraryDocument(),true);
    await page.getByRole('button',{name:'管理',exact:true}).click();
    const manage=page.getByRole('dialog',{name:'知识管理'});
    await manage.getByText('项目与对话归属',{exact:true}).click();
    const projectPicker=manage.getByLabel('当前知识项目');
    await projectPicker.locator('option:checked').waitFor({state:'attached'});
    const firstProject=await projectPicker.inputValue();
    assert.ok(firstProject);
    const tabs=()=>page.evaluate(()=>window.__qxReplay.sidebarRight.openTabs.getSnapshot().map(tab=>decodeURIComponent(tab.contentId||'')));
    assert.ok((await tabs()).some(id=>id.includes(path.basename(fixture.secondary))),'未打开甲案平铺稿');
    await manage.getByLabel('新项目名称').fill('合成乙案');
    await manage.getByRole('button',{name:'新建项目',exact:true}).click();
    await manage.getByText(/已建立项目并绑定当前对话/).waitFor();
    assert.notEqual(await projectPicker.inputValue(),firstProject);
    assert.equal(await canReadLibraryDocument(),false);
    assert.ok(!(await tabs()).some(id=>id.includes(path.basename(fixture.secondary))),'换案后仍显示原会话平铺稿');
    assert.deepEqual(await previewStatus(),{status:409,available:false});
    await manage.getByRole('button',{name:'撤销最近归属调整'}).click();
    await manage.getByText(/已撤销归属调整/).waitFor();
    assert.equal(await projectPicker.inputValue(),firstProject);
    assert.equal(await canReadLibraryDocument(),true);
    await manage.getByRole('button',{name:'关闭知识关系图'}).click();
    await page.getByRole('button',{name:'资料库',exact:true}).click();
    const library=page.locator('dialog.qx-kb');
    await library.getByRole('button',{name:'上传资料',exact:true}).click({trial:true});
    assert.ok(await library.getByRole('checkbox',{name:'上传前脱敏'}).isChecked());
    assert.equal(await library.getByLabel('脱敏方式').inputValue(),'deep');
    await library.getByText('说明与敏感词',{exact:true}).click();
    assert.equal(await library.getByRole('textbox',{name:/补充需要脱敏/}).inputValue(),'');
    await library.getByRole('button',{name:'返回知识库',exact:true}).click();
    await page.keyboard.press('Escape');
    await page.locator('dialog.qx-work-knowledge').waitFor({state:'hidden'});
    await page.getByText(path.basename(fixture.word),{exact:true}).last().click();
    await button.waitFor();
    assert.ok((await tabs()).some(id=>id.includes(path.basename(fixture.word))));
    assert.deepEqual(await previewStatus(),{status:200,available:true});
    console.log('切换乙案后旧稿关闭，切回甲案重新预览，实名预览依次为 200 / 409 / 200');
  }
  return {...(sourceRun&&{sourceIntegration:true,citationChecks,archivedParagraphs:[7,11],exportRetry:true,rebind:true,
    libraryReviewAndBackup:true,libraryReadAfterRebind:[true,false,true],privacyTermsResetOnRebind:true,realnamePreviewStatus:[200,409,200]}),judgeStatuses:['material','oral','pending'],sourceHighlighted:fixture.quote,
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
    {encoding:'utf8',windowsHide:true,env:{...process.env,QX_LEGACY_ROOT:path.join(sourceRun?root:payload,'legacy')}}));
  await saveSession(data,fixture);
  const host = spawn(process.execPath,[path.join(__dirname,'check_business_host.cjs')],{windowsHide:true,stdio:'inherit',env:{
    ...process.env,QX_QA_DATA:data,QX_QA_INSTALLED:sourceRun?'0':'1',NODE_PATH:path.join(payload,'node_modules')}});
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
    fs.writeFileSync(path.join(run,'report.json'),JSON.stringify({...report,browser:'Chromium '+browser.version(),modelCalls},null,2));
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
