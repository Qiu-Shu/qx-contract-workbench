import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {installContractComparison} from './contract-compare-api.mjs';

test('dossier navigation requires the earlier current-case read and the exact linked version', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qx-dossier-'));
  let db;
  t.after(async()=>{db?.close();await rm(root,{recursive:true,force:true});});
  const caseId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', path='合成签收记录.txt', quote='签收两份';
  const text='签收两份，附有签字。', sha256=createHash('sha256').update(text).digest('hex');
  const chunk={text, ordinal:2, location:'text:chars:12-23', read_id:'test-read-id', page:null};
  const receipt={case_id:caseId,path,sha256,material_version:3,chunks:[chunk]};
  const item={judgment:'应询问签收数量',status:'material',path,sha256,version:3,
    chunk:chunk.ordinal,location:chunk.location,read_id:chunk.read_id,quote};
  const dossier={status:'draft',case_id:caseId,source_ledger:[item,{status:'oral'},{status:'pending'}]};
  await writeFile(join(root,path),text);await mkdir(join(root,'.qx-materials'));
  db=new DatabaseSync(join(root,'.qx-materials/index.sqlite'));
  db.exec(`CREATE TABLE legal_material_links(link_id TEXT,case_id TEXT,path TEXT,sha256 TEXT,version INTEGER);
    CREATE TABLE legal_material_chunks(link_id TEXT,ordinal INTEGER,page INTEGER,location TEXT,text TEXT);
    CREATE TABLE legal_read_receipts(link_id TEXT,ordinal INTEGER,read_id TEXT);`);
  const link=db.prepare('INSERT INTO legal_material_links VALUES(?,?,?,?,?)');
  link.run('version3',caseId,path,sha256,3);
  db.prepare('INSERT INTO legal_material_chunks VALUES(?,?,NULL,?,?)').run('version3',chunk.ordinal,chunk.location,text);
  const saveRead=db.prepare('INSERT INTO legal_read_receipts VALUES(?,?,?)');
  saveRead.run('version3',chunk.ordinal,chunk.read_id);
  const name='mcp__qx_legal__generate_judge_dossier', reader='mcp__qx_legal__read_case_material';
  function pair(seq,id,name,value,isError=false) {
    return [{seq,type:'assistant/message',data:{turn:1,message:{content:[{type:'tool-call',id,name}]}}},
      {seq:seq+1,type:'tool/result',data:{turn:1,message:{toolCallId:id,isError,content:[{type:'text',text:JSON.stringify(value)}]}}}];
  }
  const read=pair(1,'read',reader,receipt),generated=pair(4,'generate',name,dossier);
  let events=[...read,...generated], project=caseId;
  const routes=new Map();
  installContractComparison({sessions:{get:()=>({header:{id:'s',cwd:root}})},
    sessionQuery:{readSurface:async()=>({events})},workspaceFiles:{stat:async()=>{}},
    serial:async()=>({project,revision:1,paths:[]}),connection:{fetch:{register:r=>routes.set(r.path,r)}},tools:{register(){}}});
  const open=(row=0)=>routes.get('/api/qx-compare/dossier-source').fetch(new Request('http://localhost/api/qx-compare/dossier-source',{
    method:'POST',headers:{'x-qx-compare':'1','content-type':'application/json'},body:JSON.stringify({sessionId:'s',callId:'generate',row})}));
  const result=await open();assert.equal(result.status,200);assert.equal((await result.json()).quote,quote);
  for(const row of [1,2,3])assert.equal((await open(row)).status,409);
  for(const other of [{read_id:'made-up'},{quote:'无此原文'},{chunk:0},{location:'other'},{version:4},{path:'签收.txt'},{sha256:'0'.repeat(64)}]){
    events=[...read,...pair(4,'generate',name,{...dossier,source_ledger:[{...item,...other}]})];
    assert.equal((await open()).status,409,JSON.stringify(other));
  }
  events=generated;
  assert.equal((await open()).status,200,'valid receipt from another conversation of this case');
  db.exec('DELETE FROM legal_read_receipts');
  events=[...read,...generated];
  assert.equal((await open()).status,409,'a matching log without a persisted read is insufficient');
  saveRead.run('version3',chunk.ordinal,chunk.read_id);
  for(const rejected of [pair(4,'generate','an_unrelated_export',dossier),pair(4,'generate',name,dossier,true)]){
    events=[...read,...rejected];assert.equal((await open()).status,409);
  }
  events=[...read,...generated];project='other-case';
  assert.equal((await open()).status,403);project=caseId;
  link.run('version4',caseId,path,sha256,4);
  assert.equal((await open()).status,403,'even identical bytes cannot revive a superseded case version');
});
