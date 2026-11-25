const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {createRequire}=require('node:module');
const dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const web=createRequire(dsh.resolve('@deepseek-ai/dsh-web-app/package.json'));
const source=fs.readFileSync(web.resolve('@deepseek-ai/dsh-client-ui-workspace/client'),'utf8');
const start=source.indexOf('createInWorkspace(workspace, options) {');
const end=source.indexOf('\n\t\t\t/**',start);
assert.ok(start>0&&end>start);
const create=vm.runInNewContext('({'+source.slice(start,end)+'})').createInWorkspace;
for(const mode of ['reception','contract','case','hearing','media'])test(`ordinary new chat skips the blank ${mode} workflow without deleting it`,()=>{
  const rows={business:{id:'business',blank:true,cwd:'/case'},ordinary:{id:'ordinary',blank:true,cwd:'/case'}};
  const owner={workspaces:{list:{getSnapshot:()=>({archivedSessionIds:[]})}},sessions:{list:{getSnapshot:()=>({ids:Object.keys(rows),byId:rows})}},canReuseBlank:id=>id!=='business',createNamed:request=>request};
  const result=create.call(owner,{workspaceId:'w',path:'/case',sessionIds:Object.keys(rows)},{});
  assert.equal(result.sessionId,'ordinary');assert.equal(rows.business.blank,true);
  delete rows.ordinary;
  assert.equal(create.call(owner,{workspaceId:'w',path:'/case',sessionIds:['business']},{}).sessionId,undefined);
});
test('ordinary blank reuse remains available without a business extension',()=>{
 const owner={workspaces:{list:{getSnapshot:()=>({archivedSessionIds:[]})}},sessions:{list:{getSnapshot:()=>({ids:['ordinary'],byId:{ordinary:{blank:true,cwd:'/case'}}})}},createNamed:request=>request};
 assert.equal(create.call(owner,{workspaceId:'w',path:'/case',sessionIds:['ordinary']},{}).sessionId,'ordinary');
});

test('an older window reloads the current contract settings before the lawyer retries',async t=>{
  const {WorkflowStore}=await import('./integration/business-workflows.mjs');
  const path=require('node:path'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qx-contract-windows-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=new WorkflowStore(dir),id='synthetic-contract';
  const first=store.update(id,{mode:'contract',party:'采购方',revision:0});
  const second=store.update(id,{review:'focused',focus:'付款期限',revision:first.revision});
  const snapshot={states:{[id]:first},index:[]},requests=[];
  const fetch=async(url,options)=>{
    assert.equal(new URL(url,'http://localhost').searchParams.get('sessionId'),id);
    requests.push(options.method||'GET');
    try{
      const state=options.body?store.update(id,JSON.parse(options.body)):store.get(id);
      return Response.json({state});
    }catch(error){return Response.json({error:error.message},{status:error.status});}
  };
  const api=business.slice(business.indexOf('  async function api('),business.indexOf('  const drafts='));
  const stateMethods=business.slice(business.indexOf('  function remember('),business.indexOf('  function useFlow('));
  const window={};
  vm.runInNewContext(business,{window,setTimeout,clearTimeout});
  const drafts=window.qxBusinessDrafts(fetch,()=>{});
  const localOptions={party:'供货方',review:'quick'};
  drafts.init(id,{draft:{contract_options:localOptions}});
  const save=vm.runInNewContext(api+stateMethods+';save',{
    snapshot,fetch,controller:new AbortController(),drafts,publish:patch=>Object.assign(snapshot,patch)
  });
  await assert.rejects(save(id,{party:'供货方'}),/已更新.*采购方.*重点审查.*付款期限/);
  assert.deepEqual(drafts.get(id).draft.contract_options,localOptions);
  assert.equal(snapshot.states[id].revision,second.revision);
  assert.equal(snapshot.states[id].focus,'付款期限');
  assert.equal(store.get(id).party,'采购方','another window’s change must not be overwritten on conflict');
  await save(id,{party:'供货方'});
  assert.deepEqual(requests,['POST','GET','POST']);
  assert.equal(store.get(id).party,'供货方');
  assert.equal(store.get(id).focus,'付款期限');
});

test('unsent attachments retain their existing session across navigation, then release on removal or teardown',async()=>{
 const window={},business=fs.readFileSync(require.resolve('./integration/business-client.js'),'utf8');
 vm.runInNewContext(business,{window});assert.equal(typeof window.qxCreateDraftRetainer,'function');
 let retained=0,released=0,changed;const rows={a:{},b:{}};
 const keeper=window.qxCreateDraftRetainer({list:{getSnapshot:()=>({byId:rows}),subscribe:fn=>{changed=fn;return()=>changed=null}},
   retain:(id,options)=>{assert.equal(options.source,'qxDraft');retained++;return {ready:Promise.resolve(),release:()=>released++}}});
 keeper.update('a',{attachmentIds:['original-receipt']});keeper.update('a',{attachmentIds:['original-receipt']});
 keeper.update('b',{attachmentIds:[]});assert.equal(retained,1);assert.equal(released,0);
 keeper.update('a',{attachmentIds:[]});assert.equal(released,1);
 keeper.update('b',{attachmentIds:['other-receipt']});delete rows.b;changed();assert.equal(released,2);
 keeper.update('a',{attachmentIds:['last-receipt']});keeper.dispose();keeper.dispose();
 assert.equal(released,3);assert.equal(changed,null);
});
const business=fs.readFileSync(require.resolve('./integration/business-client.js'),'utf8');
for(const phase of ['pending','ready'])test(`business creation follows workspace readiness: ${phase}`,()=>{
 const start=business.indexOf('  function Entries('),end=business.indexOf('  function ContractComparison(',start);
 const createElement=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)});
 const render=vm.runInNewContext('('+business.slice(start,end).trim()+')',{
  initialSelectionReady:true,useBusiness:()=>({busy:false,states:{},index:[]}),useSessions:()=>({phase,byId:phase==='ready'?{current:{id:'current',retainedBy:{mainView:1}}}:{}}),useWorkspaces:()=>({phase,items:phase==='ready'?[{workspaceId:'synthetic'}]:[]}),React:{useState:()=>[null,()=>{}]},
  h:createElement,modes:[{id:'contract',title:'合同审查'}],icon:()=>null,create:async()=>{},ctx:{uiWorkspace:{openSession(){}}}
 });
 const root=render({wide:true});const buttons=[];function walk(el){if(!el||typeof el!=='object')return;if(el.type==='button')buttons.push(el);for(const child of el.children||[])walk(child)}walk(root);
 assert.equal(buttons.find(el=>el.props['aria-label']==='新建合同审查对话').props.disabled,phase!=='ready');
});

test('business entry waits for the first workspace even when the empty list is ready',()=>{
 const start=business.indexOf('  function Entries('),end=business.indexOf('  function ContractComparison(',start);
 const render=vm.runInNewContext('('+business.slice(start,end).trim()+')',{
  initialSelectionReady:true,useBusiness:()=>({busy:false,states:{},index:[]}),useSessions:()=>({phase:'ready',byId:{}}),useWorkspaces:()=>({phase:'ready',items:[]}),React:{useState:()=>[null,()=>{}]},
  h:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)}),modes:[{id:'contract',title:'合同审查'}],icon:()=>null,create:async()=>{},ctx:{uiWorkspace:{openSession(){}}}
 });
 const root=render({wide:true});let entry;function walk(el){if(!el||typeof el!=='object')return;if(el.props['aria-label']==='新建合同审查对话')entry=el;for(const child of el.children||[])walk(child)}walk(root);
 assert.equal(entry.props.disabled,true);
});

for(const initialized of [false,true])test(`no current conversation after initial selection: ${initialized}`,()=>{
 const start=business.indexOf('  function Entries('),end=business.indexOf('  function ContractComparison(',start);
 const render=vm.runInNewContext('('+business.slice(start,end).trim()+')',{
  initialSelectionReady:initialized,useBusiness:()=>({busy:false,states:{},index:[]}),useSessions:()=>({phase:'ready',byId:{}}),useWorkspaces:()=>({phase:'ready',items:[{workspaceId:'synthetic'}]}),React:{useState:()=>[null,()=>{}]},
  h:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)}),modes:[{id:'contract',title:'合同审查'}],icon:()=>null,create:async()=>{},ctx:{uiWorkspace:{openSession(){}}}
 });
 const root=render({wide:true});let entry;function walk(el){if(!el||typeof el!=='object')return;if(el.props['aria-label']==='新建合同审查对话')entry=el;for(const child of el.children||[])walk(child)}walk(root);
 assert.equal(entry.props.disabled,!initialized);
});

test('an old confirmation and unmount flush cannot resurrect A or erase resumed edits B',async()=>{
 const window={};vm.runInNewContext(business,{window,setTimeout,clearTimeout});
 const saved=[];
 const drafts=window.qxBusinessDrafts(async(id,msg)=>{
   saved.push([id,msg.draft.case_handoff.summary]);return {draft_hash:msg.draft.case_handoff.summary};
 },()=>{});
 drafts.init('one',{});drafts.init('two',{});
 drafts.edit('one','case_handoff',{summary:'甲'});
 let confirm,started;
 const entered=new Promise(resolve=>{started=resolve;});
 const pending=drafts.commit('one',async hash=>{assert.equal(hash,'甲');started();await new Promise(resolve=>{confirm=resolve;});});
 const delayed=drafts.flush('one');
 await entered;
 drafts.edit('one','case_handoff',{summary:'乙'});
 drafts.edit('two','case_handoff',{summary:'不同会话'});
 confirm();await Promise.all([pending,delayed,drafts.flush('one'),drafts.flush('two')]);
 assert.deepEqual(saved.filter(([id])=>id==='one').map(([,text])=>text),['甲','乙']);
 assert.equal(drafts.get('one').draft.case_handoff.summary,'乙');
 assert.equal(drafts.get('two').draft.case_handoff.summary,'不同会话');
 await assert.rejects(drafts.commit('one',async()=>{throw Error('保存失败');}));
 assert.equal(drafts.get('one').draft.case_handoff.summary,'乙');
});

test('contract options stay out of the reading area after the first submission without discarding the draft or comparison',()=>{
  const start=business.indexOf('  function FlowDock('),end=business.indexOf('  function Reply(',start);
  const state={mode:'contract',party:'采购方'},record={draft:{contract_options:{review:'focused',focus:'付款条件'}},status:'草稿未保存'};
  const comparison=()=>null;
  const render=vm.runInNewContext('('+business.slice(start,end).trim()+')',{
    h:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)}),
    React:{Fragment:Symbol(),useState:value=>[value,()=>{}],useRef:current=>({current}),useEffect(){}},
    useFlow:()=>({state}),useBusiness:()=>({busy:false}),drafts:{get:()=>record},
    modes:[{id:'contract',title:'合同审查',hint:'先发合同'}],ContractComparison:comparison
  });
  function nodes(element){
    return element&&typeof element==='object'?[element,...element.children.flatMap(nodes)]:[];
  }
  const dock=blank=>render({session:{id:'contract-test',blank},input:{phase:'plain'}});
  const empty=nodes(dock(true));
  assert.ok(empty.some(el=>el.children.some(text=>typeof text==='string'&&text.includes('把合同拖入或上传'))));
  assert.ok(!empty.some(el=>el.type==='details'));
  const existing=dock(false),details=nodes(existing).find(el=>el.type==='details');
  assert.ok(details,'the nonblank conversation defaults to a disclosure');
  assert.equal(details.props.open,undefined);
  assert.deepEqual([...details.children[0].children],['合同审查选项']);
  assert.ok(nodes(details).some(el=>el.type===comparison));
  assert.equal(nodes(details).find(el=>el.props['aria-label']==='重点审查事项').props.value,'付款条件');
  assert.ok(!nodes(details).some(el=>el.type==='input'));
  assert.equal(nodes(details).find(el=>el.children.includes('采购方')).props['aria-pressed'],true);
  assert.ok(existing.children.some(el=>el?.children?.includes('重试保存')));
});

test('contract party shortcuts, custom input and focused drafts use one final confirmation',async()=>{
  const start=business.indexOf('  function FlowDock('),end=business.indexOf('  function Reply(',start);
  const state={mode:'contract',review:'full'},record={draft:{contract_options:{}},status:''};
  const changes=[],sent=[];
  const drafts={
    get:()=>record,
    edit:(id,group,patch)=>Object.assign(record.draft[group],patch),
    commit:async(id,apply)=>apply('draft-hash')
  };
  const h=(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)});
  const render=vm.runInNewContext('('+business.slice(start,end).trim()+')',{
    h,React:{Fragment:Symbol(),useState:value=>[value,()=>{}],useRef:current=>({current}),useEffect(){}},
    useFlow:()=>({state}),useBusiness:()=>({busy:false}),drafts,
    modes:[{id:'contract',title:'合同审查'}],ContractComparison:()=>null,
    save:async(id,patch)=>{Object.assign(state,patch);changes.push(patch)},send:(id,text)=>sent.push(text)
  });
  const draw=()=>{
    const root=render({session:{id:'one',blank:false},input:{phase:'plain',draft:'',attachmentIds:[]}});
    const visit=el=>el&&typeof el==='object'?[el,...el.children.flatMap(visit)]:[];
    return visit(root);
  };
  const button=text=>draw().find(el=>el.type==='button'&&el.children.includes(text));
  const field=name=>draw().find(el=>el.props['aria-label']===name);
  assert.ok(!draw().some(el=>el.type==='input'||el.type==='textarea'));
  button('采购方').props.onClick();
  assert.equal(button('采购方').props['aria-pressed'],true);
  assert.ok(!draw().some(el=>el.type==='input'||el.type==='textarea'));
  button('其他立场').props.onClick();
  field('其他我方立场').props.onChange({target:{value:'联合采购代表'}});
  button('重点审查').props.onClick();
  assert.equal(button('开始审查').props.disabled,true);
  field('重点审查事项').props.onChange({target:{value:'票据付款'}});
  assert.ok(!button('确认其他立场'));
  button('开始审查').props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  const last=changes.at(-1);
  assert.equal(last.party,'联合采购代表');assert.equal(last.review,'focused');
  assert.equal(last.focus,'票据付款');assert.equal(last.confirmed,true);
  assert.deepEqual(sent,['我方立场和审查程度已确认，请开始审查。']);
});
