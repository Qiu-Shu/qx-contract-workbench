import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';

test('the shipped web profile enables the native browser while an explicit user opt-out still wins',async()=>{
  const {bundlePatchPaths,composeEntries,loadOverlayPatches}=await import('@deepseek-ai/dsh-app-boot');
  const require=createRequire(import.meta.url);
  const profile=require('../../packaging/payload-config/profile-package.json');
  const name='@qunxing/desktop-session';
  assert.ok(profile.dsh.profile.bundles.indexOf(name)>profile.dsh.profile.bundles.indexOf('@deepseek-ai/dsh-web-app'));
  const web=require.resolve('@deepseek-ai/dsh-web-app/package.json');
  const patches=(root,manifest)=>bundlePatchPaths(root,manifest.dsh.bundle).flatMap(file=>loadOverlayPatches('dsh',file));
  const layers=[patches(dirname(web),require(web)),patches(fileURLToPath(new URL('.',import.meta.url)),require('./package.json'))];
  const browser=layers=>composeEntries(layers).find(entry=>entry.id==='ui-sidebar-browser');
  assert.equal(browser(layers).disabled,false);
  assert.equal(browser([...layers,[{id:'ui-sidebar-browser',disabled:true}]]).disabled,true);
});

async function load(globals={}){
  const window={};
  vm.runInNewContext(await readFile(new URL('./evidence-client.js',import.meta.url),'utf8'),{window,URL,Map,Set,...globals});
  return window;
}
function observable(value){const listeners=new Set();return {getSnapshot:()=>value,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},set(next){value=next;for(const fn of [...listeners])fn()},size:()=>listeners.size};}
test('automatic evidence opening is once per session and preserves the composer focus',async()=>{
  const {qxCreateEvidenceAutoOpen:create}=await load(),calls=[],handled=new Set();let current='a',focused=0;
  const auto=create({handled,current:()=>current,narrow:()=>false,expanded:()=>false,activeKind:()=>undefined,open:id=>calls.push(id),preserveFocus:fn=>{fn();focused++}});
  auto.update('a',0);assert.equal(calls.length,0);
  auto.update('a',1);auto.update('a',2);assert.deepEqual(calls,['a']);assert.equal(focused,1);
  // Hiding/closing the right pane cannot re-arm it.
  auto.update('a',3);assert.equal(calls.length,1);
  current='b';auto.update('b',1);assert.deepEqual(calls,['a','b']);
  auto.update('a',4);assert.equal(calls.length,2);
});
test('automatic opening never replaces an open original, takes over narrow screens or retries after obstruction',async()=>{
  const {qxCreateEvidenceAutoOpen:create}=await load(),calls=[];let narrow=false,kind='browser',expanded=true;
  const auto=create({handled:new Set(),current:()=> 'a',narrow:()=>narrow,expanded:()=>expanded,activeKind:()=>kind,open:id=>calls.push(id),preserveFocus:fn=>fn()});
  auto.update('a',1);expanded=false;kind=undefined;auto.update('a',2);assert.equal(calls.length,0);
  narrow=true;const other=create({handled:new Set(),current:()=> 'b',narrow:()=>narrow,expanded:()=>false,activeKind:()=>undefined,open:id=>calls.push(id),preserveFocus:fn=>fn()});
  other.update('b',1);narrow=false;other.update('b',2);assert.equal(calls.length,0);
});
test('session event subscriptions rebind, ignore live chunks and release every listener',async()=>{
  const {qxCreateEvidenceHub:create}=await load(),a=observable({entries:[],hasMore:true}),b=observable({entries:[],hasMore:false});
  const list=observable({}),mounted=observable('a'),bindings={a:{eventSource:a},b:{eventSource:b}},updates=[];
  const model={build:input=>({...input,sources:[],messages:[]})};
  const hub=create({sessions:{list,binding:id=>bindings[id]},sidebarRight:{mounted}},model,(id)=>updates.push(id));
  const store=hub.store('a'),stop=store.subscribe(()=>{});
  const event={type:'event',event:{seq:1,type:'assistant/message',data:{}}};
  a.set({entries:[event],hasMore:true});const snapshot=store.getSnapshot();
  a.set({entries:[event,{type:'transient',event:{type:'assistant/live-chunk'}}],hasMore:true});assert.equal(store.getSnapshot(),snapshot);
  mounted.set('b');stop();assert.equal(a.size(),0);assert.equal(b.size(),1);
  const replacement=observable({entries:[event],hasMore:false});bindings.b={eventSource:replacement};list.set({});assert.equal(b.size(),0);assert.equal(replacement.size(),1);
  assert.equal(hub.store('b').getSnapshot().model.sessionId,'b');
  hub.dispose();assert.equal(replacement.size(),0);assert.equal(list.size(),0);assert.equal(mounted.size(),0);
});
test('source focus highlights only a literal quoted passage present in the saved original',async()=>{
  const {qxEvidenceExactQuote:quote}=await load();
  assert.equal(quote('请看“明确约定通知期限”的内容',{status:'read-text',text:'双方应当明确约定通知期限。'}),'明确约定通知期限');
  assert.equal(quote('请看“明确约定通知期限”的内容',{status:'search-summary',excerpt:'双方应当明确约定通知期限。'}),'');
  assert.equal(quote('第十二条明确规定',{text:'双方应当明确约定通知期限。'}),'');
  assert.equal(quote('“并未出现的原文”',{text:'双方应当明确约定通知期限。'}),'');
});
test('a document original is revalidated through the existing citation API and cannot land in a different session',async()=>{
  const {qxReadEvidenceDocument:read}=await load();
  const id='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',sha='a'.repeat(64),reference=`KB:${id}:0:${sha.slice(0,12)}:${'b'.repeat(16)}`;
  const source={recorded:true,type:'document',sessionId:'a',reference,documentId:id,sha256:sha};
  let current='a',calls=0;
  const data={citation:reference,document_id:id,sha256:sha,ordinal:0,text:'合成原文片段'};
  const options={current:()=>current,fetch:async(url,init)=>{calls++;assert.ok(url.endsWith(encodeURIComponent(reference)));assert.equal(init.headers['x-qx-knowledge'],'1');return {ok:true,headers:{get:()=> 'application/json'},json:async()=>data}}};
  assert.equal((await read(source,options)).text,data.text);
  const wrong={...options,fetch:async()=>({ok:true,headers:{get:()=> 'application/json'},json:async()=>({...data,sha256:'c'.repeat(64)})})};
  await assert.rejects(read(source,wrong),/版本/);
  const stale={...options,fetch:async()=>{current='b';return {ok:true,headers:{get:()=> 'application/json'},json:async()=>data}}};
  await assert.rejects(read(source,stale),/对话/);
  await assert.rejects(read({...source,reference:'file:///secret'},options),/引用/);
  assert.equal(calls,1);
});

test('a previously collapsed dock or another open resource consumes the first opportunity',async()=>{
  const {qxCreateEvidenceAutoOpen:create}=await load();
  for(const [expanded,kind,occupied] of [[false,'guide',false],[true,'guide',true],[false,'browser',false]]){
    let opened=false;
    const handled=new Set(),auto=create({handled,current:()=> 'a',narrow:()=>false,expanded:()=>expanded,
      activeKind:()=>kind,occupied:()=>occupied,preserveFocus:fn=>fn(),open:()=>{opened=true}});
    auto.update('a',1);assert.equal(opened,false);assert.ok(handled.has('a'));
  }
});

test('the panel retains individual answer snapshots and a later read of the same URL',async()=>{
  const {qxEvidenceRows:rows}=await load();
  const final={id:'same',turn:2,latestSeq:30,status:'read-text',text:'version three'};
  const messages=[{id:'a',seq:10},{id:'b',seq:20}];
  const result=rows({sources:[final]},messages,2,(_model,msg)=>[{...final,latestSeq:msg.seq-1,
    ...(msg.id==='a'?{status:'search-summary',text:''}:{text:'version two'})}]);
  assert.deepEqual(Array.from(result,row=>row.source.text),['','version two','version three']);
  assert.deepEqual(Array.from(result,row=>row.message?.id),['a','b',undefined]);
  assert.equal(new Set(result.map(row=>row.key)).size,3);
});

test('history return loads through the precise answer and abandons a switch before focusing',async()=>{
  const {qxRevealEvidenceAnswer:reveal}=await load();
  const message={seq:71},calls=[];
  let mounted=false,active=true;
  const node={isConnected:true,parentElement:null,matches:()=>false,closest:()=>null,getClientRects:()=>[{}],
    scrollIntoView:()=>calls.push('scroll'),focus:()=>calls.push('focus')};
  const options={findNode:()=>mounted?node:null,active:()=>active,frame:()=>Promise.resolve(),hidePane:()=>calls.push('pane'),
    loadThrough:async seq=>{calls.push(seq);mounted=true}};
  assert.ok(await reveal(message,options));assert.deepEqual(calls,[71,'pane','scroll','focus']);
  mounted=false;calls.length=0;
  assert.equal(await reveal(message,{...options,loadThrough:async()=>{active=false;mounted=true}}),false);
  assert.equal(calls.length,0);
});

test('only keyboard activation of the focused control can hand off its focus after a tab mounts',async()=>{
  const {qxEvidenceKeyboardMove:move}=await load();
  const doc={body:{}},sender={ownerDocument:doc,isConnected:true,getClientRects:()=>[{}],closest:()=>null};
  const destination={isConnected:true,focus:()=>{doc.activeElement=destination}};
  const keyboard={detail:0,button:0};doc.activeElement=sender;
  for(const change of [{detail:1},{button:1},{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true}]){
    assert.equal(move({...keyboard,...change},sender),undefined);
  }
  const pending=move(keyboard,sender);
  doc.activeElement={};assert.equal(pending(destination),false);
  assert.equal(move(keyboard,sender),undefined);
  doc.activeElement=sender;assert.equal(move(keyboard,sender)(destination),true);
  doc.activeElement=sender;const detached=move(keyboard,sender);sender.isConnected=false;doc.activeElement=doc.body;
  assert.equal(detached(destination),true);
});

test('only an explicit Enter on the focused native tab follows a return after its strip rerenders',async()=>{
  const {qxEvidenceKeyboardMove:move}=await load(),doc={body:{}};
  const header={ownerDocument:doc,isConnected:true},newHeader={},back={isConnected:true,focus:()=>{doc.activeElement=back}};
  const enter={type:'keydown',key:'Enter'};doc.activeElement=header;
  for(const event of [{...enter,key:'ArrowLeft'},{...enter,key:'ArrowRight'},{...enter,repeat:true},{...enter,ctrlKey:true}]){
    assert.equal(move(event,header),undefined);
  }
  const resume=move(enter,header);
  doc.activeElement={};assert.equal(resume(back,newHeader),false);
  doc.activeElement=newHeader;assert.equal(resume(back,newHeader),true);
});

test('a keyboard source chip waits only inside its own dock and releases an absent row',async()=>{
  const listeners=new Map();
  const dock={querySelectorAll:()=>[],addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:type=>listeners.delete(type)};
  const doc={querySelector:selector=>selector.includes('"s"')?dock:null};
  const sender=new EventTarget();sender.ownerDocument=doc;doc.activeElement=sender;
  const mounted=observable('s'),slots=new Map(),frames=new Set(),timers=new Set();
  let observed=null;
  class Observer{
    observe(node){assert.equal(node,dock);observed=node}
    disconnect(){observed=null}
  }
  const w=await load({MutationObserver:Observer,CSS:{escape:id=>id},Event,document:doc});
  Object.assign(w,{dispatchEvent:()=>{},requestAnimationFrame:fn=>{frames.add(fn);return fn},cancelAnimationFrame:fn=>frames.delete(fn),
    setTimeout:fn=>{timers.add(fn);return fn},clearTimeout:fn=>timers.delete(fn),
    qxEvidenceModel:{build:()=>({messages:[{turn:1,seq:9}],sources:[{id:'source',turn:1}]}),citationsForMessage:m=>m.sources}});
  const ctx={sidebarRight:{mounted,active:()=>({id:'evidence-tab',kind:'qx-evidence'}),openTab(){}},
    sidebarRightTabs:{register:()=>()=>{}},sessions:{list:observable({}),binding:()=>null},
    slots:{inject:(_slot,attach)=>attach(),register:({name},component)=>{slots.set(name,component);return()=>{}}}};
  const React={createElement:(type,props,...children)=>({type,props,children}),useMemo:read=>read(),useSyncExternalStore:(_subscribe,read)=>read()};
  const dispose=w.qxInstallEvidence(ctx,React);
  const turn=slots.get('conversation.chat.turnTail')({turn:1,useSession:select=>select({id:'s'})});
  const activate=()=>turn.children[1][0].props.onClick({detail:0,button:0,currentTarget:sender});
  activate();assert.equal(observed,dock);assert.ok(listeners.has('keydown'),'the new dock can return from its native browser');
  const leave=new Event('blur');Object.defineProperty(leave,'relatedTarget',{value:{matches:()=>false}});sender.dispatchEvent(leave);
  assert.equal(observed,null);assert.equal(timers.size,0);assert.equal(frames.size,0);
  activate();[...timers][0]();assert.equal(observed,null);assert.equal(frames.size,0);
  activate();mounted.set('other');assert.equal(observed,null);assert.equal(timers.size,0);
  assert.equal(listeners.size,0);dispose();assert.equal(mounted.size(),0);
});

test('stored contract receipt is checked by session, saved answer, locator, version and original text',async()=>{
  const {qxReadEvidenceMaterial:read}=await load();
  const material={location:'position',citationContext:'file.txt — position'},source={recorded:true,sessionId:'s',asOfSeq:41,sha256:'5'.repeat(64),text:'exact',material};
  const data={text:'exact',reference:{location:material.location,sha256:source.sha256}};
  let returned=data,session='s',calls=0;
  const options={current:()=>session,fetch:async(url,init)=>{
    calls++;assert.equal(url,'/api/qx-compare/message-source');
    assert.deepEqual(JSON.parse(init.body),{sessionId:'s',messageSeq:41,location:'position',citationContext:material.citationContext});
    return {ok:true,headers:{get:()=> 'application/json'},json:async()=>returned};
  }};
  assert.equal((await read(source,options)).text,'exact');
  returned={...data,text:'changed'};await assert.rejects(read(source,options),/不一致/);
  session='other';await assert.rejects(read(source,options),/切换/);
  assert.equal(calls,2);
});
