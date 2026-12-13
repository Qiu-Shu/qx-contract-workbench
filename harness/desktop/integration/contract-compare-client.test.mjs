import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';
async function loadPositions(window){
  window.__ModuleLoader__={load(){}};
  vm.runInNewContext(await readFile(new URL('./client.js',import.meta.url),'utf8'),{window});
  return window.qxSourcePosition;
}
test('material locations show the page, row or saved fragment and keep unknown coordinates out of the label',async()=>{
  const position=await loadPositions({});
  for(const [ref,label] of [
    [{location:'page:2:ocr-row:7:layout:{"boxes":[]}:chars:0-9'},'第 2 页 · 识别行 7'],
    [{location:'word/document.xml:/w:document/w:body/w:tbl[2]/w:tr[3]/w:tc[1]/w:p[1]:chars:0-2'},'第 2 个表格 · 第 3 行 · 第 1 列 · 第 1 段'],
    [{location:'word/document.xml:/w:document/w:body/w:tbl/w:tr/w:tc/w:p:chars:0-2'},'第 1 个表格 · 第 1 行 · 第 1 列 · 第 1 段'],
    [{location:'xlsx:sheet:2:row:5:layout:{"sheet_name":"付款"}:chars:0-3'},'工作表“付款” · 第 5 行'],
    [{location:'第1页第4段'},'第1页第4段'],
    [{location:'unsupported:id',ordinal:0},'片段 1'],
    [{location:'unsupported:id'},''],
    [{location:'text:100:chars:2-8'},'第 103–108 个字符']
  ])assert.equal(position(ref),label);
});
test('only same-named contract options show a directory or a distinguishable short content hash',async()=>{
  const code=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const ctx={window:{}};
  vm.runInNewContext(code,ctx);
  const first='a'.repeat(64),second='b'.repeat(64);
  const entries=[
    {name:'合同.docx',path:'C:\\inbox\\'+first+'\\合同.docx',indexed:true},
    {name:'合同.docx',path:'inbox/'+second+'/合同.docx'},
    {name:'附件.txt',path:'附件.txt'}, {name:'附件.txt',path:'补充/附件.txt'},
    {name:'清单.docx',path:'inbox/'+first+'/清单.docx',indexed:true}, {name:'材料',type:'directory'}
  ];
  assert.deepEqual(Array.from(ctx.qxContractFileLabels(entries)),['已解析：合同.docx · aaaaaaaa','合同.docx · bbbbbbbb',
    '附件.txt · 当前目录','附件.txt · 补充','已解析：清单.docx','文件夹：材料']);
  entries[1].path='inbox/'+first.slice(0,8)+second.slice(8)+'/合同.docx';
  const labels=ctx.qxContractFileLabels(entries);
  assert.notEqual(labels[0].split(' · ')[1],labels[1].split(' · ')[1],'retain a distinction when hash prefixes coincide');
});
test('a denied preview comparison accessory hides without suppressing manual or server errors',async()=>{
  const code=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  for(const [preview,status] of [[true,403],[false,403],[true,500]]){
    const window={dispatchEvent(){},addEventListener(){}},document={createElement:()=>({}),head:{append(){}}};
    const slots={inject:(_slot,fn)=>fn(),register:()=>()=>{}};
    const state=[];let index=0,effect;
    const React={createElement:(type,props,text)=>({type,props,text}),
      useState(initial){const i=index++;if(!(i in state))state[i]=initial;return [state[i],v=>{state[i]=v;}];},
      useEffect(fn){effect=fn;}};
    vm.runInNewContext(code,{window,document,AbortController,AbortSignal,Event,fetch:async()=>({
      ok:false,status,json:async()=>({error:'材料归属响应 '+status})})});
    window.qxInstallContractComparison({slots},React);
    const props={session:{id:'s'},initialPath:preview?'意见.docx':undefined,preview};
    window.qxComparisonPanel(props);effect();
    await new Promise(setImmediate);
    index=0;const panel=window.qxComparisonPanel(props);
    if(preview&&status===403)assert.equal(panel,null);
    else {assert.equal(panel.props.role,'alert');assert.equal(panel.text,'材料归属响应 '+status);}
  }
});
test('completed dossier result lists each judgment and only material rows can request their saved original', async()=>{
  const code=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const window={dispatchEvent(){}},document={createElement:()=>({remove(){}}),head:{append(){}},documentElement:{dataset:{qxSessionId:'here'}}};
  const React={createElement:(type,props,...children)=>({type,props:props||{},children}),
    useState:initial=>[initial,()=>{}],useRef:()=>({current:null}),useEffect(){},useLayoutEffect(){}};
  let Card,opened,request;
  const ctx={slots:{inject:(_slot,fn)=>fn(),register:(spec,View)=>{
    if(spec.key==='mcp__qx_legal__generate_judge_dossier')Card=View;
    return ()=>{};
  }}};
  vm.runInNewContext(code,{window,document,AbortController,AbortSignal,Event,fetch:async(url,options)=>{
    request={url,body:JSON.parse(options.body)};
    return {ok:true,json:async()=>({absolutePath:'real-file',quote:'原文',reference:{paragraph:1}})};
  }});
  const dispose=window.qxInstallContractComparison(ctx,React);
  window.qxContractPreview=(_ctx,session,source)=>{opened=[session,source.absolutePath];};
  const source_ledger=[{status:'material',judgment:'核对签收',path:'docs/synthetic.pdf',quote:'原文',version:2},
    {status:'oral',judgment:'口述到场',reason:'仅有陈述'},{status:'pending',judgment:'确认日期',reason:'缺少日期材料'}];
  const block={content:[{type:'text',text:JSON.stringify({status:'draft',source_ledger})}]};
  const card=Card({sessionId:'here',callId:'dossier-call',phase:'result',block});
  const nodes=[];
  function walk(tree){if(Array.isArray(tree)){tree.forEach(walk);return;}if(!tree||typeof tree!=='object')return;nodes.push(tree);walk(tree.children);}
  walk(card);
  assert.deepEqual(nodes.filter(n=>n.type==='strong').map(n=>n.children[0]),['已读材料','当事人口述','待核']);
  const buttons=nodes.filter(n=>n.type==='button');
  assert.equal(buttons.length,1);
  await buttons[0].props.onClick({currentTarget:{}});
  assert.deepEqual(request,{url:'/api/qx-compare/dossier-source',body:{sessionId:'here',callId:'dossier-call',row:0}});
  assert.deepEqual(opened,['here','real-file']);
  assert.equal(Card({sessionId:'here',callId:'failed',phase:'result',block:{...block,isError:true}}).type,'span');
  dispose();
});
test('saved citations offer the archive by identity and reserve revision views for Word files',async()=>{
  const code=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const window={dispatchEvent(){}},document={createElement:()=>({}),head:{append(){}},documentElement:{dataset:{qxSessionId:'s'}}};
  await loadPositions(window);
  const state=[];let index=0,request;
  const React={createElement:(type,props,...children)=>({type,props:props||{},children}),
    useState(initial){const i=index++;if(!(i in state))state[i]=initial;return [state[i],v=>{state[i]=v;}];},
    useRef:()=>({current:0}),useEffect(){},useLayoutEffect(){}};
  const slots={inject:(_slot,fn)=>fn(),register:()=>()=>{}};
  const base={status:'matched',path:'条款.pdf',link_id:'archive',version:2,sha256:'a'.repeat(64),chunk:1,quote:'验收款'};
  const citations=[{...base,page:3,chunk:3000000,location:'page:3:native:chars:0-11',
      claim:'签单后30日付清验收款。',claim_check:{status:'needs_review',missing_literals:['30日']}},
    {...base,path:'补充.txt',quote:undefined,exact_quote:'原件',location:'text:100:chars:0-8'},
    ...['original','accepted_view',undefined].map(revision_mode=>({...base,path:'归档.DOCX',revision_mode,
      ...(revision_mode==='original'&&{start:5,end:8})})),
    {...base,revision_mode:'original'},{...base,path:'归档.docx',revision_mode:'final'},
    {...base,version:0},{...base,sha256:'abc'},{...base,chunk:-1},{...base,quote:' '},
    {...base,path:''},{...base,link_id:''},{...base,status:'unverified',
      claim:'售后服务须按约提供。',claim_check:{status:'source_unlocated',missing_literals:[]}}];
  vm.runInNewContext(code,{window,document,AbortController,AbortSignal,Event,fetch:async(url,options)=>{
    request={url,body:JSON.parse(options.body)};const ref=citations[request.body.row];
    const quote=ref.quote||ref.exact_quote,text=request.body.row===1?quote+'和'+quote:
      ref.revision_mode==='original'?'😀验收款后验收款':'记载：'+quote+'。';
    return {ok:true,json:async()=>({archived:true,reference:{...ref,paragraph:ref.chunk+1},quote,context:[{selected:true,text,paragraph:ref.chunk+1}]})};
  }});
  window.qxInstallContractComparison({slots},React);
  function render(extra={}){index=0;return window.qxDossierCard({sessionId:'s',callId:'call',note:true,
    stored:{id:'note',case_id:'case',kind:'contract_review',citations,...extra}});}
  function nodes(tree){return [tree,...(tree?.children||[]).flat(Infinity).filter(n=>n&&typeof n==='object').flatMap(nodes)];}
  const actions=()=>nodes(render()).filter(n=>n.type==='button'&&n.props['aria-label']);
  const items=nodes(render()).filter(n=>n.type==='li');
  const words=item=>nodes(item).flatMap(n=>n.children.filter(x=>typeof x==='string')).join('');
  assert.match(words(render({warnings:['预付款分别为60%和50%，适用比例待核。']})),/60%和50%，适用比例待核/);
  assert.match(words(items[0]),/结论待核.*签单后30日付清验收款。/);
  assert.match(words(items[0]),/引文未包含.*30日/);
  assert.match(words(items.at(-1)),/售后服务须按约提供。/);
  assert.doesNotMatch(words(items[1]),/结论待核|引文未包含/,'historical quote-only notes still show their original evidence');
  assert.deepEqual(actions().map(n=>n.props['aria-label']),['查看历史归档原文','查看历史归档原文','查看原始稿原文','查看接受修订稿原文','查看历史归档原文']);
  for(const [row,title] of ['归档原文','归档原文','原始稿归档原文','接受修订稿归档原文','历史归档（未记录修订视图）'].entries()){
    await actions()[row].props.onClick({currentTarget:{}});
    assert.deepEqual(request,{url:'/api/qx-compare/note-source',body:{sessionId:'s',callId:'call',row,noteId:'note'}});
    const excerpt=nodes(render()).find(n=>typeof n.type==='function'&&n.props.source);
    const position=['第 3 页','第 101–108 个字符','提取段2','提取段2','提取段2'][row];
    const view=nodes(excerpt.type(excerpt.props));
    assert.equal(view.find(n=>n.type==='h3').children[0],title+' · '+position);
    assert.ok(!view.some(n=>n.type==='dd'&&n.children.some(c=>typeof c==='string'&&c.includes(':chars:'))));
    const context=view.find(n=>n.props.className==='qx-source-context');
    assert.deepEqual(nodes(context).filter(n=>n.type==='mark').map(n=>n.children[0]),row===1?[]:['验收款']);
    if(row===1)assert.ok(nodes(context).some(n=>n.children.includes('无法在此片段中唯一定位引文。')));
    if(row===2)assert.equal(nodes(context).find(n=>n.type==='p').children[0],'😀验收款后');
  }
  const clause={id:'recheck',claim:'乙方须在交付前安排验收。',group:'delivery'};
  const start=citations.length;
  citations.push({...base,verified_clause:clause},{...base,quote:'交付前',verified_clause:clause});
  assert.ok(!nodes(render()).some(n=>n.type==='details'&&n.props.className==='qx-verified-more'),
    'a historical tool result cannot certify arbitrary citation metadata');
  citations[0].summary_row=2;
  citations[1].summary_row=17;
  const card=render({verified_clauses:[{...clause,citation_indices:[start,start+1]}],
    contract_summary:['第一项','第二项','第三项'].map((value,i)=>({key:'delivery',value,paragraph_id:'A-'+i,quote:value}))});
  const more=nodes(card).find(n=>n.props.className==='qx-verified-more');
  assert.equal(more.type,'details');assert.ok(!more.props.open);
  assert.equal(more.children[0].children[0],'更多已核实条款（1）');
  assert.equal(nodes(card).filter(n=>n.props.className==='qx-clause-summary').length,3);
  const third=nodes(card).filter(n=>n.props.className==='qx-clause-summary')[2];
  const primary=nodes(third).find(n=>n.props['data-citation-row']===0);
  assert.ok(primary,'the original-file citation belongs to the corresponding default summary');
  assert.match(words(primary),/本段引文未包含 30日/);
  assert.doesNotMatch(words(primary),/结论待核　签单后30日付清验收款/);
  assert.equal(nodes(card).filter(n=>n.props['data-citation-row']===0).length,1);
  assert.ok(nodes(card).some(n=>n.props['data-citation-row']===1),'unbound historical citations remain readable');
  await nodes(primary).find(n=>n.type==='button').props.onClick({currentTarget:{}});
  assert.equal(request.body.row,0);
  const refs=nodes(more).filter(n=>n.type==='li');
  assert.deepEqual(refs.map(n=>n.props['data-citation-row']),[start,start+1]);
  assert.equal(nodes(card).filter(n=>n.props['data-citation-row']===start).length,1);
  await nodes(refs[1]).find(n=>n.type==='button').props.onClick({currentTarget:{}});
  assert.equal(request.body.row,start+1);
});
test('source navigation keeps the full original path and text line and never opens another session',async()=>{
  let source;try{source=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');}catch{}
  assert.ok(source,'comparison client is missing');
  const calls=[],window={},document={documentElement:{dataset:{qxSessionId:'s'}},querySelectorAll:()=>[]};
  vm.runInNewContext(source,{window,document,setTimeout,clearTimeout,AbortController,URLSearchParams});
  const ctx={sidebarRight:{openResource:(...args)=>calls.push(args)}};
  const original={absolutePath:'C:/项目/原合同.txt',reference:{line:12,page:null}};
  window.qxContractPreview(ctx,'s',original);assert.equal(calls.length,1);assert.match(calls[0][0],/%E5%8E%9F%E5%90%88%E5%90%8C.txt$/);assert.equal(calls[0][1].params.line,12);
  assert.throws(()=>window.qxContractPreview(ctx,'different',original),/对话已切换/);assert.equal(calls.length,1);
});
test('view-specific evidence stays in its labeled excerpt and never opens the physical Word renderer',async()=>{
  const code=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const window={},document={documentElement:{dataset:{qxSessionId:'s'}}};
  vm.runInNewContext(code,{window,document});
  for(const revision_mode of ['original','accepted_view']){
    window.qxContractPreview({sidebarRight:{openResource:()=>assert.fail('wrong Word rendering')}},'s',
      {reference:{revision_mode},context:[],text:'50%'});
  }
});
test('PDF navigation waits for the exact resource and never scrolls a different original',async()=>{
  const source=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');let scrolled=0,disconnected=0,callback;
  const window={},path='C:/合同/原件.pdf',address='dsh-resource://file/session/s/'+path.split('/').map(encodeURIComponent).join('/');
  const wrong={dataset:{textpreviewUrl:address.replace('s/','other/')},querySelector:selector=>selector==='[data-pdf-page="2"]'?{scrollIntoView:()=>assert.fail('wrong original scrolled')}:null};
  const right={dataset:{textpreviewUrl:address},querySelector:selector=>selector==='[data-pdf-page="2"]'?{scrollIntoView:()=>scrolled++}:null};
  const document={documentElement:{dataset:{qxSessionId:'s'}},body:{},querySelectorAll:()=>[wrong,right]};
  vm.runInNewContext(source,{window,document,MutationObserver:class{constructor(f){callback=f}observe(){}disconnect(){disconnected++}},setTimeout:()=>1,clearTimeout(){}});
  window.qxContractPreview({sidebarRight:{openResource(){}}},'s',{absolutePath:path,reference:{page:2,line:null}});
  assert.equal(scrolled,1);assert.equal(disconnected,1);
});

test('OCR region belongs to the actual PDF page and carries bounded coordinates from the saved line',async()=>{
  const source=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const ctx={window:{}};
  vm.runInNewContext(source,ctx);
  const layout={boxes:[[[20,5000],[180,5000],[180,5040],[20,5040]]],image_size:[600,6400],flags:[]};
  const reference=(page=1)=>({page,location:'page:1:ocr-row:9:layout:'+JSON.stringify(layout)+':chars:0-12'});
  const region=ctx.qxOcrRowRegion(reference());
  assert.equal(region.top,5000/6400);
  assert.equal(region.bottom,5040/6400);
  assert.equal(region.row,9);
  assert.equal(ctx.qxOcrRowRegion(reference(2)),null);
  layout.boxes[0][0][1]=6401;
  assert.equal(ctx.qxOcrRowRegion(reference()),null);
  layout.boxes[0][0][1]=5000;
  layout.rotation_degrees=90;
  assert.equal(ctx.qxOcrRowRegion(reference()),null);
});

test('Word preview highlights the exact source across text runs only when all pages are ready and the match is unique',async()=>{
  const source=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const address='dsh-resource://file/session/s/C%3A/order.docx', highlights=new Map(), scrolled=[];
  function page(words){
    const layer={nodes:words.map(data=>({nodeType:3,data,parentElement:{scrollIntoView:()=>scrolled.push(data)}}))};
    return {querySelector:()=>layer};
  }
  let pages=[page(['付款比例：','60%','。','付款比例：','50%','。'])];
  const resource={dataset:{textpreviewUrl:address},querySelectorAll:()=>pages};
  const document={documentElement:{dataset:{qxSessionId:'s'}},body:{},querySelectorAll:()=>[resource],
    createTreeWalker(layer){let i=0;return {nextNode:()=>layer.nodes[i++]||null};},
    createRange(){return {setStart(node,n){this.startContainer=node;this.from=n;},setEnd(node,n){this.endContainer=node;this.to=n;}};}};
  const window={CSS:{highlights},Highlight:class{constructor(range){this.range=range;}}};
  vm.runInNewContext(source,{window,document,NodeFilter:{SHOW_TEXT:4},MutationObserver:class{observe(){}disconnect(){}},setTimeout:()=>1,clearTimeout(){}});
  const ctx={sidebarRight:{openResource(){}}};
  const original={absolutePath:'C:/order.docx',text:'付款比例：60%。',reference:{location:'word/document.xml:body/p[7]:chars:0-9'}};
  window.qxContractPreview(ctx,'s',original);
  const match=highlights.get('qx-contract-quote')?.range;
  assert.ok(match,'the verified Word text was not highlighted in the original');
  assert.equal(match.startContainer.data,'付款比例：');assert.equal(match.endContainer.data,'。');assert.deepEqual(scrolled,['付款比例：']);
  pages=[page(['买方条款：付款比例：','60%。另有交货约定。'])];
  window.qxContractPreview(ctx,'s',original);
  const inside=highlights.get('qx-contract-quote')?.range;
  assert.ok(inside,'a unique quote can start and end inside rendered text nodes');
  assert.equal(inside.startContainer.data.slice(inside.from)+inside.endContainer.data.slice(0,inside.to),original.text);
  const mixed={...original,text:'约定支付总价的60%。'};
  pages=[page(['第七段：约定支付总价的',' ','60%','。后续'])];
  window.qxContractPreview(ctx,'s',mixed);
  const mixedRange=highlights.get('qx-contract-quote')?.range;
  assert.ok(mixedRange,'PDF.js inserts a standalone layout space before a percentage');
  assert.equal(mixedRange.startContainer.data.slice(mixedRange.from),'约定支付总价的');
  assert.equal(mixedRange.endContainer.data.slice(0,mixedRange.to),'。');
  pages.push(page(['约定支付总价的60%。']));
  window.qxContractPreview(ctx,'s',mixed);
  assert.equal(highlights.size,0,'an exact occurrence and a visually spaced occurrence are ambiguous');
  pages=[page(['约定支付总价的 ','60%。'])];
  window.qxContractPreview(ctx,'s',mixed);
  assert.equal(highlights.size,0,'a literal space within a text run must be retained');
  window.qxContractPreview(ctx,'s',{...mixed,text:'约定支付总价的 60%。'});
  assert.equal(highlights.size,1,'a verified quotation with an intentional space still matches');
  pages=[page(['约定支付总价的',' ','60%。'])];
  const runs=pages[0].querySelector().nodes;
  runs[1].parentElement.previousElementSibling={tagName:'BR'};
  window.qxContractPreview(ctx,'s',mixed);
  assert.equal(highlights.size,0,'a separator starting a new line must not silently join paragraphs');
  pages=[page(['买方条款：付款比例：','60%。另有交货约定。'])];
  pages.push(page(['付款比例：60%。']));
  window.qxContractPreview(ctx,'s',original);
  assert.equal(highlights.size,0,'matching multiple pages must not jump to the first match');
  pages=[page(['付款比例：60%。']),{querySelector:()=>null}];
  window.qxContractPreview(ctx,'s',original);
  assert.equal(highlights.size,0,'an unread page could contain a second match');
});

test('a second PDF navigation cancels the pending observer from the previous reference',async()=>{
  const source=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');let stopped=0;
  const window={},document={documentElement:{dataset:{qxSessionId:'s'}},body:{},querySelectorAll:()=>[]};
  vm.runInNewContext(source,{window,document,MutationObserver:class{observe(){}disconnect(){stopped++}},setTimeout:()=>1,clearTimeout(){}});
  const ctx={sidebarRight:{openResource(){}}},original={absolutePath:'C:/合同/a.pdf',reference:{page:2}};
  window.qxContractPreview(ctx,'s',original);window.qxContractPreview(ctx,'s',{...original,absolutePath:'C:/合同/b.pdf'});assert.equal(stopped,1);
});

test('reply source labels use rendered inline locators and exclude fenced samples and links', async()=>{
  const code=await readFile(new URL('./contract-compare-client.js',import.meta.url),'utf8');
  const ctx={window:{}};
  vm.runInNewContext(code,ctx);
  const paragraph='word/document.xml:body/p[7]:chars:0-9',page='page:2:chars:0-5';
  await loadPositions(ctx.window);
  const span=(textContent,ancestor=null)=>({textContent,parentElement:{closest:()=>ancestor}});
  const nodes=[span(paragraph),span(page),span(paragraph,'pre'),span(page,'a'),span('其它代码')];
  const result=ctx.qxReplyCitations({querySelectorAll:()=>nodes});
  assert.deepEqual(Array.from(result,item=>[item.location,item.label]),[[paragraph,'核对第 7 段原文'],[page,'核对第 2 页原文']]);
  assert.equal(result[0].el,nodes[0]);
  const sample={...span(page),closest:selector=>selector==='p,li,blockquote'?{textContent:'代码示例：'+page}:null};
  assert.equal(ctx.qxReplyCitations({querySelectorAll:()=>[sample]}).length,0);
  const contexts=['副本补充协议.docx：签署后支付60%。','补充协议.docx：签署后支付50%。'];
  const repeated=contexts.map(line=>({...span(paragraph),closest:tag=>tag==='tr'?{textContent:line+paragraph}:null}));
  const selected=ctx.qxReplyCitations({querySelectorAll:()=>repeated});
  assert.deepEqual(Array.from(selected,c=>c.citationContext),contexts.map(line=>line+paragraph));
  const bound=ctx.qxReplyCitations({querySelectorAll:()=>repeated},[{label:'补充协议.docx',location:paragraph,quote:'签署后支付50%。'}]);
  assert.equal(bound.length,1);assert.equal(bound[0].el,repeated[1]);
  assert.equal(ctx.qxReplyCitations({querySelectorAll:()=>repeated},[{label:'补充协议.docx',location:paragraph,quote:'签署后支付60%。'}]).length,0);
  const row={textContent:contexts.join(paragraph)+paragraph};
  const cells=contexts.map(text=>({textContent:text+paragraph}));
  const table=cells.map(cell=>({...span(paragraph),closest:tag=>tag==='td,th'?cell:row}));
  assert.deepEqual(Array.from(ctx.qxReplyCitations({querySelectorAll:()=>table}),c=>c.citationContext),
    cells.map(cell=>cell.textContent),'side-by-side quotes retain separate sources');
  const lines=[contexts[0]+paragraph,contexts[1]+page];
  const block={textContent:lines.join('\n')};
  const inline=[paragraph,page].map((locator,i)=>({...span(locator),index:i,closest:tag=>tag==='p,li,blockquote'?block:null,
    ownerDocument:{createRange:()=>({start:0,end:1,selectNodeContents(){},
      setStartAfter(el){this.start=el.index+1;},setEndAfter(el){this.end=el.index;},
      toString(){return lines.slice(this.start,this.end+1).join('\n');}})}}));
  assert.deepEqual(Array.from(ctx.qxReplyCitations({querySelectorAll:()=>inline}),c=>c.citationContext),lines,
    'separate files with distinct anchors retain their own contexts across a Markdown soft break');
});
