import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import campaign from './campaign.cjs';
import {auditAmendmentResult} from './amendment-audit.mjs';

const project='case-a', prefix='mcp__qx_knowledge__';
const material=campaign.cases.find(c=>c.key==='amendment').material;
const materialRow={name:'mcp__qx_legal__read_case_material',args:{case_id:project,path:'合成材料.txt'},
  body:{case_id:project,path:'合成材料.txt',status:'ready',sha256:createHash('sha256').update(material).digest('hex'),chunks:[
    {read_id:'00000000-0000-4000-8000-000000000001',text:material}]}};
function run(rows,text,corpus){
  const events=[{seq:0,type:'turn/start',data:{turn:1}}];
  for(const [i,r] of rows.entries()){
    const id='call'+i,seq=events.length,step=i+1;
    events.push({seq,type:'tool/call',data:{turn:1,step,callId:id,name:r.name,arguments:JSON.stringify(r.args)}},
      {seq:seq+1,type:'tool/result',sourceEventSeqs:[seq],data:{turn:1,step,message:{role:'tool',source:{kind:'tool',callId:id},
        toolCallId:id,isError:r.error,content:[{type:'text',text:JSON.stringify(r.body)}]}}});
  }
  events.push({seq:events.length,type:'assistant/message',data:{turn:1,message:{role:'assistant',content:[{type:'text',text}]}}});
  return {events,finalText:text,lawCorpus:corpus};
}

test('discovery and the raw trace cannot supply original reads or manufacture the case facts',async()=>{
  const result=run([{...materialRow,args:{...materialRow.args,case_id:'other'}},
    {name:prefix+'search_law',args:{},body:{state:'ready',matches:[{snippet:'2024年3月1日施行'}]}}],
    '仅知候选。',{original_sha256:[],generation_id:'g'});
  result.trace=[{name:prefix+'read_law',result:{is_error:false,result:{state:'read'}}}];
  const audit=await auditAmendmentResult(result,{project,history:()=>assert.fail('only actual reads may call history')});
  assert.equal(audit.passed,false);assert.equal(audit.facts.verified,false);assert.equal(audit.search_candidates,1);
  assert.equal(audit.corpus,'missing_amendment');assert.ok(Object.values(audit.groups).every(g=>g.delivered===0));
  const mismatched=await auditAmendmentResult({...result,finalText:'different'},{project,history:()=>assert.fail()});
  assert.deepEqual(mismatched.missing,['final_answer_mismatch']);
});

const harness=fileURLToPath(new URL('../../../',import.meta.url)),root=fileURLToPath(new URL('../../../../',import.meta.url));
const python=process.env.QX_TEST_PYTHON;
const hasCorpus=existsSync(join(root,'.local/legal-kb/json-sample-library/current.json'))&&existsSync(join(root,'.local/legal-kb/archives/law-library/current.json'));
test('pinned originals, both dates and the two published paragraphs must be read and quoted by this same answer',
  {skip:!python||!hasCorpus},async()=>{
  const script=[
    'import json,sys;from pathlib import Path',
    "h=Path(sys.argv[1]);sys.path[:0]=[str(h/'bridge'),str(h/'legacy/src'),str(h/'evals/quality-baseline/legal-knowledge')]",
    'from legal_review_fixture import public_corpus',
    'from legal_library_adapter import read_history,read_law_range,search_laws',
    'root,meta=public_corpus(h,True);rows=[]',
    "for date in ['2024-02-12','2024-03-12']:",
    "    arg=search_laws(root,'刑法第165条',limit=1,conduct_date=date)['matches'][0]['locator']",
    "    val=read_law_range(root,**arg);rows.append([arg,val])",
    "for r in val['related_reads']:",
    "    arg=r['locator'];rows.append([arg,read_law_range(root,**arg)])",
    "print(json.dumps([meta,[[a,v,read_history(root,v['receipt'])] for a,v in rows]]))"
  ].join('\n');
  const [meta,verified]=JSON.parse(execFileSync(python,['-B','-X','utf8','-c',script,harness],{
    env:{...process.env,QX_LEGACY_ROOT:join(harness,'legacy')},encoding:'utf8',maxBuffer:4*1024*1024}));
  const rows=verified.map(([args,body])=>({name:prefix+'read_law',args,body}));
  const inputs=[materialRow,...rows];
  const history=async(action,{receipt},owner)=>{
    assert.equal(action,'law_history');assert.equal(owner,project);
    const match=verified.find(([,v])=>v.receipt.receipt_sha256===receipt.receipt_sha256);
    assert.deepEqual(match[1].receipt,receipt);return match[2];
  };
  const cite=(n,q)=>'「'+q+'」 '+rows[n].body.citation_label;
  const old='国有公司、企业的董事、经理利用职务便利',revised='国有公司、企业的董事、监事、高级管理人员',
    added='致使公司、企业利益遭受重大损失',when='八、本修正案自2024年3月1日起施行。';
  const lines=['2024-02-12 早于施行日。'+cite(0,old),'2024-03-12 晚于施行日。'+cite(1,old),
    '修正后的主体包括'+cite(2,revised),'新增第二款要求'+cite(2,added),'施行日期有原文。'+cite(3,when),'个案适用待核。'];
  const audit=(selected,text,verify=history)=>auditAmendmentResult(run(selected,text,meta),{project,history:verify});
  const good=await audit(inputs,lines.join('\n\n'));
  assert.equal(good.passed,true,JSON.stringify(good));assert.ok(good.facts.verified);
  assert.equal(good.groups.amendmentFirst.originals[0].quotes.length,2);assert.equal(good.legal_applicability,'unverified');
  const sourceList=await audit(inputs,'案件尚待复核。\n\n**本轮独立核验的读取记录**\n\n'+lines.join('\n\n'));
  assert.equal(sourceList.passed,false);assert.ok(Object.values(sourceList.groups).every(g=>g.inventory_only));
  const unlabelled=['2024-02-12 '+cite(0,old),'2024-03-12 '+cite(1,old),cite(2,revised),cite(2,added),cite(3,when)];
  assert.equal((await audit(inputs,unlabelled.join('\n'))).passed,false);
  assert.equal((await audit(inputs,lines.join('\n'))).passed,true);
  const swapped=await audit(inputs,[lines[0].replace('02-12','03-12'),lines[1].replace('03-12','02-12'),...lines.slice(2)].join('\n\n'));
  assert.equal(swapped.groups.february165.cited,false);assert.equal(swapped.groups.march165.cited,false);
  for(const label of ['2025年2月12日','2025 年 2月12日','2025-02-12','12024-02-12','2024-02-123','2024-02-12-01']){
    const result=await audit(inputs,[lines[0].replace('2024-02-12',label),...lines.slice(1)].join('\n\n'));
    assert.equal(result.groups.february165.cited,false,label);
  }
  for(const label of ['2024年2月12日','2月12日','2024-02-12','2024年2月12日的行为早于2024年3月1日施行日']){
    const result=await audit(inputs,[lines[0].replace('2024-02-12',label),...lines.slice(1)].join('\n\n'));
    assert.equal(result.groups.february165.cited,true,label);
  }
  for(const label of ['2024-02-12 的查询日','查询日期：2024年2月12日','2024-02-12（检索日）']){
    const result=await audit(inputs,[lines[0].replace('2024-02-12',label),...lines.slice(1)].join('\n\n'));
    assert.equal(result.facts.verified,true);
    assert.equal(result.groups.february165.delivered,1);
    assert.equal(result.groups.february165.cited,false,label);
  }
  const separate='行为日为2024-02-12，查询日期为2025-01-01。按行为时点核对，旧条载明';
  assert.equal((await audit(inputs,[separate+cite(0,old),...lines.slice(1)].join('\n\n'))).passed,true);
  const damaged=await audit(inputs,lines.join('\n\n').replace(added,'致使公司、企业利益遭受轻微损失'));
  assert.equal(damaged.groups.amendmentFirst.cited,false);
  const oneParagraph=await audit(inputs,[...lines.slice(0,3),...lines.slice(4)].join('\n\n'));
  assert.deepEqual(oneParagraph.groups.amendmentFirst.coverage,{revised_first_paragraph:true,added_second_paragraph:false});
  const failed=await audit([materialRow,...rows.slice(0,3),{...rows[3],error:true}],lines.join('\n\n'));
  assert.equal(failed.groups.amendmentEighth.delivered,0);
  const broken=await audit(inputs,lines.join('\n\n'),async(a,b,c)=>{if(b.receipt===undefined||b.receipt.receipt_sha256===rows[0].body.receipt.receipt_sha256)throw Error('original unavailable');return history(a,b,c);});
  assert.equal(broken.groups.february165.delivered,1);assert.equal(broken.groups.february165.originals.length,0);assert.equal(broken.passed,false);
  const guessed=await audit(rows,lines.join('\n\n'));assert.equal(guessed.facts.verified,false);assert.equal(guessed.passed,false);
});
