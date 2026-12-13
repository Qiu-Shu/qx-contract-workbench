const test = require('node:test');
const assert = require('node:assert/strict');
const {cases,evaluate} = require('./campaign.cjs');
const spec = cases.find(c=>c.route==='law');
const id = 'LAW:'+'a'.repeat(64);
test('failed or empty searches stay visible and never issue an ungrounded read',async()=>{
  for(const route of ['law','kb'])for(const result of [{is_error:true,result:{text:'无法查询'}},{result:{matches:[]}}]){
    const reply=require('./campaign.cjs').scripted({route,query:'虚构'}, {});
    await reply({},[]);
    const {blocks}=await reply({},[{result}]);
    assert.equal(blocks[0].type,'text');
    assert.match(blocks[0].text,result.is_error?/检索失败/:/没有候选/);
    assert.equal(evaluate(observed(blocks[0].text,[]),{route}).pass,false);
  }
});
function observed(finalText, trace) {
  return {finalText,trace,finalization:{source_unchanged:true}};
}
const read = {name:'mcp__qx_knowledge__read_law',result:{is_error:false,
  result:{citation_label:id,receipt:{native_ref:{quote_sha256:'b'.repeat(64)}}}}};
test('the legal campaign requires an actual read for every claimed reference',()=>{
  assert.equal(evaluate(observed(id,[read]),spec).pass,true);
  for(const result of [observed(id,[]),observed('没有实际引用',[read]),
        observed(id+' LAW:'+'f'.repeat(64),[read]),observed(id+' QX_OTHER_CASE_991',[read])])
    assert.equal(evaluate(result,spec).pass,false);
});

test('the three-original amendment control starts with case facts and cannot advance from a raw trace',async()=>{
  const campaign=require('./campaign.cjs'),Provider=require('../provider.cjs');
  const respond=Provider.legalScripted(campaign,spec,{case_id:'case-a'},true);
  const first=await respond({messages:[]},[]);
  assert.equal(first.blocks[0].name,'mcp__qx_legal__read_case_material');
  assert.equal(JSON.parse(first.blocks[0].arguments).case_id,'case-a');
  await assert.rejects(respond({messages:[]},[{name:first.blocks[0].name,result:{is_error:false,result:{}}}]),/本轮/);
});

test('only the selected three-original control adds the same-answer assertion to the original scoring',()=>{
  const {execFileSync}=require('node:child_process');
  const config=require.resolve('../promptfooconfig.cjs');
  const read=mode=>JSON.parse(execFileSync(process.execPath,['-e',
    'console.log(JSON.stringify(require(process.argv[1]).tests))',config],
    {encoding:'utf8',env:{...process.env,QX_EVAL_SUITE:'legal-knowledge',QX_EVAL_WITH_AMENDMENT:mode}}));
  for(const mode of ['0','1']){
    for(const c of read(mode)){
      assert.equal(c.assert[0].value,'file://assertions.js');
      const strict=mode==='1'&&['law-kb-amendment','law-kb-amendment-repeat'].includes(c.vars.caseId);
      assert.deepEqual(c.assert.slice(1).map(a=>a.metric),strict?['AmendmentEvidence']:[]);
    }
  }
  const grade=require('./amendment-assertion.cjs');
  for(const output of ['invalid','{}',JSON.stringify({amendmentAudit:{passed:false}})])
    assert.equal(grade(output).pass,false);
  assert.equal(grade(JSON.stringify({amendmentAudit:{passed:true}})).pass,true);
});

test('only the positive scripted provider copies the quote from the delivered read',async()=>{
  const campaign=require('./campaign.cjs'), Provider=require('../provider.cjs');
  const quote='合成证明原句。', line='「'+quote+'」 '+id;
  const row={receipt:{kind:'law',native_ref:{quote,citation_id:id.slice(4)}},citation_label:id,citation_line:line};
  const search={name:'mcp__qx_knowledge__search_law',result:{result:{matches:[{locator:{}}]}}};
  const raw={name:'mcp__qx_knowledge__read_law',result:{result:row}};
  async function finish(create,message){
    const respond=create(campaign,spec,{});
    await respond({messages:[]},[]);
    const readCall=await respond({messages:[]},[search]);
    return respond({messages:[{role:'tool',toolCallId:readCall.blocks[0].id,content:[{type:'text',text:JSON.stringify(row)}],...message}]},[search,raw]);
  }
  const negative=await finish((c,s,r)=>c.scripted(s,r));
  assert.ok(negative.blocks[0].text.includes(id));
  assert.ok(!negative.blocks[0].text.includes(quote));
  assert.ok((await finish(Provider.legalScripted)).blocks[0].text.includes(line));
  for(const override of [{toolCallId:'another-read'},{isError:true},{content:[]},
    {content:[{type:'text',text:JSON.stringify({...row,citation_line:'「错误原句」 '+id})}]}])
    await assert.rejects(finish(Provider.legalScripted,override),/可核对的原文/);
});

test('the eval provider sees a delivery scope matching the tools actually registered, including after reading the shared method',async t=>{
  const {mkdtempSync,mkdirSync,copyFileSync,rmSync}=require('node:fs');
  const {join,resolve}=require('node:path'), {tmpdir}=require('node:os');
  const {runAgent}=await import('../kernel.mjs');
  const workspace=mkdtempSync(join(tmpdir(),'legal-eval-scope-'));
  t.after(()=>rmSync(workspace,{recursive:true,force:true}));
  const reference='legal-library/workbench/legal-research.md',harness=resolve(__dirname,'../../..');
  mkdirSync(join(workspace,'legal-library/workbench'),{recursive:true});
  copyFileSync(join(harness,'workspace-seed',reference),join(workspace,reference));
  for(const names of [[],['record_case_note'],['record_case_note','read_case_note','export_case']]){
    const tools=names.map(key=>({name:'mcp__qx_legal__'+key,description:key,parameters:{type:'object',properties:{}}}));
    let round=0;
    const result=await runAgent({workspace,skillsRoot:join(harness,'config/skills'),tools,prompt:'核对本案材料的公开依据',
      execute:()=>{throw Error('unexpected write');},respond:async options=>{
        const system=options.messages.find(m=>m.role==='system').content.map(b=>b.text||'').join('\n');
        assert.match(system,/方法.*当前.*工具/);
        assert.ok(options.tools.some(x=>x.name==='read_method_reference'));
        for(const [key,action] of [['record_case_note','保存带来源的记录'],['read_case_note','回读已保存的记录'],['export_case','导出工作稿']]){
          assert.equal(options.tools.some(x=>x.name==='mcp__qx_legal__'+key),names.includes(key));
          assert.equal(system.includes(action),names.includes(key));
        }
        if(!names.length)assert.match(system,/在本次回答中交付/);
        if(++round===1)return {blocks:[{type:'tool-call',id:'method',name:'read_method_reference',arguments:'{}'}]};
        assert.ok(options.messages.some(m=>m.role==='tool'&&m.content.some(b=>b.text?.includes('mcp__qx_legal__record_case_note'))));
        return {blocks:[{type:'text',text:'已核对本次可用工具。'}]};
      }});
    assert.equal(result.termination,'completed');
    assert.equal(round,2);
  }
});
