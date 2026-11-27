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

async function capture(page, region, file) {
  await region.evaluate(el => Promise.all(el.getAnimations({subtree:true})
    .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
    .map(animation => animation.finished.catch(()=>{}))));
  await page.screenshot({path:file});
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
  turns.unshift({tool:'read_case_note',args:fixture.opinions[0].args,result:fixture.oldCard,
    prompt:'回读本地保存的合同审查意见。',answer:fixture.oldCard.content});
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
  return callIds.slice(1);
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
  const firstOpinion = fixture.opinions[0];
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(path.join(workspace,'.qx-materials','index.sqlite'));
  const originalNote = db.prepare('SELECT content,citations FROM legal_notes WHERE id=?').get(firstOpinion.noteId);
  const oldCitations = JSON.parse(originalNote.citations);
  oldCitations[0].quote = '以前保存但与现库不同的合成引文。';
  const updateNote = db.prepare('UPDATE legal_notes SET content=?,citations=? WHERE id=?');
  function readThroughFreshBridge() {
    const python = [
      'import asyncio,json,sys',
      'from pathlib import Path',
      'from check_business_mcp import client,call',
      'async def run():',
      '    async with client("business_server.py",Path(sys.argv[1])) as live:',
      '        return await call(live,"read_case_note",case_id=sys.argv[2],note_id=sys.argv[3])',
      'print(json.dumps(asyncio.run(run())))'
    ].join('\n');
    return JSON.parse(execFileSync(path.join(payload,'runtime/python/python.exe'),['-c',python,workspace,fixture.caseId,firstOpinion.noteId],
      {cwd:path.join(root,'bridge'),env:{...process.env,QX_LEGACY_ROOT:path.join(root,'legacy')},encoding:'utf8',windowsHide:true}));
  }
  try {
    updateNote.run('旧意见卡，来自恢复前的合成记录。',JSON.stringify(oldCitations),firstOpinion.noteId);
    fixture.oldCard=readThroughFreshBridge();
    assert.equal(fixture.oldCard.citations[0].quote,oldCitations[0].quote);
  } finally {
    updateNote.run(originalNote.content,originalNote.citations,firstOpinion.noteId);
    db.close();
  }
  firstOpinion.result=readThroughFreshBridge();
  assert.equal(firstOpinion.result.content,firstOpinion.content);
  assert.notEqual(firstOpinion.result.content_sha256,fixture.oldCard.content_sha256);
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
    const desktop = {width:1280,height:900}, narrow = {width:800,height:740};
    const context = await browser.newContext({locale:'zh-CN',viewport:desktop});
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
    await page.getByRole('button',{name:'开始使用',exact:true}).waitFor({state:'hidden'});
    const history = page.getByRole('button',{name:'合同审查历史对话',exact:true});
    await page.waitForFunction(()=>{
      const toggle=document.querySelector('button[aria-label="合同审查历史对话"]');
      if(!toggle||!document.documentElement.dataset.qxSessionId)return false;
      const box=toggle.getBoundingClientRect();return toggle.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    });
    await history.focus();
    await history.press('Enter');
    await page.getByRole('button',{name:'合同审查历史对话',expanded:true}).waitFor();
    await history.press('Space');
    await page.getByRole('button',{name:'合同审查历史对话',expanded:false}).waitFor();
    await history.click();
    // This fresh workspace contains exactly one contract conversation.
    await page.locator('.qx-business-history').getByRole('button').click();
    await page.waitForFunction(id => document.documentElement.dataset.qxSessionId === id, sessionId);
    const cards = page.getByRole('region',{name:'合同审查意见依据'});
    const firstHistoryCard = cards.filter({has:page.getByRole('button',{name:'查看原始稿原文',exact:true})}).last();
    await firstHistoryCard.waitFor();
    await firstHistoryCard.evaluate(el => el.scrollIntoView({block:'start',behavior:'instant'}));
    await capture(page,firstHistoryCard,path.join(run,'history-overview.png'));
    const dock = page.getByRole('region',{name:'合同审查业务引导'});
    const options = dock.getByText('合同审查选项',{exact:true});
    await options.press('Enter');
    const buyer = dock.getByRole('button',{name:'采购方',exact:true,disabled:false});
    await buyer.press('Enter');
    const focusedReview = dock.getByRole('button',{name:'重点审查',exact:true,disabled:false});
    await focusedReview.press('Space');
    await dock.getByRole('textbox',{name:'重点审查事项'}).waitFor();
    assert.equal(await buyer.getAttribute('aria-pressed'),'true');
    assert.equal(await focusedReview.getAttribute('aria-pressed'),'true');
    await dock.getByText('草稿已保存',{exact:true}).waitFor();
    await capture(page,dock,path.join(run,'contract-settings.png'));
    await options.press('Space');
    await buyer.waitFor({state:'hidden'});
    const checked = [];
    for (const tool of ['read_case_note','get_case']) for (const [index,opinion] of fixture.opinions.entries()) {
      const reducedMotion = tool === 'read_case_note' && opinion.view === 'accepted_view';
      const dark = tool === 'get_case' && opinion.view === 'accepted_view';
      const viewport = reducedMotion ? narrow : desktop;
      await page.setViewportSize(viewport);
      await page.emulateMedia({colorScheme:dark?'dark':'light',reducedMotion:reducedMotion?'reduce':'no-preference'});
      await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, dark);
      if (reducedMotion) {
        await history.waitFor({state:'hidden'});
        const icons = page.getByRole('region',{name:'业务入口'}).locator('button.qx-business-entry svg:visible');
        const targets = await icons.evaluateAll(items => items.map(icon => {
          const button = icon.closest('button'), bounds = button.getBoundingClientRect(), image = icon.getBoundingClientRect();
          const x = bounds.left+bounds.width/2, y = bounds.top+bounds.height/2;
          return {width:image.width,buttonWidth:bounds.width,buttonHeight:bounds.height,
            centered:Math.abs(image.left+image.width/2-x) <= 1 && Math.abs(image.top+image.height/2-y) <= 1,
            hittable:button.contains(document.elementFromPoint(x,y))};
        }));
        assert.ok(targets.length === 5 && targets.every(icon => icon.width >= 16 && icon.buttonWidth >= 24 &&
          icon.buttonHeight >= 24 && icon.centered && icon.hittable), '窄窗业务图标或按键不可用：'+JSON.stringify(targets));
      }
      const buttons = cards.filter({has:page.getByText(opinion.content,{exact:true})}).getByRole('button',{name:'查看'+opinion.label+'原文',exact:true});
      const button = tool === 'read_case_note' ? buttons.first() : buttons.last();
      const [reply] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/qx-compare/note-source'),
        tool === 'read_case_note' ? button.press('Enter') : button.click()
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
      assert.ok(await detail.evaluate(el => el.contains(document.activeElement)), '打开原文时焦点没有移入阅读框');
      const animation = await detail.evaluate(el => {
        const style = getComputedStyle(el);
        return {name:style.animationName,duration:style.animationDuration};
      });
      if (reducedMotion) assert.ok(animation.name === 'none' || parseFloat(animation.duration) === 0,
        '减少动态效果时阅读框仍在播放入场动画');
      else assert.ok(animation.name !== 'none' && parseFloat(animation.duration) > 0, '阅读框未启用入场动画');
      assert.ok((await detail.getByRole('heading').first().innerText()).includes(opinion.label));
      const highlighted = await detail.locator('mark:visible').first().innerText();
      assert.equal(highlighted, opinion.quote);
      assert.ok(!(await detail.innerText()).includes(opinion.view === 'original' ? '50%' : '60%'));
      await detail.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      if (tool === 'get_case' && opinion.view === 'original')
        await capture(page,detail,path.join(run,'original-reader.png'));
      const summary = detail.getByText('查看上下文与文件信息',{exact:true});
      await summary.press('Enter');
      assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth+1), '原文阅读框出现水平溢出');
      assert.ok(await detail.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth+1;
      }), '原文阅读框横向超出窗口');
      assert.ok((await detail.innerText()).includes('本合同仅用于虚构采购案验收。'));
      assert.ok(!(await detail.innerText()).includes(opinion.view === 'original' ? '50%' : '60%'));
      const shot = tool+'-'+opinion.view+'.png';
      await detail.evaluate(el => el.scrollIntoView({block:'start',behavior:'instant'}));
      await capture(page,detail,path.join(run,shot));
      await summary.press('Space');
      assert.equal(await detail.locator('details[open]').count(),0);
      const back = detail.getByRole('button',{name:'返回意见引文'});
      if (reducedMotion) await summary.press('Escape');
      else if (tool === 'read_case_note') await back.press('Enter');
      else await back.click();
      await detail.waitFor({state:'hidden'});
      assert.ok(await button.evaluate(el => document.activeElement === el));
      checked.push({tool,noteId:opinion.noteId,view:opinion.view,version:opened.reference.version,highlighted,
        paragraph:opened.reference.paragraph,otherRateAbsent:true,returnedFocus:true,viewport,reducedMotion,dark,animation,screenshot:shot});
    }
    assert.equal(new Set(checked.map(result=>result.noteId)).size,2);
    const opinion=fixture.opinions[0];
    const card=cards.filter({has:page.getByText(opinion.content,{exact:true})}).last();
    const staleCard=cards.filter({has:page.getByText(fixture.oldCard.content,{exact:true})}).first();
    const pathIs = (name) => r => new URL(r.url()).pathname === '/api/qx-compare/'+name;
    const dir=path.join(workspace,'drafts');
    const draftNames=()=>fs.existsSync(dir)?fs.readdirSync(dir).sort():[];
    const beforeOld=draftNames();
    const [mismatchedSource]=await Promise.all([page.waitForResponse(pathIs('note-source')),
      staleCard.getByRole('button',{name:'查看'+opinion.label+'原文',exact:true}).click()]);
    assert.equal(mismatchedSource.status(),409,await mismatchedSource.text());
    const [mismatchedWord]=await Promise.all([page.waitForResponse(pathIs('note-word')),
      staleCard.getByRole('button',{name:'导出 Word',exact:true}).click()]);
    assert.equal(mismatchedWord.status(),409,await mismatchedWord.text());
    assert.deepEqual(draftNames(),beforeOld);
    await staleCard.getByText(fixture.oldCard.content,{exact:true}).waitFor();
    await capture(page,staleCard,path.join(run,'stale-card.png'));
    const exportButton=card.getByRole('button',{name:'导出 Word',exact:true});
    // Simulate a transient failure creating the drafts directory in this fresh synthetic workspace.
    const drafts=path.join(workspace,'drafts');
    const displaced=drafts+'.test-held';
    if(fs.existsSync(drafts))fs.renameSync(drafts,displaced);
    fs.writeFileSync(drafts,'fixture',{flag:'wx'});
    try{
      const [failed]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/qx-compare/note-word'),exportButton.click()]);
      assert.equal(failed.status(),409,await failed.text());
      await card.getByRole('status').filter({hasText:'Word 导出未完成'}).waitFor();
      await card.getByText(opinion.content,{exact:true}).waitFor();
    }finally{
      fs.unlinkSync(drafts);
      if(fs.existsSync(displaced))fs.renameSync(displaced,drafts);
    }
    const [download,exported]=await Promise.all([page.waitForEvent('download'),
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/qx-compare/note-word'),exportButton.click()]);
    assert.equal(exported.status(),200);assert.equal(download.suggestedFilename(),'合同审查意见.docx');
    const downloaded=path.join(run,download.suggestedFilename());await download.saveAs(downloaded);
    const wordText=execFileSync(path.join(payload,'runtime/python/python.exe'),['-X','utf8','-c',
      "import sys; from docx import Document; print('\\n'.join(p.text for p in Document(sys.argv[1]).paragraphs))",downloaded],{encoding:'utf8',windowsHide:true});
    assert.ok(wordText.includes(opinion.content)&&wordText.includes(opinion.quote)&&wordText.includes(fixture.sha256));
    assert.ok(!wordText.includes(fixture.opinions[1].content));
    const shaAfter = digest(fixture.source);
    assert.equal(shaAfter, fixture.sha256);
    const modelCalls = fs.readdirSync(data).filter(file=>/^mock-\d+\.json$/.test(file)).length;
    assert.equal(modelCalls, 0);
    writeJson(path.join(run,'report.json'),{status:'passed',source:path.basename(fixture.source),shaBefore:fixture.sha256,
      shaAfter,caseId:fixture.caseId,freshMcpRead:true,checked,modelCalls,externalBrowserRequestsAllowed:false,
      oldCard:{sameNoteId:fixture.oldCard.id===opinion.noteId,sourceStatus:mismatchedSource.status(),wordStatus:mismatchedWord.status(),draftDirectoryUnchanged:true,freshReadOverMcp:true},export:{firstStatus:409,retryStatus:200,filename:download.suggestedFilename(),sha256:digest(downloaded),savedNote:opinion.noteId},
      controls:['历史侧栏键盘展开和收起','审查选项键盘展开和收起','采购方和重点审查选中状态',
        '上下文键盘展开和收起','返回按钮与 Escape 恢复引文焦点','窄窗五个业务图标可见']});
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
