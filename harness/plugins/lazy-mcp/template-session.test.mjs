import assert from 'node:assert/strict';
import test from 'node:test';
import {callTemplateForSession} from './index.mjs';

test('other Word writers reject output from a different project',async()=>{
  const owner='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  for(const tool of ['write_word_draft','write_review_word','render_custom_word_template']){
    const deliver=relative_path=>callTemplateForSession(tool,{}, {}, async(_name,_args,_exec,meta)=>{
      assert.equal(meta.qxProject,owner);
      return {structuredContent:{case_id:owner,relative_path}};
    },()=>({project:owner,revision:1}));
    await assert.rejects(deliver('drafts/other/稿.docx'),/当前案件/);
    await deliver('drafts/'+owner+'/稿.docx');
    if(tool==='write_review_word'){
      const result={structuredContent:{status:'not_written',applied:0}};
      assert.equal(await callTemplateForSession(tool,{}, {},async()=>result,()=>({project:owner,revision:1})),result);
    }
  }
});

test('a saved opinion requires the bound case and the exact version even when export is retried',async()=>{
  const owner='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',args={note_id:'n',content_sha256:'d'.repeat(64)};
  const receipt={case_id:owner,note_ids:['n'],note_versions:[{id:'n',sha256:args.content_sha256}]};
  const request=(value,project=owner)=>callTemplateForSession('write_contract_opinion',args,{},async(name,input,exec,meta)=>{
    assert.equal(meta.qxProject,owner);
    return {structuredContent:value};
  },()=>({project,revision:1}));
  await assert.rejects(request({...receipt,case_id:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'}),/当前案件/);
  await assert.rejects(request({...receipt,note_versions:[{id:'n',sha256:'e'.repeat(64)}]}),/版本/);
  await assert.rejects(request(receipt,'inbox'),/当前案件/);
  assert.deepEqual((await request(receipt)).structuredContent,receipt);
});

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
