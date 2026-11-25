import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readdir,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as feature from './attachment-preview.mjs';
test('HTTP and tool share session-scoped comparison; hostile origins and stale references fail',async t=>{
  assert.equal(typeof feature.installContractComparison,'function','comparison API is missing');
  const root=await mkdtemp(join(tmpdir(),'qx-compare-api-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'a.txt'),'甲方支付100元');await writeFile(join(root,'b.txt'),'甲方支付200元');
  const routes=new Map(),registered=new Map(),header={id:'s',cwd:root};let authorized=0;
  let cwd=root;const ctx={workingDirectory:{get:()=>cwd},sessions:{get:id=>id==='s'?{header}:undefined},sessionQuery:{listSessions:async()=>[]},workspaceFiles:{stat:async()=>{authorized++},list:async()=>({path:'',entries:(await readdir(root)).map(name=>({name,type:'file'})),truncated:false})},connection:{fetch:{register:r=>routes.set(r.path,r)}},tools:{register:r=>registered.set(r.name,r)}};
  feature.installContractComparison(ctx);
  async function call(route,body,headers={}){return routes.get('/api/qx-compare/'+route).fetch(new Request('http://localhost/api/qx-compare/'+route,{method:'POST',headers:{'content-type':'application/json','x-qx-compare':'1',...headers},body:JSON.stringify(body)}));}
  assert.equal((await call('compare',{sessionId:'s',before:'a.txt',after:'b.txt'},{origin:'https://hostile.invalid'})).status,403);
  const response=await call('compare',{sessionId:'s',before:'a.txt',after:'b.txt'});assert.equal(response.status,200);const result=await response.json();assert.equal(result.equal,false);assert.equal(authorized,2);
  assert.equal((await (await call('context',{sessionId:'s',path:join(root,'a.txt')})).json()).initialPath,'a.txt');
  assert.equal((await call('locate',{sessionId:'s',reference:result.changes[0].before.reference})).status,200);
  assert.equal((await call('compare',{sessionId:'missing',before:'a.txt',after:'b.txt'})).status,404);
  const tool=registered.get('contract_compare');assert.ok(tool);const output=JSON.parse(await tool.execute({before:'a.txt',after:'b.txt'},{agent:{session:{id:'s'}}}));assert.equal(output.equal,false);
  assert.ok(result.rows.length);assert.equal('rows' in output,false,'full document text must not bypass tool pagination');
  assert.deepEqual(output.changes[0].facets,['amount']);
  for(const side of ['before','after']){
    assert.deepEqual(output.changes[0][side].reference,result.changes[0][side].reference);
  }
  assert.ok(routes.has('/api/qx-compare/analysis-draft'),'separate analysis preparation route missing');
  const analysis={sessionId:'s',before:{path:result.before.path,sha256:result.before.sha256},after:{path:result.after.path,sha256:result.after.sha256},party:'甲方（买方）'};
  const draft=await call('analysis-draft',analysis);assert.equal(draft.status,200);const prepared=await draft.json();
  assert.match(prepared.text,/AI法律影响分析/);assert.match(prepared.text,/甲方（买方）/);assert.match(prepared.text,/解除/);assert.match(prepared.text,/文字差异事实与法律判断分开/);
  assert.match(prepared.text,/计算基数/);assert.match(prepared.text,/付款节点/);assert.match(prepared.text,/正常分期/);
  const before='采购方收到发票后支付合同总价的60%。',after='采购方开具发票后支付当批货款的60%。';
  await writeFile(join(root,'原合同.txt'),before);await writeFile(join(root,'修订稿.txt'),after);
  const compared=JSON.parse(await tool.execute({before:'原合同.txt',after:'修订稿.txt'},{agent:{session:{id:'s'}}}));
  assert.deepEqual(compared.changes[0].facets,['paymentBase','paymentTrigger']);
  for(const [side,quote] of [['before',before],['after',after]]){
    const evidence=compared.changes[0][side];
    assert.equal(evidence.text,quote);
    const original=await call('locate',{sessionId:'s',reference:evidence.reference});
    assert.equal(original.status,200);assert.equal((await original.json()).text,quote);
  }
  const unknown=await call('analysis-draft',{...analysis,party:''});assert.equal(unknown.status,200);assert.match((await unknown.json()).text,/原对话.*立场/);
  assert.equal((await call('analysis-draft',{...analysis,party:123})).status,400);
  await writeFile(join(root,'a.txt'),'原文件在分析前已改动');assert.equal((await call('analysis-draft',analysis)).status,409);await writeFile(join(root,'a.txt'),'甲方支付100元');
  cwd=join(root,'other');await mkdir(cwd);await writeFile(join(cwd,'a.txt'),'甲方支付100元');await writeFile(join(cwd,'b.txt'),'甲方支付300元');
  assert.equal((await call('locate',{sessionId:'s',reference:result.changes[0].before.reference})).status,409);
  const moved=await (await call('compare',{sessionId:'s',before:'a.txt',after:'b.txt'})).json();assert.equal(moved.changes[0].after.text,'甲方支付300元');
});
