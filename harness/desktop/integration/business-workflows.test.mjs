import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkflowStore,instructionsFor,installWorkflows} from './business-workflows.mjs';

function fixture(t){const dir=mkdtempSync(join(tmpdir(),'qx-flow-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return {dir,store:new WorkflowStore(dir)};}
test('mode persists across restart and cannot silently change an existing conversation',t=>{
  const {dir,store}=fixture(t);const a=store.update('session-a',{mode:'contract',revision:0});
  assert.equal(a.revision,1);assert.equal(new WorkflowStore(dir).get('session-a').mode,'contract');
  assert.throws(()=>store.update('session-a',{mode:'reception',revision:1}),/业务/);
  assert.equal(store.get('session-b'),null);assert.throws(()=>store.get('../outside'),/编号/);
});
test('contract waits for role and explicit review confirmation; focused review requires focus',t=>{
  const {store}=fixture(t);let a=store.update('contract',{mode:'contract',revision:0});
  assert.match(instructionsFor(a),/不得开始正式审查/);
  a=store.update('contract',{revision:a.revision,party:'乙方'});
  assert.match(instructionsFor(a),/不得开始正式审查/);
  assert.throws(()=>store.update('contract',{revision:a.revision,review:'focused',confirmed:true}),/重点/);
  a=store.update('contract',{revision:a.revision,review:'full',confirmed:true});
  assert.match(instructionsFor(a),/乙方/);assert.match(instructionsFor(a),/全面/);
  assert.doesNotMatch(instructionsFor(a),/不得开始正式审查/);
});
test('only focused review sends the saved focus to the model, including after reopening',t=>{
  const {dir,store}=fixture(t);
  const focus='只核对第七条里的尾款';
  let state=store.update('contract',{mode:'contract',revision:0,party:'采购方',review:'focused',focus,confirmed:true});
  assert.ok(instructionsFor(state).includes(focus));
  for(const review of ['full','quick','focused']){
    state=store.update('contract',{revision:state.revision,review,confirmed:true});
    const reopened=new WorkflowStore(dir).get('contract');
    assert.equal(reopened.focus,focus);
    assert.equal(instructionsFor(reopened).includes(focus),review==='focused');
  }
});
test('stale edits fail, signed engagement requires lawyer confirmation and survives restart',t=>{
  const {store}=fixture(t);store.update('reception',{mode:'reception',revision:0});
  assert.throws(()=>store.update('reception',{revision:0,stage:'quoted'}),/刷新/);
  assert.throws(()=>store.update('reception',{revision:1,stage:'engaged'}),/确认/);
  const state=store.update('reception',{revision:1,stage:'engaged',confirmEngagement:true});
  assert.equal(state.stage,'engaged');assert.ok(state.engagementConfirmedAt);
});
test('case handoff only accepts explicitly confirmed summary from a reception conversation',t=>{
  const {store}=fixture(t);store.update('source',{mode:'reception',revision:0});
  assert.throws(()=>store.update('case',{mode:'case',revision:0,sourceSessionId:'source',summary:'已确认的合同款争议'}),/确认/);
  const state=store.update('case',{mode:'case',revision:0,sourceSessionId:'source',summary:'已确认的合同款争议',confirmHandoff:true});
  assert.equal(state.summary,'已确认的合同款争议');assert.match(instructionsFor(state),/已确认的合同款争议/);
  assert.equal(store.get('source').summary,undefined);
  assert.throws(()=>store.update('other',{mode:'case',revision:0,sourceSessionId:'absent',summary:'摘要',confirmHandoff:true}),/来源/);
});
test('reception contains conversion goal and reply format; arbitrary input is rejected',t=>{
  const {store}=fixture(t);const state=store.update('reception',{mode:'reception',revision:0});
  const prompt=instructionsFor(state);assert.match(prompt,/推进咨询和委托/);assert.match(prompt,/【可发送回复】/);assert.match(prompt,/【律师参考】/);assert.match(prompt,/不得自动发送/);
  assert.throws(()=>store.update('reception',{revision:1,admin:true}),/字段/);
  assert.throws(()=>store.update('reception',{revision:1,party:'甲方'}),/合同/);
});
test('HTTP route accepts the advertised Chinese handoff length and rejects stale or untrusted writes',async t=>{
  const {dir}=fixture(t);let route,section;
  installWorkflows({effect:fn=>fn(),systemPrompt:{context:value=>{section=value;return()=>{}}},sessions:{get:id=>id==='missing'?undefined:{id}},connection:{fetch:{register:value=>route=value}}},{directory:dir});
  const send=(id,input,headers={'content-type':'application/json','x-qx-workflow':'1'})=>route.fetch(new Request('http://localhost/api/qx-business/state?sessionId='+id,{method:'POST',headers,body:JSON.stringify(input)}));
  assert.equal((await send('source',{mode:'reception',revision:0})).status,200);
  assert.equal((await send('case',{mode:'case',revision:0,sourceSessionId:'source',summary:'中'.repeat(12000),confirmHandoff:true})).status,200);
  assert.equal((await send('source',{revision:0,stage:'quoted'})).status,409);
  assert.equal((await send('source',{revision:1,stage:'quoted'},{'content-type':'application/json'})).status,415);
  assert.equal((await send('missing',{mode:'case',revision:0})).status,409);
  assert.match(section.text({agent:{session:{id:'source'}}}),/推进咨询和委托/);
  assert.equal(section.text({agent:{session:{id:'other'}}}),'');
  assert.equal(section.interpolate,false);
});

test('unsubmitted fields survive restart without changing business context or another session',t=>{
  const {dir,store}=fixture(t);
  const old=store.update('a',{mode:'reception',revision:0});
  store.update('b',{mode:'reception',revision:0});
  const summary=' 待核实的中文摘要'.repeat(140);
  const first=store.saveDraft('a',{case_handoff:{summary}});
  assert.equal(new WorkflowStore(dir).getDraft('a').draft.case_handoff.summary,summary);
  assert.equal(store.getDraft('b').draft,null);
  assert.equal(store.get('a').revision,old.revision);
  assert.equal(instructionsFor(store.get('a')),instructionsFor(old));
  assert.throws(()=>store.saveDraft('a',{case_handoff:{confirmed:true}}));
  store.saveDraft('a',{case_handoff:{summary:'后来补写的内容'}});
  store.clearDraft('a',first.draft_hash);
  assert.equal(store.getDraft('a').draft.case_handoff.summary,'后来补写的内容');
});
test('contract confirmation clears only the matching draft snapshot',t=>{
  const {store}=fixture(t);store.update('c',{mode:'contract',revision:0});
  const first=store.saveDraft('c',{contract_options:{party:'甲方',focus:'付款',review:'focused'}});
  const second=store.saveDraft('c',{contract_options:{focus:'付款和解除'}});
  assert.equal(second.draft.contract_options.party,'甲方');
  assert.throws(()=>store.update('c',{revision:0,confirmed:true,submittedDraftHash:second.draft_hash}));
  store.update('c',{revision:1,party:'甲方',confirmed:true,submittedDraftHash:first.draft_hash});
  assert.equal(store.getDraft('c').draft_hash,second.draft_hash);
  store.update('c',{revision:2,party:'甲方',review:'focused',focus:'付款和解除',confirmed:true,submittedDraftHash:second.draft_hash});
  assert.equal(store.getDraft('c').draft,null);
});

test('lost case creation or cleanup response resumes the same handoff after restart',t=>{
  const {dir,store}=fixture(t);store.update('source',{mode:'reception',revision:0});
  const save={case_handoff:{summary:'合成交接'}};
  const {draft_hash}=store.saveDraft('source',save);
  assert.equal(store.handoffTarget('source',draft_hash),null);
  assert.equal(store.handoffTarget('source',draft_hash,'dest'),'dest');
  store.update('dest',{mode:'case',revision:0,sourceSessionId:'source',confirmHandoff:true,summary:'合成交接'});
  const reopened=new WorkflowStore(dir);
  assert.equal(reopened.handoffTarget('source',draft_hash,'other'),'dest');
  reopened.clearDraft('source',draft_hash);
  assert.equal(reopened.handoffTarget('source',draft_hash),'dest');
  reopened.saveDraft('source',save);
  assert.equal(reopened.handoffTarget('source',draft_hash),null);
});

test('the first saved checkpoint binds a legacy workflow to its profile and survives a later generation',t=>{
  const previousId=process.env.QX_PROFILE_ID,previousGeneration=process.env.QX_CONTEXT_GENERATION;
  t.after(()=>{
    if(previousId===undefined)delete process.env.QX_PROFILE_ID;else process.env.QX_PROFILE_ID=previousId;
    if(previousGeneration===undefined)delete process.env.QX_CONTEXT_GENERATION;else process.env.QX_CONTEXT_GENERATION=previousGeneration;
  });
  const dir=mkdtempSync(join(tmpdir(),'qx-scope-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new WorkflowStore(dir);
  delete process.env.QX_PROFILE_ID; store.update('contract',{mode:'contract',revision:0});
  process.env.QX_PROFILE_ID='profile-a';process.env.QX_CONTEXT_GENERATION='3';
  const saved=store.update('contract',{party:'甲',revision:1}).runScope;
  assert.equal(saved.profileId,'profile-a');assert.equal(saved.contextGeneration,3);assert.equal(saved.sessionId,'contract');assert.ok(saved.runId);
  process.env.QX_CONTEXT_GENERATION='5';
  assert.deepEqual(store.update('contract',{review:'full',revision:2}).runScope,saved);
});
