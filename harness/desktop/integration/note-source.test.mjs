import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {installContractComparison} from './contract-compare-api.mjs';
import {locateNoteSource} from './contract-source.mjs';

test('historical opinions open the saved Word view even after replacement, without opening the physical file', async t => {
  const root=await mkdtemp(join(tmpdir(),'qx-note-source-'));
  await mkdir(join(root,'.qx-materials'));
  const db=new DatabaseSync(join(root,'.qx-materials','index.sqlite'));
  t.after(async()=>{db.close();await rm(root,{recursive:true,force:true});});
  const case_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',path='同一合同.docx',sha256='d'.repeat(64);
  const location='word/document.xml:body/p[1]:chars:0-8';
  db.exec(`CREATE TABLE legal_notes(id TEXT, case_id TEXT, kind TEXT, citations TEXT);
    CREATE TABLE legal_material_links(link_id TEXT,case_id TEXT,path TEXT,sha256 TEXT,version INTEGER);
    CREATE TABLE legal_material_chunks(link_id TEXT,ordinal INTEGER,page INTEGER,location TEXT,text TEXT);
    CREATE TABLE legal_word_revision_chunks(link_id TEXT,revision_mode TEXT,ordinal INTEGER,page INTEGER,location TEXT,text TEXT);`);
  const link=db.prepare('INSERT INTO legal_material_links VALUES(?,?,?,?,?)');
  link.run('first',case_id,path,sha256,1);link.run('later',case_id,path,'e'.repeat(64),2);
  const notes=['original','accepted_view'].map((revision_mode,i)=>{
    const quote=i?'付款50%':'付款60%';
    const citation={link_id:'first',version:1,path,sha256,revision_mode,status:'matched',chunk:0,page:null,location,quote};
    const note={id:'note-'+i,case_id,kind:'contract_review',content:'需核对'+quote,citations:[citation]};
    db.prepare('INSERT INTO legal_word_revision_chunks VALUES(?,?,0,NULL,?,?)').run('first',revision_mode,location,quote+'。');
    db.prepare('INSERT INTO legal_notes VALUES(?,?,?,?)').run(note.id,case_id,note.kind,JSON.stringify(note.citations));
    return note;
  });
  const legacy={...notes[0],id:'old',kind:'review',citations:[{...notes[0].citations[0],quote:'旧档原句'}]};
  delete legacy.citations[0].revision_mode;
  delete legacy.citations[0].location;
  delete legacy.citations[0].page;
  db.prepare('INSERT INTO legal_notes VALUES(?,?,?,?)').run(legacy.id,case_id,legacy.kind,JSON.stringify(legacy.citations));
  db.prepare('INSERT INTO legal_material_chunks VALUES(?,0,NULL,?,?)').run('first',location,'旧档原句。');
  notes.push(legacy);
  let project=case_id;
  const events=notes.flatMap((note,i)=>[
    {seq:2*i+1,type:'assistant/message',data:{turn:i,message:{content:[{type:'tool-call',id:'call-'+i,name:'mcp__qx_legal__'+(i?'read_case_note':'record_case_note')}]}}},
    {seq:2*i+2,type:'tool/result',data:{turn:i,message:{toolCallId:'call-'+i,content:[{type:'text',text:JSON.stringify(note)}]}}}
  ]);
  const overview={case:{id:case_id},notes};
  events.push({seq:10,type:'assistant/message',data:{turn:4,message:{content:[{type:'tool-call',id:'overview',name:'mcp__qx_legal__get_case'}]}}},
    {seq:11,type:'tool/result',data:{turn:4,message:{toolCallId:'overview',content:[{type:'text',text:JSON.stringify(overview)}]}}});
  const routes=new Map();
  let exporter;
  installContractComparison({sessions:{get:()=>({header:{id:'s',cwd:root}})},sessionQuery:{readSurface:async()=>({events})},
    serial:async()=>({project,revision:1,paths:[]}),workspaceFiles:{stat:()=>assert.fail('old file is unavailable')},
    connection:{fetch:{register:r=>routes.set(r.path,r)}},tools:{register(){},executable:()=>exporter}});
  const route=routes.get('/api/qx-compare/note-source');
  assert.ok(route,'saved opinions need an archive locator');
  const open=(i,row=0)=>route.fetch(new Request('http://localhost/api/qx-compare/note-source',{method:'POST',
    headers:{'x-qx-compare':'1','content-type':'application/json'},body:JSON.stringify({sessionId:'s',callId:'call-'+i,row})}));
  const fromCase=noteId=>route.fetch(new Request('http://localhost/api/qx-compare/note-source',{method:'POST',
    headers:{'x-qx-compare':'1','content-type':'application/json'},body:JSON.stringify({sessionId:'s',callId:'overview',noteId,row:0})}));
  for(const [i,note] of notes.entries()){
    const response=await open(i);assert.equal(response.status,200);
    const value=await response.json(),[citation]=note.citations;
    assert.equal(value.reference.revision_mode,citation.revision_mode);
    if(note===legacy)assert.equal(value.archived,true,'legacy evidence is explicitly archived without guessing a view');
    assert.equal(value.quote,citation.quote);assert.equal(value.reference.version,1);
    assert.equal(value.context.find(chunk=>chunk.selected).text,citation.quote+'。');
    assert.equal(value.absolutePath,undefined);
    const inOverview=await fromCase(note.id);
    assert.equal(inOverview.status,200);
    assert.deepEqual(await inOverview.json(),value);
  }
  assert.equal((await fromCase(undefined)).status,409);
  assert.equal((await fromCase('another-note')).status,409);
  const exportRoute=routes.get('/api/qx-compare/note-word');
  assert.ok(exportRoute,'a saved opinion can be exported without a model turn');
  const exportNote=()=>exportRoute.fetch(new Request('http://localhost/api/qx-compare/note-word',{method:'POST',
    headers:{'x-qx-compare':'1','content-type':'application/json'},body:JSON.stringify({sessionId:'s',callId:'overview',noteId:'note-0'})}));
  project='other-case';assert.equal((await exportNote()).status,403);
  project=case_id;assert.equal((await exportNote()).status,503,'unavailable exporter preserves the note');
  const bytes=Buffer.from('synthetic document'),digest=value=>createHash('sha256').update(value).digest('hex');
  await mkdir(join(root,'drafts'));await writeFile(join(root,'drafts','test.docx'),bytes);
  let version=digest(notes[0].content),calls=0,relative_path='drafts/test.docx';
  exporter={execute:async args=>{
    calls++;
    assert.deepEqual(args.expected_note,{id:notes[0].id,kind:'contract_review',source:'',warnings:[],
      citations:notes[0].citations,content_sha256:digest(notes[0].content)});
    return {case_id,note_ids:[notes[0].id],note_versions:[{id:notes[0].id,sha256:version}],
      relative_path,sha256:digest(bytes)};
  }};
  assert.deepEqual(Buffer.from(await (await exportNote()).arrayBuffer()),bytes,'complete older cards pin the shown body');
  version='e'.repeat(64);
  assert.equal((await exportNote()).status,409,'a receipt from another version cannot download');
  notes[0].next_start=4000;
  // Session tool receipts are serialized. Replace the stored historical overview.
  events.at(-1).data.message.content[0].text=JSON.stringify(overview);
  assert.equal((await exportNote()).status,409,'a partial older card must be re-read');
  assert.equal(calls,2);
  delete notes[0].next_start;
  events.at(-1).data.message.content[0].text=JSON.stringify(overview);
  version=digest(notes[0].content);
  for(const owner of ['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',case_id]){
    await mkdir(join(root,'drafts',owner));
    relative_path='drafts/'+owner+'/test.docx';
    await writeFile(join(root,relative_path),bytes);
    const response=await exportNote();
    assert.equal(response.status,owner===case_id?200:409,'an identical file from a different case is not a valid export');
    if(response.ok)assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  }
  relative_path='drafts/'+case_id+'/../test.docx';
  assert.equal((await exportNote()).status,409);
  assert.equal((await open(0)).status,200);
  project='other-case';assert.equal((await open(0)).status,403);project=case_id;
  assert.equal((await open(3)).status,409);assert.equal((await open(0,1)).status,409);
  db.prepare("UPDATE legal_notes SET citations='[]' WHERE id=?").run(notes[1].id);
  assert.equal((await open(1)).status,409,'a stale or fabricated chat result is not sufficient');
  db.exec("DELETE FROM legal_word_revision_chunks WHERE revision_mode='original'");
  assert.equal((await open(0)).status,409,'never borrow the other view');
  db.exec("DELETE FROM legal_material_chunks");
  assert.equal((await open(2)).status,409,'a missing old snapshot cannot borrow either named view');
});

test('saved PDF and text citations locate the pinned archive after replacement or removal',async t=>{
  const root=await mkdtemp(join(tmpdir(),'qx-nonword-source-'));
  await mkdir(join(root,'.qx-materials'));
  const db=new DatabaseSync(join(root,'.qx-materials','index.sqlite'));
  t.after(async()=>{db.close();await rm(root,{recursive:true,force:true});});
  db.exec(`CREATE TABLE legal_notes(id TEXT,case_id TEXT,kind TEXT,citations TEXT);
    CREATE TABLE legal_material_links(link_id TEXT,case_id TEXT,path TEXT,sha256 TEXT,version INTEGER);
    CREATE TABLE legal_material_chunks(link_id TEXT,ordinal INTEGER,page INTEGER,location TEXT,text TEXT);
    CREATE TABLE legal_read_receipts(link_id TEXT,ordinal INTEGER,read_id TEXT);`);
  const case_id='case-a',pdf={path:'合同.pdf',link_id:'pdf-v1',version:1,sha256:'a'.repeat(64),status:'matched',
    chunk:8,page:3,location:'pdf:page:3:chars:0-11',quote:'验收付款',start:2,end:6};
  const txt={path:'补充.txt',link_id:'txt-v2',version:2,sha256:'b'.repeat(64),status:'matched',
    chunk:0,page:null,location:'text:chars:0-6',exact_quote:'验收付款'};
  const note={id:'review',case_id,kind:'contract_review',citations:[pdf,txt]};
  const link=db.prepare('INSERT INTO legal_material_links VALUES(?,?,?,?,?)');
  const chunk=db.prepare('INSERT INTO legal_material_chunks VALUES(?,?,?,?,?)');
  const original='😀应验收付款。';
  for(const citation of note.citations){
    link.run(citation.link_id,case_id,citation.path,citation.sha256,citation.version);
    chunk.run(citation.link_id,citation.chunk,citation.page,citation.location,original);
  }
  chunk.run(pdf.link_id,7,2,'pdf:page:2','上一页含有另一项价款');
  chunk.run(pdf.link_id,9,3,'pdf:page:3','本页后续约定');
  link.run('replacement',case_id,pdf.path,'c'.repeat(64),2);
  chunk.run('replacement',8,3,pdf.location,'同名新版本也写有验收付款');
  await writeFile(join(root,pdf.path),'同名替换稿');
  const save=()=>db.prepare('INSERT OR REPLACE INTO legal_notes(rowid,id,case_id,kind,citations) VALUES(1,?,?,?,?)')
    .run(note.id,case_id,note.kind,JSON.stringify(note.citations));
  save();
  const ctx={sessionQuery:{readSurface:async()=>({events:[
    {type:'assistant/message',data:{turn:1,message:{content:[{type:'tool-call',id:'read',name:'mcp__qx_legal__read_case_note'}]}}},
    {type:'tool/result',data:{turn:1,message:{toolCallId:'read',content:[{type:'text',text:JSON.stringify(note)}]}}}
  ]})}};
  const scope={root,sessionId:'chat',binding:{project:case_id}};
  const locate=row=>locateNoteSource(ctx,scope,root,{row,callId:'read'});
  for(const [i,source] of note.citations.entries()){
    const result=await locate(i);
    assert.equal(result.archived,true);assert.equal(result.absolutePath,undefined);
    assert.equal(result.text,original);assert.equal(result.quote,'验收付款');
    assert.deepEqual(result.reference,{path:source.path,link_id:source.link_id,version:source.version,sha256:source.sha256,
      chunk:source.chunk,paragraph:source.chunk+1,page:source.page,location:source.location});
    assert.deepEqual(result.context.map(row=>row.text),i?[original]:[original,'本页后续约定']);
  }
  scope.binding.project='case-b';await assert.rejects(locate(0),{status:403});scope.binding.project=case_id;
  pdf.read_id='forged-history';await assert.rejects(locate(0),{status:409});delete pdf.read_id;
  pdf.read_id='other-file-receipt';save();
  db.prepare('INSERT INTO legal_read_receipts VALUES(?,?,?)').run(txt.link_id,txt.chunk,pdf.read_id);
  await assert.rejects(locate(0),{status:409},'even a stored note cannot relabel a receipt from another file');
  pdf.read_id='pdf-receipt';save();
  db.prepare('INSERT INTO legal_read_receipts VALUES(?,?,?)').run(pdf.link_id,pdf.chunk,pdf.read_id);
  assert.equal((await locate(0)).archived,true);
  for(const changed of [{status:'unverified'},{revision_mode:'original'},{start:3,end:7},{page:4},{sha256:'f'.repeat(64)}]){
    note.citations[0]={...pdf,...changed};save();await assert.rejects(locate(0),{status:409});
  }
  note.citations[0]=pdf;save();
  db.prepare('DELETE FROM legal_material_chunks WHERE link_id=? AND ordinal=?').run(pdf.link_id,pdf.chunk);
  await assert.rejects(locate(0),{status:409},'never borrow a chunk from the new version or the other file');
});
