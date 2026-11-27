import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {installContractComparison} from './contract-compare-api.mjs';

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
  let version=digest(notes[0].content),calls=0;
  exporter={execute:async args=>{
    calls++;
    assert.deepEqual(args.expected_note,{id:notes[0].id,kind:'contract_review',source:'',warnings:[],
      citations:notes[0].citations,content_sha256:digest(notes[0].content)});
    return {case_id,note_ids:[notes[0].id],note_versions:[{id:notes[0].id,sha256:version}],
      relative_path:'drafts/test.docx',sha256:digest(bytes)};
  }};
  assert.deepEqual(Buffer.from(await (await exportNote()).arrayBuffer()),bytes,'complete older cards pin the shown body');
  version='e'.repeat(64);
  assert.equal((await exportNote()).status,409,'a receipt from another version cannot download');
  notes[0].next_start=4000;
  // Session tool receipts are serialized. Replace the stored historical overview.
  events.at(-1).data.message.content[0].text=JSON.stringify(overview);
  assert.equal((await exportNote()).status,409,'a partial older card must be re-read');
  assert.equal(calls,2);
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
