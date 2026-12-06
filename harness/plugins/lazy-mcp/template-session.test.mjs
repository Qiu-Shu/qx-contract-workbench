import assert from 'node:assert/strict';
import test from 'node:test';
import {callTemplateForSession} from './index.mjs';

test('automatic template tools bind reads and saved Word receipts to the actual chat case', async () => {
  const a='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', b='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  let current={project:a,revision:1};
  const binding=()=>current;
  const select=(call,exec={})=>callTemplateForSession('list_document_templates',{task:'办理本案事项'},exec,call,binding);
  const generated=call=>callTemplateForSession('generate_document_from_template',{}, {},call,binding);
  const raw={content:[],structuredContent:{templates:[],current_case_id:b}};
  const chosen=await select(async(name,args,exec,meta)=>{assert.deepEqual(meta,{qxProject:a});return raw;});
  assert.equal(chosen.structuredContent.current_case_id,a);
  assert.deepEqual(JSON.parse(chosen.content[0].text),chosen.structuredContent);
  const saved={structuredContent:{delivery:{case_id:a}},content:[]};
  await callTemplateForSession('generate_document_from_template',{defer_formalities:true},{qxFieldRecord:'legal_engineering'},
    async(name,args,exec,meta)=>{assert.deepEqual(meta,{qxProject:a,qxFieldRecord:'legal_engineering'});return saved;},binding);
  await select(async(name,args,exec,meta)=>{assert.deepEqual(meta,{qxProject:a});return raw;},{qxFieldRecord:'legal_engineering'});
  assert.equal(await generated(async(name,args,exec,meta)=>{assert.deepEqual(meta,{qxProject:a});return saved;}),saved);
  const text=body=>({content:[{type:'text',text:JSON.stringify(body)}]});
  assert.equal(JSON.parse((await select(async()=>text(raw.structuredContent))).content[0].text).current_case_id,a);
  const savedText=text(saved.structuredContent);
  assert.equal(await generated(async()=>savedText),savedText);
  await assert.rejects(generated(async()=>text({delivery:{case_id:b}})),/当前案件/);
  await assert.rejects(generated(async()=>({...saved,structuredContent:{delivery:{case_id:b}}})),/当前案件/);
  await assert.rejects(select(async()=>{current={project:b,revision:2};return raw;}),/归属已变化/);
  current={project:'inbox',revision:3};
  assert.equal((await select(async(name,args,exec,meta)=>{assert.equal(meta,undefined);return raw;})).structuredContent.current_case_id,null);
  await assert.rejects(select(async()=>raw,{signal:AbortSignal.abort()}),{name:'AbortError'});
});
