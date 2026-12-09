const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {setImmediate: tick} = require('node:timers/promises');
const client = readFileSync(path.join(__dirname, 'client.js'), 'utf8');
const component = client.slice(client.indexOf('  function createKnowledgeView('), client.indexOf('  const LibraryPanel='));

function library(t, upload) {
  let cursor=0,tree,closed=0,scope='scope-a';
  const slots=[],effects=[],requests=[],window=new EventTarget();
  const slot=make=>{const index=cursor++;return slots[index]??=make();};
  const state=initial=>{const cell=slot(()=>({value:initial}));return [cell.value,value=>{cell.value=typeof value==='function'?value(cell.value):value;}];};
  const react={useState:state,useReducer(apply,initial){const [value,set]=state(initial);return [value,arg=>set(current=>apply(current,arg))];},
    useRef(value){return slot(()=>({current:value}));},useCallback:fn=>fn,
    useEffect(fn,deps){const cell=slot(()=>({}));if(!cell.deps||cell.deps.some((value,i)=>value!==deps[i])){cell.deps=deps;effects.push(()=>{cell.cleanup?.();cell.cleanup=fn();});}},
    createElement(type,props,...children){
      if(props?.ref&&!props.ref.current)props.ref.current={open:false,showModal(){this.open=true;},close(){this.open=false;},click(){}};
      return {type,props:props||{},children};
    }};
  const fetch=async(url,options)=>{
    if(url.includes('/documents?'))return Response.json({documents:[{id:'d',title:'资料 '+scope,bytes:17,state:'ready',created_at:0}],total:1,next_offset:null,uploadScope:scope});
    if(url.endsWith('/upload')){requests.push(options);return upload?upload(options,requests.length):Response.json(options.headers['x-qx-upload-scope']===scope?{}:{error:'工作归属已变化'},{status:options.headers['x-qx-upload-scope']===scope?201:409});}
    throw Error(url);
  };
  const panel=vm.runInNewContext(component+';createKnowledgeView(react)',{window,react,fetch,document:{documentElement:{dataset:{qxSessionId:'test'}},visibilityState:'visible'},DOMException,AbortController,setTimeout,clearTimeout});
  function render(){cursor=0;tree=panel({onClose:()=>closed++});for(const effect of effects.splice(0))effect();}
  const settle=async()=>{await tick();render();await tick();render();};
  function nodes(root){return !root||typeof root!=='object'?[]:[root,...(root.children||[]).flat(Infinity).flatMap(nodes)];}
  const find=predicate=>nodes(tree).find(predicate);
  const button=name=>find(n=>n.type==='button'&&n.children[0]===name);
  const field=()=>find(n=>Object.hasOwn(n.props,'data-qx-library-upload'));
  t.after(()=>{for(const cell of slots)cell.cleanup?.();});
  render();
  return {settle,window,requests,field,button,get tree(){return tree;},get closed(){return closed;},set scope(value){scope=value;},
    status:()=>find(n=>n.props.role==='status')?.children.join('')||'',
    dispatch(type,files,clipboard={}){let prevented=false;tree.props[type]({type:{onPaste:'paste',onDrop:'drop',onDragOver:'dragover'}[type],target:{closest:()=>null},
      ...(type==='onPaste'?{clipboardData:{files,types:files.length?['Files']:['text/plain'],...clipboard}}:{dataTransfer:{files,types:['Files']}}),
      preventDefault(){prevented=true;},stopPropagation(){}});return prevented;}};
}

test('picker blur clears document text, keeps the input, and pins the work through focus, completion or cancel',async t=>{
  const view=library(t);await view.settle();
  assert.ok(JSON.stringify(view.tree).includes('资料 scope-a'));
  const input=view.field().props.ref.current,dialog=view.tree.props.ref.current;
  view.button('上传资料').props.onClick();view.window.dispatchEvent(new Event('blur'));await view.settle();
  assert.ok(!JSON.stringify(view.tree).includes('资料 scope-a'));
  assert.equal(view.field().props.ref.current,input);
  view.field().props.onCancel();view.tree.props.onCancel({target:input,currentTarget:dialog});
  assert.equal(view.closed,0);assert.equal(view.requests.length,0);
  view.window.dispatchEvent(new Event('focus'));await view.settle();
  const file=new File(['abc'],'合成.txt');
  view.button('上传资料').props.onClick();view.window.dispatchEvent(new Event('blur'));view.window.dispatchEvent(new Event('focus'));await view.settle();
  view.field().props.onChange({target:{files:[file]}});await view.settle();
  assert.match(view.status(),/已上传 1 份，入库副本合计 3 字节/);
  view.button('上传资料').props.onClick();view.window.dispatchEvent(new Event('blur'));view.scope='scope-b';view.window.dispatchEvent(new Event('focus'));await view.settle();
  view.field().props.onChange({target:{files:[file]}});await view.settle();
  assert.equal(view.requests.at(-1).headers['x-qx-upload-scope'],'scope-a');
  assert.match(view.status(),/工作归属已变化/);
  view.tree.props.onCancel({target:dialog,currentTarget:dialog,preventDefault(){}});assert.equal(view.closed,1);
});

test('paste and drop use ordinary material upload, show copy bytes and cancel only the active batch',async t=>{
  let hold=true;
  const view=library(t,async options=>{
    if(!hold)return Response.json({});
    return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
  });
  await view.settle();assert.equal(view.dispatch('onPaste',[]),false);
  const one=new File(['123'],'甲.txt'),two=new File(['23456'],'乙.txt');
  assert.equal(view.dispatch('onDragOver',[]),true);
  assert.equal(view.dispatch('onDrop',[one,two]),true);await view.settle();
  assert.equal(view.requests.length,1);assert.equal(view.field().props.disabled,true);
  assert.match(view.status(),/1\/2：甲.txt（入库副本 3 字节）/);
  view.button('取消上传').props.onClick();await view.settle();
  assert.equal(view.requests.length,1);assert.match(view.status(),/本批上传已取消/);
  hold=false;assert.equal(view.dispatch('onPaste',[two]),true);await view.settle();
  assert.equal(view.requests.length,2);assert.equal(view.requests[1].body,two);
  assert.match(view.status(),/入库副本合计 5 字节/);
});

test('a saved file with a linking warning counts once and a reviewed drop retains its original scope',async t=>{
  let complete;
  const view=library(t,(_options,index)=>index===1?Response.json({linkWarning:'已保存，请核对关联'}):new Promise(resolve=>{complete=resolve;}));
  await view.settle();
  const files=[new File(['12'],'一.txt'),new File(['345'],'二.txt')];
  view.field().props.onChange({target:{files},nativeEvent:{qxLibraryUploadScope:'reviewed-work'}});
  await view.settle();assert.equal(view.requests.length,2);
  assert.ok(view.requests.every(row=>row.headers['x-qx-upload-scope']==='reviewed-work'));
  assert.match(view.status(),/2\/2：二.txt（入库副本 3 字节）/);
  complete(Response.json({}));await view.settle();
  assert.match(view.status(),/已上传 2 份，入库副本合计 5 字节。\n一.txt：已保存，请核对关联/);
  assert.ok(JSON.stringify(view.tree).includes('入库副本 17 字节'));
});

test('clipboard file items upload once with or without a Files type or FileList, while text paste stays native',async t=>{
  const view=library(t);await view.settle();
  const image=new File(['pix'],'截图.png'),item={kind:'file',getAsFile:()=>image};
  const text={kind:'string'},unreadable={kind:'file',getAsFile:()=>null};
  for(const clipboard of [{files:[],types:['Files']},{files:[],types:['image/png']},{files:[image],types:['Files']}]){
    const before=view.requests.length;
    assert.equal(view.dispatch('onPaste',clipboard.files,{items:[text,item],types:clipboard.types}),true);
    await view.settle();
    assert.equal(view.requests.length,before+1);
  }
  assert.equal(view.dispatch('onPaste',[],{items:[text,unreadable],types:['text/plain','Files']}),false);
  assert.deepEqual(view.requests.map(row=>row.body),[image,image,image]);
});
