// Transient view state only; keys are host-verified session/workspace/case revisions.
window.qxCreateComparisonState=function(request){
  const rows=new Map(),listeners=new Set();let disposed=false;
  const get=key=>{if(!rows.has(key))rows.set(key,{open:false,before:'',after:'',result:null,busy:false,error:'',generation:0,filter:'all',active:0});return rows.get(key);};
  const set=(key,patch)=>{if(disposed)return;rows.set(key,{...get(key),...patch});listeners.forEach(fn=>fn());};
  return {get,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    open(key,open,surface='business'){set(key,{open,surface});},
    display(key,patch){set(key,patch);},
    choose(key,side,value){if(!['before','after'].includes(side))throw Error('无效版本');
      const old=get(key);if(old[side]===value)return;
      set(key,{[side]:value,result:null,busy:false,error:'',filter:'all',active:0,generation:old.generation+1});},
    async run(key,args){
      const old=get(key);if(old.busy||!old.before||!old.after)return;
      const generation=old.generation+1;set(key,{busy:true,error:'',result:null,generation});
      try{const result=await request('compare',{...args,before:old.before,after:old.after});
        if(!disposed&&get(key).generation===generation)set(key,{result,completedAt:Date.now()});
      }catch(error){if(!disposed&&get(key).generation===generation)set(key,{error:error.message});}
      finally{if(!disposed&&get(key).generation===generation)set(key,{busy:false});}
    },
    dispose(){disposed=true;rows.clear();listeners.clear();}
  };
};
// The resident PDF.js viewer creates a page container for every page, including unrendered ones.
// undefined waits for rendering; null leaves the verified structural excerpt as the only location.
function qxWordQuoteRange(pane, quote) {
  const layers=Array.from(pane.querySelectorAll('[data-pdf-page]'), page=>
    page.querySelector('[data-document-zoom-surface]:not([hidden]) [data-pdf-text] .textLayer'));
  if(!layers.length || layers.some(layer=>!layer))return undefined;
  const [prefix,...numericRuns]=quote.split(/(?<=\p{Script=Han})(?=[0-9])/u);
  let match=null;
  for(const layer of layers){
    const walker=document.createTreeWalker(layer,NodeFilter.SHOW_TEXT), runs=[], layoutSpaces=new Set();
    let node, length=0;
    while((node=walker.nextNode())){
      if(!node.data)continue;
      runs.push({node,start:length});
      // PDF.js emits a separate space span between Han and numeric font runs on the same line.
      if(node.data===' '&&node.parentElement.previousElementSibling?.tagName!=='BR'&&
          node.parentElement.nextElementSibling?.tagName!=='BR')layoutSpaces.add(length);
      length+=node.data.length;
    }
    const text=runs.map(run=>run.node.data).join('');
    for(let start=text.indexOf(prefix);start>=0;start=text.indexOf(prefix,start+1)){
      let end=start+prefix.length;
      const complete=numericRuns.every(part=>{
        if(layoutSpaces.has(end))end++;
        if(!text.startsWith(part,end))return false;
        end+=part.length;
        return true;
      });
      if(!complete)continue;
      if(match)return null;
      const first=runs.find(run=>start < run.start+run.node.data.length);
      const last=runs.find(run=>end <= run.start+run.node.data.length);
      match=document.createRange();
      match.setStart(first.node,start-first.start);
      match.setEnd(last.node,end-last.start);
    }
  }
  return match;
}
// Called only after the host has revalidated the source hash and exact anchor.
window.qxContractPreview=function(ctx,sessionId,source){
  window.qxContractPreview.cancel?.();
  if(document.documentElement.dataset.qxSessionId!==sessionId)throw Error('对话已切换，请回原对话重新定位。');
  if(source.archived||source.reference.revision_mode)return;
  const path=source.absolutePath.replace(/\\/g,'/'),address='dsh-resource://file/session/'+encodeURIComponent(sessionId)+'/'+path.split('/').map(encodeURIComponent).join('/');
  ctx.sidebarRight.openResource(address,{params:source.reference.line?{line:source.reference.line}:{}});
  const wordQuote=source.reference.location?.startsWith('word/document.xml:')&&source.text&&window.CSS?.highlights&&window.Highlight;
  if(!source.reference.page&&!wordQuote)return;
  // The resident PDF renderer exposes page DOM, but no public page navigation method.
  let timer,observer;
  const stop=()=>{observer?.disconnect();clearTimeout(timer);};
  window.qxContractPreview.cancel=()=>{stop();window.CSS?.highlights?.delete('qx-contract-quote');};
  const locate=()=>{
    if(document.documentElement.dataset.qxSessionId!==sessionId){stop();return;}
    for(const pane of document.querySelectorAll('[data-document-preview]')){
      if(pane.dataset.textpreviewUrl!==address)continue;
      if(wordQuote&&!source.reference.page){
        const range=qxWordQuoteRange(pane,source.text);
        if(range===undefined)continue;
        stop();
        if(range){
          window.CSS.highlights.set('qx-contract-quote',new window.Highlight(range));
          range.startContainer.parentElement.scrollIntoView({block:'center',inline:'nearest'});
        }
        return;
      }
      const page=pane.querySelector('[data-pdf-page="'+source.reference.page+'"]');
      if(page){page.scrollIntoView({block:'start',behavior:'instant'});stop();return;}
    }
  };
  observer=new MutationObserver(locate);observer.observe(document.body,{childList:true,subtree:true});timer=setTimeout(stop,15000);locate();
};
// Use only inline citations actually rendered in this reply. A code example or external link is not a source control.
function qxReplyCitations(root) {
  const citations=[], counts=new Map();
  for(const el of root.querySelectorAll('code')){
    if(el.parentElement.closest('pre,a,button,[role="button"],[role="link"]'))continue;
    const location=el.textContent;
    if(!/^(?:word\/document\.xml:.+|page:\d+(?::.+)?):chars:\d+-\d+$/.test(location))continue;
    const paragraph=/^word\/document\.xml:(?:\/(?:w:)?document\/)?(?:w:)?body\/(?:w:)?p\[(\d+)\]:chars:/.exec(location);
    const page=/^page:(\d+):/.exec(location);
    const label=paragraph?'核对第 '+paragraph[1]+' 段原文':page?'核对第 '+page[1]+' 页原文':'核对原文片段';
    const cell=el.closest?.('td,th'), row=el.closest?.('tr');
    // A locator-only table cell often points to the quote in its neighbour.
    const block=cell && cell.textContent.trim()!==location ? cell : row || el.closest?.('p,li,blockquote');
    citations.push({el,location,label,block});
    if(block)counts.set(block,(counts.get(block)||0)+1);
  }
  const previous=new Map();
  for(const item of citations){
    const {block,el,location}=item;
    let context=block?.textContent || location;
    if(block && (counts.get(block)>1 || context.indexOf(location)!==context.lastIndexOf(location))){
      // Markdown soft line breaks can put two quoted clauses in a single paragraph.
      const range=el.ownerDocument.createRange();
      range.selectNodeContents(block);
      if(previous.has(block))range.setStartAfter(previous.get(block));
      range.setEndAfter(el);
      context=range.toString();
    }
    if(block)previous.set(block,el);
    item.citationContext=context.length<=4096?context:location;
  }
  return citations;
}
function qxContractFileLabels(entries) {
  const names=new Map(),suffixes=new Map();
  const paths=entries.map(entry=>{
    const folders=(entry.path||entry.name).split(/[\\/]/).slice(0,-1);
    const parent=folders.at(-1)||'当前目录';
    const suffix=/^[0-9a-f]{64}$/i.test(parent)?parent.slice(0,8):parent;
    const key=entry.name+'\0'+suffix;
    names.set(entry.name,(names.get(entry.name)||0)+1);
    suffixes.set(key,(suffixes.get(key)||0)+1);
    return {suffix,key,directory:folders.join('/')||'当前目录'};
  });
  return entries.map((entry,index)=>{
    if(entry.type==='directory')return '文件夹：'+entry.name;
    let label=(entry.indexed?'已解析：':'')+entry.name;
    if(names.get(entry.name)>1){
      const {suffix,key,directory}=paths[index];
      label+=' · '+(suffixes.get(key)===1?suffix:directory);
    }
    return label;
  });
}
window.qxInstallContractComparison=function(ctx,React){
  const h=React.createElement,controller=new AbortController();
  async function api(action,data){const response=await fetch('/api/qx-compare/'+action,{method:'POST',credentials:'same-origin',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]),headers:{'content-type':'application/json','x-qx-compare':'1'},body:JSON.stringify(data)});const value=await response.json();if(!response.ok){if(value.code==='SCOPE_CHANGED')window.dispatchEvent(new CustomEvent('qx-comparison-scope-changed',{detail:{sessionId:data.sessionId}}));throw Object.assign(Error(value.error||'对比未完成，请重试。'),{status:response.status});}return value;}
  const state=window.qxCreateComparisonState(api);
  function Picker({label,sessionId,scopeKey,value,onChange,disabled}){
    const [folder,setFolder]=React.useState(''),[files,setFiles]=React.useState(null),[error,setError]=React.useState('');
    React.useEffect(()=>{let live=true;setFiles(null);setError('');api('list',{sessionId,path:folder,expectedScope:scopeKey}).then(data=>{if(live)setFiles(data)}).catch(e=>{if(live)setError(e.message)});return()=>{live=false};},[folder,sessionId,scopeKey]);
    const labels=qxContractFileLabels(files?.entries||[]);
    return h('div',{className:'qx-compare-picker'},h('label',null,label,h('select',{'aria-label':label,disabled:disabled||!files,value:'',onChange:event=>{const entry=files.entries[Number(event.target.value)];if(!entry)return;const path=entry.path||[folder,entry.name].filter(Boolean).join('/');entry.type==='directory'?setFolder(path):onChange(path);}},h('option',{value:''},files?'选择文件或进入文件夹':'正在读取文件…'),files?.entries.map((entry,i)=>h('option',{key:entry.path||entry.name,value:i},labels[i])))),folder&&h('button',{type:'button',disabled,onClick:()=>setFolder(folder.split('/').slice(0,-1).join('/'))},'返回上层'),h('p',null,value||'尚未选择'),error&&h('p',{role:'alert'},error),files?.truncated&&h('p',null,'文件较多，请从具体子文件夹选择。'));
  }
  const location=ref=>(ref.page?'第'+ref.page+'页 · ':'')+(ref.line?'第'+ref.line+'行':'提取段'+ref.paragraph);
  const viewLabel=mode=>mode==='original'?'原始稿':mode==='accepted_view'?'接受修订稿':'';
  const noteSource=item=>item?.status==='matched'&&typeof item.path==='string'&&/\.docx$/i.test(item.path)&&
    (item.revision_mode==null||viewLabel(item.revision_mode))&&typeof (item.quote??item.exact_quote)==='string'&&(item.quote??item.exact_quote).length>0&&
    Number.isSafeInteger(item.chunk)&&item.chunk>=0&&Number.isSafeInteger(item.version)&&item.version>0&&item.link_id&&/^[a-f0-9]{64}$/.test(item.sha256);
  const hasNoteSources=note=>['contract_review','review'].includes(note?.kind)&&Array.isArray(note.citations)&&note.citations.some(noteSource);
  function toolReceipt(block,phase){
    if(phase!=='result'||block.isError)return;
    try{return JSON.parse(block.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'));}
    catch{ /* Older tool calls may not have a structured result. */ }
  }
  function CaseSources(props){
    const result=toolReceipt(props.block,props.phase);
    const notes=Array.isArray(result?.notes)?result.notes.filter(hasNoteSources):[];
    if(notes.length)return h(React.Fragment,null,notes.map(stored=>h(SourceCard,{...props,key:stored.id,stored,note:true})));
    if(props.reply)return null;
    const label=props.phase!=='result'?'正在读取案件…':props.block.isError?'读取案件失败':'查看案件记录';
    return props.inspect?h('button',{type:'button',onClick:props.inspect},label):h('span',null,label);
  }
  function SourceExcerpt({source, sectionRef, onReturn, returnLabel='返回回答中的引文'}) {
    const view=viewLabel(source.reference.revision_mode), archive=source.archived||!!view;
    const evidence=h(React.Fragment,null,!onReturn&&h('p',null,source.reference.path),
      source.context.map(row=>h(row.selected?'mark':'p',{key:row.paragraph},row.text)),
      h('p',{className:'qx-compare-muted'},'原件 SHA-256：'+source.reference.sha256),
      !source.reference.page&&!source.reference.line&&h('p',null,'来源位置：'+source.reference.location+
        (!archive&&source.reference.location?.startsWith('word/document.xml:')?'。Word 页码随排版变化，请在右侧原件中核对。':'')));
    const wordParagraph=/^word\/document\.xml:(?:\/(?:w:)?document\/)?(?:w:)?body\/(?:w:)?p\[(\d+)\]:chars:/.exec(source.reference.location || '');
    const title=h('h3',null,(view?view+'归档原文':archive?'历史归档（未记录修订视图）':'原文回看')+' · '+(wordParagraph?'第 '+wordParagraph[1]+' 段':location(source.reference)));
    return h('section',{className:'qx-compare-source',tabIndex:-1,ref:sectionRef,'aria-label':'已核验原文位置'},
      onReturn?h('div',{className:'qx-source-header'},title,h('button',{type:'button',onClick:onReturn},returnLabel)):title,
      onReturn?h(React.Fragment,null,h('p',{className:'qx-source-file',title:source.reference.path},source.reference.path.split(/[\\/]/).pop()),h('mark',null,source.quote||source.text),
        h('details',null,h('summary',null,'查看上下文与文件信息'),h('p',null,source.reference.path),evidence)):evidence);
  }

  let lastSourceRequest = 0;
  function SourceCard({sessionId,callId,block,phase,inspect,reply=false,note=false,stored}) {
    const [busy,setBusy]=React.useState(null),[source,setSource]=React.useState(null),[error,setError]=React.useState('');
    const section=React.useRef(null),trigger=React.useRef(null),ticket=React.useRef(0);
    React.useEffect(()=>{
      function clear(){
        if(ticket.current===lastSourceRequest&&ticket.current)window.qxContractPreview.cancel?.();
        ticket.current=0;setBusy(null);setSource(null);setError('');
      }
      window.addEventListener('qx-knowledge-binding-changed',clear);
      return ()=>{window.removeEventListener('qx-knowledge-binding-changed',clear);if(ticket.current===lastSourceRequest&&ticket.current)window.qxContractPreview.cancel?.();ticket.current=0;};
    },[sessionId,callId]);
    React.useLayoutEffect(()=>{if(source||error)section.current?.focus();},[source,error]);
    const receipt=stored||toolReceipt(block,phase);
    const rows=note?receipt?.citations:receipt?.source_ledger;
    const available=Array.isArray(rows)&&rows.length&&(note?
      hasNoteSources(receipt):
      receipt.status==='draft');
    if(!available){
      if(reply)return null;
      const label=note?(phase!=='result'?'正在处理案件记录…':block.isError?'案件记录操作失败':'查看案件记录'):
        phase!=='result'?'正在生成开庭提纲…':block.isError?'开庭提纲生成失败':'已生成开庭提纲';
      return inspect?h('button',{type:'button',onClick:inspect},label):h('span',null,label);
    }
    async function open(event,row) {
      const stamp=++lastSourceRequest;ticket.current=stamp;trigger.current=event.currentTarget;
      setBusy(row);setSource(null);setError('');window.qxContractPreview.cancel?.();
      const active=()=>ticket.current===stamp&&stamp===lastSourceRequest&&document.documentElement.dataset.qxSessionId===sessionId;
      try{
        const value=await api(note?'note-source':'dossier-source',{sessionId,callId,row,...(stored&&{noteId:stored.id})});
        if(active()){window.qxContractPreview(ctx,sessionId,value);setSource(value);}
      }catch(e){if(active())setError(e.message);}
      finally{if(ticket.current===stamp)setBusy(null);}
    }
    function back(){setSource(null);setError('');trigger.current?.focus();}
    const returnLabel=note?'返回意见引文':'返回判断依据';
    return h('section',{className:'qx-dossier-ledger qx-contract-reply','aria-label':note?'合同审查意见依据':'开庭提纲判断依据'},
      h('h3',null,note?'合同审查意见':'开庭提纲 · 判断依据'),
      note&&receipt.content&&h('p',null,receipt.content),
      h('ol',null,rows.map((item,row)=>{
        if(note){
          if(!noteSource(item))return null;
          const view=viewLabel(item.revision_mode),label=view?'查看'+view+'原文':'查看历史归档原文';
          return h('li',{key:row},h('p',{className:'qx-dossier-quote'},item?.quote||item?.exact_quote),
            h('div',{className:'qx-reply-sources'},h('span',null,[item?.path?.split(/[\\/]/).pop(),item?.version&&'版本 '+item.version].filter(Boolean).join(' · ')),
              h('button',{type:'button',onClick:event=>open(event,row),'aria-label':label,'aria-busy':busy===row},busy===row?'正在核对…':label)));
        }
        const material=item.status==='material',state=material?'已读材料':item.status==='oral'?'当事人口述':'待核';
        return h('li',{key:row},h('p',null,h('strong',{className:material?'':'qx-dossier-unverified'},state),'　',item.judgment),
          material?h(React.Fragment,null,h('p',{className:'qx-dossier-quote'},'“'+item.quote+'”'),
            h('div',{className:'qx-reply-sources'},h('span',null,item.path.split(/[\\/]/).pop()+' · 版本 '+item.version),
              h('button',{type:'button',onClick:event=>open(event,row),'aria-label':'查看第 '+(row+1)+' 项原文','aria-busy':busy===row},busy===row?'正在核对…':'查看原文'))):
            item.reason&&h('p',{className:'qx-dossier-note'},item.reason));
      })),
      source&&h(SourceExcerpt,{source,sectionRef:section,onReturn:back,returnLabel}),
      error&&h('p',{ref:section,role:'alert',tabIndex:-1},error,' ',h('button',{type:'button',onClick:back},returnLabel)));
  }
  function MessageSourceReply({sessionId, messageSeq, text, children}) {
    const body=React.useRef(null), section=React.useRef(null), trigger=React.useRef(null), ticket=React.useRef(0);
    const [source,setSource]=React.useState(null),[error,setError]=React.useState('');
    const [links,setLinks]=React.useState([]);
    // The native Markdown renderer owns the nodes. Enhance only locator code spans in completed replies.
    React.useLayoutEffect(()=>{
      const root=body.current, marked=new Set();
      function mark() {
        const unique=new Map();
        for(const {el,location,label,citationContext} of qxReplyCitations(root)){
          el.dataset.qxSourceLabel=label;
          el.setAttribute('role','button');el.tabIndex=0;el.setAttribute('aria-label',label);
          marked.add(el);
          const key=JSON.stringify([location,citationContext]);
          unique.set(key,{key,location,label,citationContext});
        }
        const next=Array.from(unique.values());
        const labels=new Set(), repeated=new Set();
        for(const link of next){
          if(labels.has(link.label))repeated.add(link.label);
          labels.add(link.label);
        }
        for(const link of next){
          const excerpt=link.citationContext.replace(link.location,'').trim();
          if(repeated.has(link.label)&&excerpt)link.label+=' · '+excerpt.slice(0,50);
        }
        setLinks(previous=>previous.length===next.length && previous.every((link,i)=>link.key===next[i].key)?previous:next);
      }
      mark();
      const observer=new MutationObserver(mark);observer.observe(root,{childList:true,subtree:true,characterData:true});
      return ()=>{
        observer.disconnect();if(ticket.current===lastSourceRequest&&ticket.current)window.qxContractPreview.cancel?.();ticket.current=0;
        for(const el of marked){delete el.dataset.qxSourceLabel;el.removeAttribute('role');el.removeAttribute('tabindex');el.removeAttribute('aria-label');}
      };
    },[sessionId,messageSeq,text]);
    React.useLayoutEffect(()=>{
      if(source||error){section.current?.focus({preventScroll:true});section.current?.scrollIntoView({block:'start'});}
    },[source,error]);
    function openInline(event) {
      if(event.type==='keydown'&&!['Enter',' '].includes(event.key))return;
      const el=event.target.closest?.('code[data-qx-source-label]');
      if(!el||!body.current?.contains(el))return;
      event.preventDefault();event.stopPropagation();
      const citation=qxReplyCitations(body.current).find(item=>item.el===el);
      if(citation)open(el,citation);
    }
    async function open(el,{location,citationContext}) {
      const current=++lastSourceRequest;
      trigger.current=el;ticket.current=current;setSource(null);setError('');
      window.qxContractPreview.cancel?.();
      const active=()=>ticket.current===current&&lastSourceRequest===current&&document.documentElement.dataset.qxSessionId===sessionId;
      try{
        const value=await api('message-source',{sessionId,messageSeq,location,citationContext});
        if(!active())return;
        setSource({...value,citationKey:JSON.stringify([location,citationContext])});
        window.qxContractPreview(ctx,sessionId,value);
      }catch(e){if(active())setError(e.message);}
    }
    function back(){
      setSource(null);setError('');trigger.current?.focus({preventScroll:true});
      trigger.current?.scrollIntoView({block:'start',inline:'nearest'});
    }
    return h('div',{className:'qx-contract-reply'},
      h('div',{ref:body,onClick:openInline,onKeyDown:openInline},children),
      links.length>0&&h('nav',{className:'qx-reply-sources','aria-label':'本条回答的原文'},
        h('strong',null,'核对原文'),
        links.map(link=>h('button',{key:link.key,type:'button',title:link.citationContext.replace(link.location,'').trim()||link.label,
          'aria-pressed':source?.citationKey===link.key,onClick:event=>open(event.currentTarget,link)},link.label))),
      source&&h(SourceExcerpt,{source,sectionRef:section,onReturn:back}),
      error&&h('div',{ref:section,role:'alert',tabIndex:-1},error,' ',h('button',{type:'button',onClick:back},'返回引文')));
  }
  function Panel(props){
    const sessionId=props.session.sessionId||props.session.id;
    const [context,setContext]=React.useState(null),[problem,setProblem]=React.useState(),[scopeChanged,setScopeChanged]=React.useState(false);
    React.useEffect(()=>{
      let alive=true,generation=0;
      const refresh=()=>{const stamp=++generation;setContext(null);setProblem();
        api('context',{sessionId,path:props.initialPath}).then(value=>{if(alive&&stamp===generation)setContext(value)}).catch(error=>{if(alive&&stamp===generation)setProblem(error)});
      };
      const changed=event=>{if(event.detail.sessionId===sessionId){setScopeChanged(true);refresh();}};
      refresh();window.addEventListener('focus',refresh);window.addEventListener('qx-knowledge-binding-changed',refresh);
      window.addEventListener('qx-comparison-scope-changed',changed);
      return()=>{alive=false;window.removeEventListener('focus',refresh);window.removeEventListener('qx-knowledge-binding-changed',refresh);window.removeEventListener('qx-comparison-scope-changed',changed)};
    },[sessionId,props.initialPath]);
    if(props.preview&&problem?.status===403)return null;
    if(problem)return h('p',{role:'alert',className:'qx-compare-error'},problem.message);
    if(!context)return h('span',{className:'qx-compare-muted'},'正在核对材料归属…');
    return h(ComparisonBody,{...props,initialPath:context.initialPath||props.initialPath,scopeKey:context.scopeKey,key:context.scopeKey,scopeChanged});
  }
  function ComparisonBody({session,scopeKey,initialPath,preview=false,scopeChanged=false}){
    const sessionId=session.sessionId||session.id,key=scopeKey;
    const value=React.useSyncExternalStore(state.subscribe,()=>state.get(key));
    const {before,after,result,busy}=value,surface=preview?'preview:'+initialPath:'business',open=value.open&&value.surface===surface;
    const [selected,setSelected]=React.useState(null),[localError,setError]=React.useState(''),[notice,setNotice]=React.useState('');
    const [filesOpen,setFilesOpen]=React.useState(false),[preparing,setPreparing]=React.useState(false);
    const error=localError||value.error,generation=React.useRef(0),sourceRef=React.useRef(),readingRef=React.useRef(),entryRef=React.useRef();
    const ticket=React.useRef(0);
    React.useEffect(()=>()=>{generation.current++;if(ticket.current&&ticket.current===lastSourceRequest)window.qxContractPreview.cancel?.();},[]);
    async function choose(side,path){
      if(state.get(key)[side]===path)return;
      generation.current++;state.choose(key,side,path);setSelected(null);setError('');setNotice('');
      const current=state.get(key);if(current.before&&current.after)await run();
    }
    function toggle(){if(!open&&initialPath&&before!==initialPath){generation.current++;state.choose(key,'before',initialPath);state.choose(key,'after','');setSelected(null);setError('');}state.open(key,!open,surface);}
    function returnToConversation(){generation.current++;state.open(key,false,surface);ctx.uiWorkspace?.openSession(sessionId);setTimeout(()=>entryRef.current?.focus(),0);}
    async function run(){generation.current++;setSelected(null);setError('');setNotice('');state.display(key,{active:0,filter:'all'});await state.run(key,{sessionId,expectedScope:scopeKey});}
    async function locate(reference){
      if(busy)return;
      const stamp=++generation.current,selection=state.get(key),request=++lastSourceRequest;
      ticket.current=request;
      const current=()=>stamp===generation.current&&request===lastSourceRequest&&state.get(key)===selection;
      setError('');setSelected(null);
      try{
        const source=await api('locate',{sessionId,reference,expectedScope:scopeKey});
        if(!current())return;
        setSelected(source);window.qxContractPreview(ctx,sessionId,source);setTimeout(()=>sourceRef.current?.focus(),0);
      }catch(e){if(current())setError(e.message);}
    }
    async function analyze(){
      if(preparing)return;
      const stamp=++generation.current,selection=state.get(key),current=()=>stamp===generation.current&&state.get(key)===selection;
      setPreparing(true);setError('');setNotice('');
      try{
        if(!window.qxAnalyzeComparison)throw Error('原对话输入框尚未就绪，请返回原对话后重试。');
        await window.qxAnalyzeComparison(sessionId,async party=>{
          const prepared=await api('analysis-draft',{sessionId,expectedScope:scopeKey,party,before:{path:result.before.path,sha256:result.before.sha256},after:{path:result.after.path,sha256:result.after.sha256}});
          if(!current())throw Error('对比已变化，请重新点击分析。');
          return prepared.text;
        });
        if(current()){returnToConversation();setNotice('分析请求已交给原对话，文字对比结果已保留。');}
      }catch(e){if(current())setError(e.message)}finally{setPreparing(false)}
    }
    const kindName={added:'新增',deleted:'删除',modified:'修改'};
    const paymentFacets={amount:'金额',ratio:'比例',paymentBase:'计算基数',paymentTrigger:'付款条件'};
    const facetName={...paymentFacets,date:'日期／期限',liability:'违约责任文字'};
    const filterName={all:'全部',...kindName,amount:'金额与付款',date:facetName.date,liability:facetName.liability};
    const kind=change=>change.kind||(!change.before?'added':!change.after?'deleted':'modified');
    const matches=(change,filter)=>filter==='all'||kind(change)===filter||change.facets?.some(facet=>
      filter==='amount'?Object.hasOwn(paymentFacets,facet):facet===filter);
    const changes=result?.changes||[],matching=changes.map((change,i)=>matches(change,value.filter)?i:-1).filter(i=>i>=0);
    const active=matching.includes(value.active)?value.active:matching[0],position=matching.indexOf(active);
    const name=path=>(path||'尚未选择').replace(/\\/g,'/').split('/').at(-1);
    function jump(index){if(index===undefined)return;state.display(key,{active:index});const element=readingRef.current?.querySelector('[data-change-index="'+index+'"]');element?.focus({preventScroll:true});element?.scrollIntoView({block:'nearest'});}
    function filter(next){state.display(key,{filter:next,active:changes.findIndex(change=>matches(change,next))});}
    function cell(row,side,changed){
      const content=row[side];
      return h('div',{key:side,className:'qx-compare-cell','data-side':side==='before'?'原稿':'修改稿'},
        content&&changed&&h('div',{className:'qx-compare-anchor'},h('span',null,kindName[kind(row)]),h('button',{type:'button',onClick:()=>locate(content.reference),'aria-label':(side==='before'?'回看原版本 ':'回看新版本 ')+location(content.reference)},location(content.reference))),
        h('div',{className:'qx-compare-text'},content?(changed?row.parts.filter(p=>side==='before'?!p.added:!p.removed).map((part,k)=>h(part.removed?'del':part.added?'ins':'span',{key:k},part.value)):content.text):h('span',{className:'qx-compare-muted'},side==='before'?'此处无原文（新增）':'此处已删除')),
        changed&&side==='after'&&row.facets?.length>0&&h('div',{className:'qx-compare-facets'},row.facets.map(facet=>h('span',{key:facet},facetName[facet]))));
    }
    const reading=result&&h('div',null,

      h('p',{role:'status'},result.status==='unavailable'?'暂时没有足够的可读文字':result.status==='partial'?'仅部分文本结果 · 已发现 '+changes.length+' 处变化':result.equal?'已比较文字相同':'已发现 '+changes.length+' 处文字变化'),
      result.warnings.length>0&&h('details',{open:result.status!=='complete'},h('summary',null,'对比范围与待核对内容'),h('ul',null,result.warnings.map((warning,i)=>h('li',{key:i},warning)))),
      result.status!=='unavailable'&&h('div',null,
        h('div',{className:'qx-compare-toolbar'},h('div',{className:'qx-compare-filters','aria-label':'变更分类'},Object.entries(filterName).map(([id,label])=>h('button',{type:'button',key:id,'aria-pressed':value.filter===id,onClick:()=>filter(id)},label+' '+changes.filter(change=>matches(change,id)).length))),
          h('div',{className:'qx-compare-navigation'},h('span',null,'两栏同步滚动'),h('button',{type:'button',disabled:position<=0,onClick:()=>jump(matching[position-1])},'上一处'),h('span',{'aria-live':'polite'},matching.length?(position+1)+' / '+matching.length:'0 / 0'),h('button',{type:'button',disabled:position<0||position>=matching.length-1,onClick:()=>jump(matching[position+1])},'下一处'))),
        h('p',{className:'qx-compare-muted'},'删除用红色删除线，新增用绿色下划线。“金额与付款”包括金额、比例、计算基数和付款条件。'),
        h('div',{className:'qx-compare-documents'},h('div',{className:'qx-compare-document-heads'},['before','after'].map(side=>h('div',{key:side},h('h3',null,side==='before'?'原稿':'修改稿'),h('p',{title:result[side].path},name(result[side].path))))),
          h('div',{className:'qx-compare-results',ref:readingRef,'aria-label':'合同文字对照',tabIndex:0},(result.rows||changes.map((_,changeIndex)=>({changeIndex}))).map((entry,i)=>{
            const changed=entry.changeIndex!==undefined,row=changed?changes[entry.changeIndex]:entry;
            if(value.filter!=='all'&&(!changed||!matches(row,value.filter)))return null;
            return h(changed?'article':'div',{key:i,className:'qx-compare-versions'+(changed?' qx-compare-change':' qx-compare-unchanged')+(changed&&entry.changeIndex===active?' qx-compare-current':''),'data-change-index':changed?entry.changeIndex:undefined,tabIndex:changed?-1:undefined,'aria-label':changed?'第'+(entry.changeIndex+1)+'处'+kindName[kind(row)]:undefined,onClick:changed?event=>{if(!event.target.closest('button'))state.display(key,{active:entry.changeIndex})}:undefined},['before','after'].map(side=>cell(row,side,changed)),changed&&!row.characterDetail&&h('p',{className:'qx-compare-detail-note'},'该段差异较大，显示整段增删。'));
          }),value.filter!=='all'&&!matching.length&&h('p',null,'此分类没有识别到文字变化。请查看全部对照，关键词标签不能覆盖所有表达。'))),
        h('div',{className:'qx-compare-reading-footer'},h('p',null,active===undefined?'暂无可定位变更':('当前：第'+(active+1)+'处'+kindName[kind(changes[active])]+' · '+(changes[active].before?.text||'无原文').trim().slice(0,80)+' → '+(changes[active].after?.text||'已删除').trim().slice(0,80))),h('div',{className:'qx-compare-ai-action'},h('p',{className:'qx-compare-muted'},'AI 分析沿用原对话与立场，按原对话规则计费。'),h('button',{type:'button',className:'qx-compare-primary',disabled:preparing||busy,onClick:analyze},preparing?'正在核对版本…':'AI分析修改影响')))),
      selected&&h(SourceExcerpt,{source:selected,sectionRef:sourceRef}));
    const content=h('div',{className:'qx-compare-body'},
      h('div',{className:'qx-compare-heading'},h('h2',null,'合同文字对比'),h('button',{type:'button',onClick:returnToConversation},'返回原对话')),
      h('p',{className:'qx-compare-muted'},'选好两个版本后自动对比文字，不调用模型。返回对话后保留结果。'),
      error&&h('p',{role:'alert',className:'qx-compare-error'},error),
      h('div',{className:'qx-compare-pickers',hidden:!!result&&!filesOpen},
        initialPath&&!filesOpen?h('div',null,h('span',null,'原版本'),h('p',{title:before},name(before))):h(Picker,{label:'原版本',sessionId,scopeKey,value:before,onChange:path=>choose('before',path),disabled:busy}),
        h(Picker,{label:'新版本',sessionId,scopeKey,value:after,onChange:path=>choose('after',path),disabled:busy})),
      h('div',{className:'qx-compare-file-actions'},h('button',{type:'button',disabled:busy,onClick:()=>setFilesOpen(!filesOpen)},filesOpen?'收起文件选择':'更换文件'),
        before&&after&&h('button',{type:'button',disabled:busy,onClick:run},busy?'正在对比…':error?'重试对比':'重新对比')),reading);
    return h('section',{className:'qx-compare'+(preview?' qx-compare-preview':'')+(open?' qx-compare-open':''),'aria-label':'合同对比'},h('button',{type:'button',ref:entryRef,'aria-expanded':open,onClick:toggle},preview?'对比版本':'合同对比'),
      scopeChanged&&!result&&h('p',{role:'status',className:'qx-compare-muted'},'材料归属已更新，请重新选择合同。'),!open&&notice&&h('p',{role:'status'},notice),open&&content);
  }
  function PreviewEntry({ownerSessionId,absolutePath}){
    if(!ownerSessionId||typeof absolutePath!=='string'||! /\.(txt|md|docx?|pdf|rtf|odt)$/i.test(absolutePath))return null;
    return h(Panel,{session:{sessionId:ownerSessionId},initialPath:absolutePath,preview:true,key:ownerSessionId+absolutePath});
  }
  const dispose=ctx.slots.inject('sidebar.right.tab.document.actions',()=>ctx.slots.register({
    name:'sidebar.right.tab.document.actions',id:'qx-contract-compare',order:20,
    inject:sessionId=>({ownerSessionId:sessionId})
  },PreviewEntry));
  const disposeCards=['generate_judge_dossier','record_case_note','read_case_note','get_case'].map(tool=>
    ctx.slots.inject('tool.call.toolview',()=>ctx.slots.register({
      name:'tool.call.toolview',key:'mcp__qx_legal__'+tool,inject:sessionId=>({sessionId,note:tool!=='generate_judge_dossier'})
    },tool==='get_case'?CaseSources:SourceCard)));
  window.qxContractSourceReply=MessageSourceReply;
  window.qxDossierCard=SourceCard;
  window.qxCaseSources=CaseSources;
  window.qxComparisonPanel=Panel;window.dispatchEvent(new Event('qx-comparison-ready'));

  const style=document.createElement('style');style.textContent=`
  .qx-dossier-ledger{color:var(--dsw-alias-label-primary,#29251f);font:14px/1.65 system-ui,sans-serif;overflow-wrap:anywhere;min-width:0}
  .qx-dossier-ledger h3{font-size:1em;margin:8px 0}.qx-dossier-ledger ol{list-style:none;padding:0;margin:0}
  .qx-dossier-ledger li{padding:8px 0;border-top:1px solid var(--dsw-alias-border-default,#d8d2c8)}
  .qx-dossier-ledger p{margin:2px 0}.qx-dossier-ledger .qx-reply-sources{margin:4px 0;justify-content:space-between}
  .qx-dossier-quote,.qx-dossier-note,.qx-dossier-ledger .qx-reply-sources>span{font-size:13px;color:var(--dsw-alias-label-secondary,#60594d)}
  .qx-dossier-unverified{color:var(--dsw-alias-label-primary,#544129);text-decoration:underline dotted;text-underline-offset:3px}
  [data-document-preview] div:has(> [data-slot="sidebar.right.tab.document.actions"] .qx-compare-preview.qx-compare-open){flex-wrap:wrap;height:auto;min-height:38px;align-items:flex-start}
  .qx-compare-preview.qx-compare-open{flex-basis:100%;width:100%}.qx-compare-preview>button{white-space:nowrap}.qx-compare-preview:not(.qx-compare-open){flex:none;margin-bottom:0}
  .qx-compare{margin:0 0 8px;font:13px/1.7 var(--dsw-font,'Microsoft YaHei',system-ui,sans-serif);color:var(--dsw-alias-label-primary,#29251f)}.qx-compare *{box-sizing:border-box}
  .qx-compare button,.qx-compare select,.qx-compare input{font:inherit;color:inherit;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--border-color,#cec7ba);border-radius:5px;padding:5px 9px;max-width:100%;min-height:34px}
  .qx-compare button{cursor:pointer}.qx-compare button:hover:enabled{background:var(--surface-hover,#ece9e3)}.qx-compare button:disabled{opacity:.55;cursor:default}.qx-compare :focus-visible{outline:2px solid #967943;outline-offset:2px}
  .qx-compare .qx-compare-filters button[aria-pressed=true],.qx-compare .qx-compare-primary{background:#eee4d2;color:#4e371d;border-color:#a58a5c}
  .qx-reply-sources{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:10px 0 4px}
  .qx-reply-sources strong{font-size:13px;color:var(--dsw-alias-label-secondary,#665e51)}
  .qx-reply-sources button,.qx-source-header button{font:inherit;font-size:13px;line-height:1.45;min-height:36px;max-width:100%;padding:6px 11px;cursor:pointer;border-radius:6px;overflow-wrap:anywhere;border:1px solid var(--border-color,#c7bca9);color:inherit;background:var(--dsw-alias-bg-base,#fff);scroll-margin-block:16px}
  .qx-reply-sources button:hover,.qx-source-header button:hover{background:var(--surface-hover,#ece9e3)}
  .qx-reply-sources button[aria-pressed=true]{background:#57482f;color:white;border-color:#57482f;font-weight:600}
  .qx-reply-sources button:focus-visible,.qx-source-header button:focus-visible{outline:2px solid currentColor;outline-offset:3px}
  .qx-contract-reply .qx-source-file{margin:4px 0 8px;color:var(--dsw-alias-label-secondary,#665e51);font:500 13px/1.5 system-ui,sans-serif}
  @media(pointer:coarse){.qx-reply-sources button,.qx-source-header button{min-height:44px}}
  .qx-contract-reply .qx-source-header{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}.qx-contract-reply .qx-source-header h3{margin:0}.qx-contract-reply .qx-compare-source details{margin-top:6px;overflow-wrap:anywhere}.qx-contract-reply .qx-compare-source summary{cursor:pointer}
  ::highlight(qx-contract-quote){background-color:rgba(255,193,35,.55)}
  .qx-contract-reply code[data-qx-source-label]{display:inline-block;white-space:nowrap;scroll-margin-block-start:16px;font-size:0!important;cursor:pointer;color:var(--dsw-alias-label-primary,#3c515d);background:none;padding:0}.qx-contract-reply code[data-qx-source-label]>*{display:none!important}.qx-contract-reply code[data-qx-source-label]::after{content:attr(data-qx-source-label);font:500 13px/1.6 system-ui,sans-serif;text-decoration:underline;text-underline-offset:3px}.qx-contract-reply code[role=button]:focus-visible{outline:2px solid currentColor;outline-offset:2px}.qx-contract-reply .qx-compare-source>p{overflow-wrap:anywhere}
  .qx-compare-body{border-top:1px solid var(--border-color,#ded9cf);padding:12px 0;margin-top:8px;max-height:64vh;overflow:auto;scrollbar-color:#b6ad9c transparent;background:var(--dsw-alias-bg-base,#fff)}
  .qx-compare p{margin:6px 0;overflow-wrap:anywhere}.qx-compare h2{font-size:20px;margin:0}.qx-compare h3{font-size:16px;margin:0 0 4px}
  .qx-compare-heading,.qx-compare-toolbar,.qx-compare-filters,.qx-compare-navigation,.qx-compare-reading-footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .qx-compare-heading,.qx-compare-toolbar,.qx-compare-reading-footer{justify-content:space-between}.qx-compare-heading{margin-bottom:12px}
  .qx-compare-pickers,.qx-compare-versions,.qx-compare-document-heads{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.qx-compare-pickers{gap:16px;margin:12px 0}.qx-compare-pickers[hidden]{display:none}.qx-compare-file-actions{display:flex;gap:8px;margin:10px 0}.qx-compare-picker{min-width:0}.qx-compare-picker label{display:grid;gap:4px}.qx-compare select{width:100%}
  .qx-compare-toolbar{gap:10px;margin-top:16px}.qx-compare-filters{gap:4px}.qx-compare-filters button{padding:4px 8px}.qx-compare-navigation{font-variant-numeric:tabular-nums}.qx-compare-navigation>span:first-child{color:var(--dsw-alias-label-secondary,#665e51);font-size:12px}
  .qx-compare-documents{border:1px solid var(--border-color,#ded9cf);border-radius:6px;overflow:hidden;margin-top:10px}.qx-compare-document-heads{background:var(--surface-hover,#f4f1eb)}.qx-compare-document-heads>div{padding:12px 20px;min-width:0;border-bottom:1px solid #ded9cf}.qx-compare-document-heads>div+div{border-left:1px solid #ded9cf}.qx-compare-document-heads p{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,#665e51)}
  .qx-compare-results{max-height:48vh;overflow:auto;scrollbar-color:#b6ad9c transparent}.qx-compare-versions{margin:0;padding:0;gap:0;outline-offset:-2px}.qx-compare-cell{min-width:0;padding:12px 20px}.qx-compare-cell+.qx-compare-cell{border-left:1px solid #ded9cf}
  .qx-compare-unchanged .qx-compare-cell{padding-top:8px;padding-bottom:8px}.qx-compare-change{border-top:1px solid #e6dfd2;border-bottom:1px solid #e6dfd2}.qx-compare-current{outline:2px solid #a58a5c}
  .qx-compare-anchor{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:8px;color:var(--dsw-alias-label-secondary,#665e51)}.qx-compare-anchor button{padding:2px 6px;min-height:28px;font-size:12px}
  .qx-compare-text,.qx-compare-source mark,.qx-compare-source>p{white-space:pre-wrap;overflow-wrap:anywhere}.qx-compare-text{font-size:15px;line-height:1.9}.qx-compare del{color:#8c2c20;background:#fff0ec;text-decoration-thickness:1px}.qx-compare ins{color:#195a38;background:#eaf7ef;text-decoration-thickness:1px;text-underline-offset:3px}
  .qx-compare-facets{display:flex;gap:8px;font-size:12px;color:#665235;margin-top:6px}.qx-compare-detail-note{grid-column:1/-1;padding:0 20px;font-size:12px}.qx-compare-reading-footer{position:sticky;bottom:0;z-index:1;background:var(--dsw-alias-bg-base,#fff);border-top:1px solid var(--border-color,#ded9cf);padding:10px 0;gap:12px;align-items:center}.qx-compare-reading-footer p{flex:1;min-width:200px;font-size:12px}
  .qx-compare-source{border-top:1px solid #b6ad9c;margin:16px 0;padding:12px 0}.qx-compare-source mark{display:block;background:#fff2cd;color:#453c25;padding:8px}.qx-compare .qx-compare-muted{font-size:12px;color:var(--dsw-alias-label-secondary,#665e51)}.qx-compare .qx-compare-error{color:#9b3023}.qx-compare summary{cursor:pointer}.qx-compare ::selection{background:#eadbb9;color:#29251f}
  .qx-compare-ai-action{display:flex;align-items:center;gap:10px;max-width:390px}.qx-compare-ai-action p{min-width:0;margin:0}.qx-compare-ai-action button{flex-shrink:0}
  @media(max-width:620px){.qx-compare-pickers,.qx-compare-versions{grid-template-columns:1fr;gap:8px}.qx-compare-cell+.qx-compare-cell{border-left:0;border-top:1px dashed #ded9cf}.qx-compare-cell::before{content:attr(data-side);display:block;font-size:12px;color:#665e51}.qx-compare-cell,.qx-compare-document-heads>div{padding:10px}}

  `;document.head.append(style);
  return()=>{controller.abort();state.dispose();if(window.qxComparisonPanel===Panel)delete window.qxComparisonPanel;if(window.qxDossierCard===SourceCard)delete window.qxDossierCard;if(window.qxCaseSources===CaseSources)delete window.qxCaseSources;if(window.qxContractSourceReply===MessageSourceReply)delete window.qxContractSourceReply;window.qxContractPreview.cancel?.();disposeCards.forEach(stop=>stop());dispose();style.remove();};
};
