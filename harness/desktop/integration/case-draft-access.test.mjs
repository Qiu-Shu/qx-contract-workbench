import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {WorkspaceFiles} from '@deepseek-ai/dsh-api-workspace-files';
import {OfficeKit} from '@deepseek-ai/dsh-office-kit';
import {apply as registerFileCards} from '@deepseek-ai/dsh-client-ui-deliverables';
import {caseDraftReadGuard} from './attachment-preview.mjs';

test('old flat opinion documents without generation evidence are preserved but cannot be opened as this case',async t=>{
  const root=await mkdtemp(join(tmpdir(),'qx-flat-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const ctx={serial:()=>({project:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',revision:2}),
    sessionQuery:{readSurface:async()=>({events:[]})}};
  await mkdir(join(root,'drafts'));
  for(const ext of ['docx','html']){
    const file=join(root,'drafts','历史意见.'+ext);
    await writeFile(file,'原稿');
    await assert.rejects(caseDraftReadGuard(ctx,root,'b',file),/核对|归属/);
    await assert.rejects(caseDraftReadGuard(ctx,root,undefined,file));
    assert.equal(await readFile(file,'utf8'),'原稿');
  }
  assert.equal(await caseDraftReadGuard(ctx,root,'b',join(root,'材料.docx')),true);
});

for(const flat of [false,true])test(`reopening ${flat?'a legacy flat':'a case'} Word checks binding for bytes, metadata, native opening and PDF cache`,async t=>{
  const root=await mkdtemp(join(tmpdir(),'qx-case-preview-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const a='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const dir=join(root,'drafts',flat?'':a);await mkdir(dir,{recursive:true});
  const file=join(dir,'申请.docx'),contents=Buffer.from('fixture: draft owned by case A');await writeFile(file,contents);
  const word={path:file,sha256:createHash('sha256').update(contents).digest('hex')};
  const events=[{type:'assistant/message',data:{turn:1,message:{content:[{type:'tool-call',name:'mcp__qx_materials__write_contract_opinion',id:'generated',arguments:'{}'}]}}},
    {type:'tool/result',data:{turn:1,message:{toolCallId:'generated',content:[{type:'text',text:JSON.stringify({word})}]}}}];
  const scope={sessionId:'ordinary-chat',workspaceRoot:root},signal=new AbortController().signal;
  let binding={project:a,revision:1},opens=0,reads=0,afterRead,afterConversion;
  const resolvePath=(file,options={})=>resolve(options.cwd||root,file);
  const info=async file=>({type:'file',size:(await stat(file)).size,version:'fixed'});
  const disk={resolve:resolvePath,lstat:(file,options)=>info(resolvePath(file,options)),stat:info,processPath:path=>path,processPathFromHostPath:path=>path,
    readBytes:async path=>{const data=await readFile(path);reads++;afterRead?.();return data;},
    readByteRange:async(path,r)=>{const bytes=await readFile(path);reads++;return bytes.subarray(r.offset,r.offset+r.length);}};
  const files=Object.create(WorkspaceFiles.prototype);
  const routes=new Map();
  const ctx={fs:disk,workspaceFiles:files,sandboxPolicy:{workspaceRoot:root},
    serial:(topic,data)=>topic==='qx/desktop/case-draft-access'?caseDraftReadGuard(ctx,root,data.sessionId,data.path):
      topic==='qx/knowledge/current-binding'&&data===scope.sessionId?binding:
      topic==='qx/privacy/generation-binding'&&data.path===file&&data.sha256===word.sha256?{project:a,revision:1,stable:true}:null,
    get:key=>ctx[key],effect:fn=>fn(),connection:{fetch:{register:route=>routes.set(route.path,route.fetch)}},
    sessionQuery:{readSurface:async()=>({events}),readEvent:async()=>({session:{cwd:root},target:{type:'deliverables/presented',data:{turn:1,callId:'generated',files:[{path:file}]}}})},
    sessionPersistence:{stat:async id=>id===scope.sessionId?{header:{cwd:root}}:undefined},
    desktopFiles:{hostDesktop:()=>({available:true}),open:async()=>{opens++;}}};
  Object.assign(files,{ctx,config:{maxBytes:1024,maxFileBytes:1024}});
  const office=Object.create(OfficeKit.prototype);
  Object.assign(office,{ctx,generation:'test',convert:async()=>{afterConversion?.();return {pdf:Buffer.from('%PDF-cached'),missingFonts:[]};}});
  registerFileCards(ctx);
  const card=()=>routes.get('/api/present.open')(new Request('http://localhost/api/present.open?sessionId=ordinary-chat&seq=2&index=0',{method:'POST'}));
  assert.equal((await files.stat(scope,file,signal)).absolutePath,file);
  assert.deepEqual((await files.readBytes(scope,file,{},signal)).data,contents);
  assert.equal((await card()).status,204);
  assert.equal((await office.renderFile(scope,file,'foreground',signal)).data.toString(),'%PDF-cached');
  binding={project:b,revision:2};
  const before=reads;
  await assert.rejects(files.stat(scope,file,signal),/当前会话/);
  await assert.rejects(files.readBytes(scope,file,{},signal),/当前会话/);
  await assert.rejects(office.renderFile(scope,file,'foreground',signal),/当前会话/);
  assert.equal((await card()).status,404);assert.equal(opens,1);assert.equal(reads,before);
  binding={project:a,revision:3};
  assert.equal((await card()).status,204);assert.equal(opens,2);
  assert.deepEqual((await files.readBytes(scope,file,{},signal)).data,contents);
  assert.equal((await office.renderFile(scope,file,'foreground',signal)).data.toString(),'%PDF-cached');
  afterRead=()=>{binding={project:b,revision:4};};
  await assert.rejects(files.readBytes(scope,file,{},signal),/当前会话/);
  afterRead=null;binding={project:a,revision:5};afterConversion=()=>{binding={project:b,revision:6};};
  await assert.rejects(office.renderFile(scope,file,'foreground',signal),/当前会话/);
  if(flat){
    binding={project:a,revision:7};afterConversion=null;
    await writeFile(file,'same name, different draft');
    await assert.rejects(files.readBytes(scope,file,{},signal),/当前会话/);
    await assert.rejects(office.renderFile(scope,file,'foreground',signal),/当前会话/);
    assert.equal((await card()).status,404);assert.equal(opens,2);
  }
});
