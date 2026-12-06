import assert from 'node:assert/strict';
import test from 'node:test';
import {apply} from './index.mjs';
import {deliveriesInTurn} from './core.mjs';
import {reviewMaterialReads} from './read-mode.mjs';
import {llm} from '../../scripts/verified-delivery-harness.mjs';

const name='mcp__qx_legal__read_case_material';
const whole='请从整份合同中提取关键条款。';
const input={case_id:'当前案',path:'附件.txt',start:2,limit:5,revision_mode:'original'};
test('a whole-contract extraction without a skill call reaches the same final review as the first read',()=>{
 const receipt={case_id:input.case_id,path:input.path,chunks:[],total_chunks:0,sha256:'1'.repeat(64)};
 const messages=[{role:'user',content:[{type:'text',text:'请从整份合同提取全部关键条款。'}]},
  {role:'assistant',content:[{type:'tool-call',name,id:'读件',arguments:JSON.stringify({...input,contract_review:true})}]},
  {role:'tool',toolCallId:'读件',source:{kind:'tool',callId:'读件'},content:[{type:'text',text:JSON.stringify(receipt)}]}];
 assert.equal(deliveriesInTurn(messages)?.paymentReads[0]?.path,input.path);
 messages[0].content[0].text='请只读合同第一页。';
 assert.equal(deliveriesInTurn(messages),null);
 receipt.pdf_selection_review={marks:[{kind:'struck_alternative'}]};
 messages[2].content[0].text=JSON.stringify(receipt);
 messages[0].content[0].text='请核对租约原件后保存。';
 assert.equal(deliveriesInTurn(messages)?.paymentReads[0]?.path,input.path);
 messages[0].content[0].text='不用核对原件，列出文件名。';
 assert.equal(deliveriesInTurn(messages),null);
 messages[0].content[0].text='请核对租约原件后保存。';
 messages[1].content[0].arguments=JSON.stringify({...input,contract_review:false});
 assert.equal(deliveriesInTurn(messages),null);
});
function events(args,reason='tool-calls',tool=name){
 const raw=JSON.stringify(args);
 return [{type:'block-start',index:0,blockType:'tool-call'},
  ...[raw.slice(0,12),raw.slice(12)].map((argumentsDelta,i)=>({type:'tool-call-delta',index:0,...(!i&&{id:'读件',name:tool}),argumentsDelta})),
  {type:'block-end',index:0,block:{type:'tool-call',id:'读件',name:tool,arguments:raw}},
  {type:'finish',reason:{kind:reason}}];
}
async function stream(text,chunks){
 let hook;
 apply({on:(_event,fn)=>{hook=fn;},serial:async e=>e==='qx/knowledge/resolve-session'?{project:'当前案',revision:0}:null},{workspace:'测试工作区'});
 const options=llm.markAgentLoopRequest({sessionId:'会话',messages:[{id:'请求',role:'user',source:{kind:'user'},content:[{type:'text',text}]}]});
 const result=[];
 for await(const c of hook(options,async function*(){yield* chunks;}))result.push(c);
 return result;
}
test('the first whole-contract read carries review mode in both streamed and executed arguments',async()=>{
 const output=await stream(whole,events(input)),block=output.find(c=>c.type==='block-end').block;
 assert.equal(block.id,'读件');
 assert.deepEqual(JSON.parse(block.arguments),{...input,contract_review:true});
 assert.equal(output.filter(c=>c.type==='tool-call-delta').map(c=>c.argumentsDelta).join(''),block.arguments);
});
test('requests to check original leases issue a reviewed read before the marks are known',async()=>{
 for(const wording of ['请核对本案租约原件，把前述审查结果保存到本案。','请全面审阅这份租约。']){
  const output=await stream(wording,events(input));
  assert.equal(JSON.parse(output.find(c=>c.type==='block-end').block.arguments).contract_review,true);
 }
 for(const wording of ['把租约原件的文件名存下来。','这份租约不用核对原件。']){
  assert.deepEqual(await stream(wording,events(input)),events(input));
 }
});

test('ordinary reads, explicit choices, foreign cases and incompletely emitted calls keep their arguments',async()=>{
 for(const [text,args,reason,tool] of [
  ['看看这个合同的第2页',input],['不必审查整份合同，只读第2页。',input],
  ['整份合同提取关键条款，contract_review=false。',input],
  [whole,{...input,contract_review:false}],[whole,{...input,contract_review:true}],
  [whole,{...input,case_id:'另一案'}],[whole,{...input,version:1}],
  [whole,input,'max-tokens'],[whole,input,'tool-calls','mcp__qx_legal__read_case_note']
 ]){
  const chunks=events(args,reason,tool);
  assert.deepEqual(await stream(text,chunks),chunks);
 }
});
test('a provider that throws midway still exposes the original partial tool events and error',async()=>{
 const partial=events(input).slice(0,2),failure=Error('stream closed');
 async function* interrupted(){yield* partial;throw failure;}
 const seen=[];
 const options={sessionId:'会话',messages:[{role:'user',content:[{type:'text',text:whole}]}]};
 await assert.rejects(async()=>{
  for await(const c of reviewMaterialReads(options,interrupted,()=>assert.fail('incomplete call')))seen.push(c);
 },err=>err===failure);
 assert.deepEqual(seen,partial);
});
