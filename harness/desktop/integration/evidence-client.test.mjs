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
test('a cached legal read is invisible until its host turn is authorized, including stale in-flight decisions',async()=>{
  const w=await load({AbortController}),bus=new EventTarget(),pending=[];
  w.addEventListener=bus.addEventListener.bind(bus);w.removeEventListener=bus.removeEventListener.bind(bus);
  w.fetch=(url,opts)=>new Promise(resolve=>{pending.push({url,opts,finish:(ok,turn=1)=>resolve({ok,json:async()=>({turn,allowed:ok})})});});
  const law={id:'local',turn:1,lawReceipt:true,reference:'LAW:'+'1'.repeat(64),title:'旧案来源',text:'旧案原句',
    quality:{context:{conduct_date:'2024-02-12'}},locators:[{label:'旧案位置'}]};
  const eventSource=observable({entries:[{type:'event'}]}),mounted=observable('s');
  const ctx={sessions:{list:observable({}),binding:()=>({eventSource})},sidebarRight:{mounted}};
  const model={build:({sessionId,entries})=>({sessionId,messages:[],sources:entries.length?[law]:[]})};
  const hub=w.qxCreateEvidenceHub(ctx,model),store=hub.store('s');const visible=()=>store.getSnapshot().model.sources;
  assert.deepEqual([...visible()],[]);assert.equal(pending.length,1);
  assert.equal(pending[0].url,'/api/qx-knowledge/law-turn-access?sessionId=s&turn=1');assert.equal(pending[0].opts.cache,'no-store');
  pending[0].finish(true);await new Promise(setImmediate);assert.equal(visible()[0],law);
  bus.dispatchEvent(new Event('qx-knowledge-binding-changed'));assert.deepEqual([...visible()],[]);
  bus.dispatchEvent(new Event('qx-knowledge-binding-changed'));pending[1].finish(true);pending[2].finish(false);
  await new Promise(setImmediate);assert.deepEqual([...visible()],[]);
  bus.dispatchEvent(new Event('focus'));pending[3].finish(true,2);await new Promise(setImmediate);assert.deepEqual([...visible()],[]);
  bus.dispatchEvent(new Event('focus'));pending[4].finish(true);await new Promise(setImmediate);assert.equal(visible()[0],law);
  bus.dispatchEvent(new Event('blur'));assert.deepEqual([...visible()],[]);hub.dispose();
});
test('a completed native law answer retries a denied or pending turn check without polling streamed tokens',async()=>{
  const w=await load({AbortController}),pending=[];
  w.fetch=()=>new Promise(resolve=>pending.push(ok=>resolve({ok,json:async()=>({turn:1,allowed:ok})})));
  const item=(seq,type,data)=>({type:'event',event:{seq,type,data}}),start=item(1,'turn/start',{turn:1});
  const read=item(3,'tool/result',{turn:1}),law={turn:1,lawReceipt:true,latestSeq:3,text:'受当前案件约束'};
  const source=observable({entries:[start,read]}),model={build:({entries})=>({sources:entries.length?[law]:[],messages:[]})};
  const hub=w.qxCreateEvidenceHub({sessions:{list:observable({}),binding:()=>({eventSource:source})},sidebarRight:{mounted:observable('s')}},model);
  const visible=()=>hub.store('s').getSnapshot().model.sources.length;
  assert.equal(pending.length,1);pending[0](false);await new Promise(setImmediate);assert.equal(visible(),0);
  source.set({entries:[start,read,{type:'transient',event:{type:'assistant/live-chunk'}}]});assert.equal(pending.length,1);
  const notice=item(4,'user/message',{source:{kind:'qx-knowledge-budget',form:'notice'}});
  source.set({entries:[start,read,notice]});assert.equal(pending.length,2);
  const answer=item(5,'assistant/message',{turn:1,message:{role:'assistant',content:[{type:'text',text:'合成回答。'}]}});
  source.set({entries:[start,read,notice,answer]});assert.equal(pending.length,3);
  pending[1](true);await new Promise(setImmediate);assert.equal(visible(),0);
  pending[2](true);await new Promise(setImmediate);assert.equal(visible(),1);hub.dispose();
});
test('native law tool cards replace the default raw input and result viewer before turn access',async()=>{
  const w=await load({Event,AbortController}),bus=new EventTarget(),slots=new Map();
  w.addEventListener=bus.addEventListener.bind(bus);w.removeEventListener=bus.removeEventListener.bind(bus);w.dispatchEvent=bus.dispatchEvent.bind(bus);
  let allowed=false;w.fetch=async()=>({ok:allowed,json:async()=>({turn:1,allowed})});
  const source={id:'private-title',turn:1,lawReceipt:true,reference:'LAW:'+'a'.repeat(64),text:'private-quote',provenance:[{callId:'law-read'}]};
  w.qxEvidenceModel={build:({entries})=>({sources:entries.length?[source]:[],messages:[]})};
  const eventSource=observable({entries:[{type:'event'}]});
  const ctx={sessions:{list:observable({}),binding:()=>({eventSource})},sidebarRight:{mounted:observable('s')},sidebarRightTabs:{register:()=>()=>{}},
    slots:{inject:(_name,register)=>register(),register:(slot,render)=>{slots.set(slot.key,{slot,render});return()=>{};}}};
  const React={createElement:(tag,props,...children)=>({tag,props,children}),useMemo:f=>f(),useSyncExternalStore:(_subscribe,get)=>get()};
  const dispose=w.qxInstallEvidence(ctx,React);
  for(const name of ['search_law','read_law']){
    const {slot,render}=slots.get('mcp__qx_knowledge__'+name);
    const tree=render({...slot.inject('s'),callId:'law-read',phase:'result',block:{raw:source}});
    const text=JSON.stringify(tree);assert(text.includes('法规查阅记录'));
    for(const privateValue of [source.id,source.reference,source.text,'核对本轮资料'])assert(!text.includes(privateValue));
  }
  allowed=true;bus.dispatchEvent(new Event('qx-knowledge-binding-changed'));await new Promise(setImmediate);
  const {slot,render}=slots.get('mcp__qx_knowledge__read_law');
  assert(JSON.stringify(render({...slot.inject('s'),callId:'law-read',phase:'result'})).includes('核对本轮资料'));
  dispose();
});
test('source focus highlights only a literal quoted passage present in the saved original',async()=>{
  const {qxEvidenceExactQuote:quote}=await load();
  assert.equal(quote('请看“明确约定通知期限”的内容',{status:'read-text',text:'双方应当明确约定通知期限。'}),'明确约定通知期限');
  assert.equal(quote('请看“明确约定通知期限”的内容',{status:'search-summary',excerpt:'双方应当明确约定通知期限。'}),'');
  assert.equal(quote('第十二条明确规定',{text:'双方应当明确约定通知期限。'}),'');
  assert.equal(quote('“并未出现的原文”',{text:'双方应当明确约定通知期限。'}),'');
});
test('a clicked legal citation takes only its attached sentence and location, including a quotation after the link',async()=>{
  const window=await load();
  for(const file of ['citation-layout.cjs','evidence-model.js'])
    vm.runInNewContext(await readFile(new URL(file,import.meta.url),'utf8'),{window,URL});
  const {citationText:bind}=window.qxEvidenceModel;
  const first=bind('上一句涉及《其他办法》第九条。依《演示办法》第三条：“应当当场登记。”（','原文','）。');
  assert.equal(first.quote,'应当当场登记。');
  assert.match(first.context,/第三条/);
  assert.doesNotMatch(first.context,/第九条/);
  const second=bind('。','《演示办法》第四条','规定：“申请可以撤回。”下一句。');
  assert.equal(second.quote,'申请可以撤回。');
  assert.match(second.context,/第四条/);
  assert.equal(bind('','“申请可以撤回。”','').quote,'申请可以撤回。');
  assert.equal(bind('请核对来源。','原文','。另一处说“无关的话”。').quote,'');
  assert.equal(bind('“甲方应当签收。”（','条文','）规定：“乙方应当留存。”').quote,'');
  assert.equal(bind('“甲方应当签收。”','“乙方应当留存。”','').quote,'');
  assert.equal(bind('','前一来源','“下一来源的句子。”',false,true).quote,'');
  assert.equal(bind('规定：“前一来源的句子。”','另一来源','',true).quote,'');
  const plain=bind('见下一句。材料应当签章。','原文','。');
  assert.equal(plain.sentence,'材料应当签章。');
  assert.equal(bind('','法规原文','').sentence,'');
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

test('a saved reply remains visible exactly once throughout citation checking and focus rechecks',async()=>{
  const w=await load({Event,URLSearchParams,AbortController}),bus=new EventTarget(),pending=[];
  w.addEventListener=bus.addEventListener.bind(bus);w.removeEventListener=bus.removeEventListener.bind(bus);w.dispatchEvent=bus.dispatchEvent.bind(bus);
  w.fetch=()=>new Promise(resolve=>pending.push(resolve));
  const message={id:'answer',turn:1,seq:7,text:'合成原稿'};
  w.qxEvidenceModel={build:()=>({messages:[message],sources:[]}),explicitReferences:()=>[{reference:'local'}]};
  const ctx={sessions:{list:observable({}),binding:()=>null},sidebarRight:{mounted:observable('s')},
    sidebarRightTabs:{register:()=>()=>{}},slots:{inject:(_name,register)=>register(),register:()=>()=>{}}};
  let state=null,effect,cleanup;
  const React={createElement:(type,props,...children)=>typeof type==='function'?type({...props,children}):children,
    useMemo:fn=>fn(),useSyncExternalStore:(_subscribe,get)=>get(),useRef:()=>({}),useLayoutEffect(){},
    useEffect:fn=>{effect=fn},useState:()=>[state,next=>{state=next}]};
  const dispose=w.qxInstallEvidence(ctx,React);
  function read(){
    const parts=w.qxEvidenceReply({sessionId:'s',messageId:'answer',messageSeq:7,turn:1,children:()=>message.text}).flat(Infinity);
    assert.equal(parts.filter(value=>value===message.text).length,1,'the saved answer must remain readable');
    return parts.join('');
  }
  try{
    assert.match(read(),/正在核对/);cleanup=effect();
    pending.shift()({ok:false});await new Promise(setImmediate);
    assert.match(read(),/读取记录无法核对/);
    bus.dispatchEvent(new Event('focus'));assert.match(read(),/正在核对/);
    pending.shift()({ok:true,json:async()=>({messageSeq:7,missing:[{reason:'未找到引文'}],matched:[]})});
    await new Promise(setImmediate);assert.match(read(),/未找到引文/);
    bus.dispatchEvent(new Event('focus'));
    pending.shift()({ok:true,json:async()=>({messageSeq:7,missing:[],matched:[{}]})});
    await new Promise(setImmediate);assert.match(read(),/已核对固定版本原文/);
  }finally{cleanup?.();dispose()}
});

test('clicking a reused URL opens the answer-bound edition even when both cards contain the same quotation',async()=>{
  const w=await load({Event}),url='https://example.org/law',quote='收到后应当登记。',message={id:'m',turn:1,seq:9};
  const byEdition=['old','recent'].map(id=>({id,url,turn:1,citedQuotes:[quote]}));
  const data={messages:[message],sources:byEdition};
  let opened,edition='old';
  w.qxEvidenceModel={build:()=>data,citationsForMessage:()=>byEdition,safeUrl:value=>value,
    citationText:(_before,label)=>({quote,context:label}),citedWebVersion:(_data,ref,answer)=>{
      assert.equal(ref.context,'第六条');assert.equal(ref.url,url);assert.equal(answer,message);return {id:edition};
    }};
  w.location={origin:'https://test.local'};w.dispatchEvent=()=>{};
  const mounted=observable('s'),ctx={sidebarRight:{mounted,openTab:(_kind,{params})=>{opened=params},active:()=>null},
    sidebarRightTabs:{register:()=>()=>{}},sessions:{list:observable({}),binding:()=>null},
    slots:{inject:(_name,attach)=>attach(),register:()=>()=>{}}};
  const anchor={tagName:'A',textContent:'第六条',getAttribute:()=>url,closest:()=>null};
  const React={createElement:(_type,props)=>props,useMemo:fn=>fn(),useSyncExternalStore:(_subscribe,get)=>get(),
    useRef:()=>({current:{contains:el=>el===anchor}}),useLayoutEffect(){}};
  const dispose=w.qxInstallEvidence(ctx,React);
  const {onClickCapture}=w.qxEvidenceReply({sessionId:'s',messageId:'m',messageSeq:9,turn:1});
  const event={button:0,detail:1,target:{closest:()=>anchor},preventDefault(){},stopPropagation(){}};
  onClickCapture(event);assert.equal(opened.sourceId,'old');assert.equal(opened.asOfSeq,9);
  edition='unmatched';onClickCapture(event);assert.equal(opened.sourceId,undefined);assert.equal(opened.uncertainVersion,true);
  dispose();
});

test('checking a regulation in the library keeps the original answer’s summary and places the later text under its own label',async()=>{
  const w=await load({Event,AbortController}),slots=new Map(),states=[],effects=[];
  const summary={id:'law-kb',turn:1,latestSeq:4,recorded:true,type:'document',documentId:'doc',reference:'ref',
    title:'演示材料',status:'search-summary',excerpt:'搜索时取得的摘要',locators:[{label:'片段 2'}]};
  const message={id:'m',turn:1,seq:5};
  const law={title:'演示办法',article:'',paragraph:'',note:'仅有检索摘要。',quote:'',text:''};
  const original='本段前文。申请应当登记。';
  w.qxEvidenceModel={build:()=>({messages:[message],sources:[summary],latestTurn:1}),citationsForMessage:()=>[summary],
    safeUrl:()=>null,lawProvision:source=>source.status==='read-text'?{...law,article:'第二条',paragraph:'第一款',quote:'申请应当登记。',text:original,note:''}:law};
  w.qxReadEvidenceDocument=async()=>({text:original});w.dispatchEvent=()=>{};
  const mounted=observable('s'),eventSource=observable({entries:[]});
  const ctx={sidebarRight:{mounted},sidebarRightTabs:{register:()=>()=>{}},sessions:{list:observable({}),binding:()=>({eventSource})},
    slots:{inject:(_name,attach)=>attach(),register:({name},component)=>{slots.set(name,component);return()=>{}}}};
  let index,initial=true;
  const React={createElement:(type,props,...children)=>({type,props:props||{},children}),Fragment:Symbol('fragment'),
    useMemo:read=>read(),useSyncExternalStore:(_subscribe,get)=>get(),useRef:current=>({current}),
    useLayoutEffect:fn=>{if(initial)effects.push(fn)},useEffect:fn=>{if(initial)effects.push(fn)},useState:value=>{
      const slot=index++;if(initial)states[slot]=value;
      return [states[slot],next=>{states[slot]=typeof next==='function'?next(states[slot]):next}];
    }};
  const dispose=w.qxInstallEvidence(ctx,React);
  const info={tab:{id:'tab',visible:true,navigation:{params:{sourceId:summary.id,asOfSeq:5,turn:1,quote:'申请应当登记。'}}}};
  const panel=slots.get('sidebar.right.pane.tab')({useSession:select=>select({id:'s'}),useTabInfo:()=>info});
  function render(){index=0;return panel.type(panel.props)}
  function nodes(node){return node&&typeof node==='object'?[node,...node.children.flat(Infinity).flatMap(nodes)]:[]}
  render();initial=false;
  const cleanups=effects.map(run=>run()).filter(fn=>typeof fn==='function');
  const before=nodes(render());
  assert.ok(!before.some(e=>e.children.includes('搜索时取得的摘要')),'旧事件没有权限标记，显示摘要前必须重新核对当前授权');
  assert.ok(!before.some(e=>e.type==='mark'));
  await before.find(e=>e.type==='button'&&e.children.includes('核对资料原文')).props.onClick();
  await new Promise(setImmediate);
  const after=nodes(render());
  assert.ok(after.some(e=>e.props['data-status']==='search-summary'));
  assert.ok(after.some(e=>e.children.includes('搜索时取得的摘要')));
  assert.ok(after.some(e=>e.children.includes('片段 2')));
  assert.ok(after.some(e=>e.props.role==='status'&&e.children.some(value=>typeof value==='string'&&value.includes('本次打开后'))));
  assert.ok(after.some(e=>e.props['aria-label']==='本次核对的资料原文'));
  assert.deepEqual(after.filter(e=>e.type==='mark').map(e=>e.children[0]),['申请应当登记。']);
  for(const fn of cleanups)fn();dispose();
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

test('plain and inline LAW markers create a clickable saved-answer link outside code markup',async()=>{
  const w=await load({Event,AbortController}),reference='LAW:'+'a'.repeat(64),sentence='“合成条文。” '+reference;
  const message={id:'law-answer',seq:9,turn:1,text:sentence},source={turn:1,recorded:true,fixedReceipt:true,lawReceipt:true,reference};
  vm.runInNewContext(await readFile(new URL('./citation-layout.cjs',import.meta.url),'utf8'),{window:w,URL});
  w.qxEvidenceModel={build:({entries})=>({messages:[message],sources:entries.length?[source]:[]}),citationsForMessage:model=>model.sources,
    explicitReferences:w.qxCitationLayout.explicitReferences};
  w.location={origin:'https://example.invalid'};w.dispatchEvent=()=>{};
  const eventSource=observable({entries:[{type:'event'}]});
  w.fetch=async()=>({ok:true,json:async()=>({turn:1,allowed:true})});
  const ctx={sidebarRight:{mounted:observable('s')},sidebarRightTabs:{register:()=>()=>{}},sessions:{list:observable({}),binding:()=>({eventSource})},
    slots:{inject:(_name,attach)=>attach(),register:()=>()=>{}}};
  const dispose=w.qxInstallEvidence(ctx,{});
  assert.equal(w.qxEvidenceLinkedBlocks([{kind:'text',text:sentence}],'s','law-answer')[0].text,sentence);
  await new Promise(setImmediate);
  const [block]=w.qxEvidenceLinkedBlocks([{kind:'text',text:sentence}],'s','law-answer');
  assert.ok(block.text.includes('answer-evidence?sessionId=s&messageSeq=9&reference='+encodeURIComponent(reference)));
  const inline='合成条文。 `'+reference+'`';
  const [linked]=w.qxEvidenceLinkedBlocks([{kind:'text',text:inline}],'s','law-answer');
  assert.ok(linked.text.includes('['+reference+']('));
  assert.ok(!linked.text.includes('`'));
  const example='示例：`'+reference+'`';
  assert.equal(w.qxEvidenceLinkedBlocks([{kind:'text',text:example}],'s','law-answer')[0].text,example);
  dispose();
});
