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
// Positions are in the parser's full upright raster, including for overlapping strips.
function qxOcrRowRegion(reference){
  const loc=/^page:(\d+):ocr-row:(\d+):layout:(\{.*\}):chars:\d+-\d+$/.exec(reference.location||'');
  if(!loc||+loc[1]!==reference.page||+loc[2]<1)return null;
  let data;
  try{data=JSON.parse(loc[3]);}catch{return null;}
  const {boxes,image_size:size,flags=[]}=data;
  if(data.rotation_degrees||!Array.isArray(size)||size.length!==2||!size.every(n=>Number.isSafeInteger(n)&&n>0)||
      !Array.isArray(boxes)||!boxes.length||boxes.length>128||!Array.isArray(flags)||
      flags.some(f=>['uncertain_geometry','overlapping_geometry','sideways_geometry'].includes(f)))return null;
  let left=size[0],top=size[1],right=0,bottom=0;
  for(const box of boxes){
    if(!Array.isArray(box)||box.length!==4)return null;
    for(const pt of box){
      if(!Array.isArray(pt)||pt.length!==2||!pt.every(Number.isFinite))return null;
      const [x,y]=pt;
      if(x<0||x>size[0]||y<0||y>size[1])return null;
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
  }
  if(right<=left||bottom<=top||bottom-top>192)return null;
  return {left:left/size[0],right:right/size[0],top:top/size[1],bottom:bottom/size[1],
    aspect:size[0]/size[1],row:+loc[2]};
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
  const region=qxOcrRowRegion(source.reference);
  let timer,observer,marker,waitingPage;
  const stop=()=>{observer?.disconnect();clearTimeout(timer);};
  window.qxContractPreview.cancel=()=>{stop();marker?.remove();window.CSS?.highlights?.delete('qx-contract-quote');};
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
      if(!page)continue;
      if(region){
        const surface=page.querySelector('[data-document-zoom-surface]:not([hidden])');
        const canvas=surface?.querySelector('canvas'),bounds=canvas?.getBoundingClientRect();
        if(!bounds?.height||!bounds.width){
          if(waitingPage!==page){waitingPage=page;page.scrollIntoView({block:'start',behavior:'instant'});}
          continue;
        }
        if(Math.abs(bounds.width/bounds.height/region.aspect-1)<.015){
          stop();
          marker=document.createElement('div');
          marker.className='qx-ocr-row-marker';
          marker.setAttribute('role','img');
          marker.setAttribute('aria-label','第 '+source.reference.page+' 页，识别行 '+region.row);
          Object.assign(marker.style,{position:'absolute',left:region.left*100+'%',top:region.top*100+'%',
            width:(region.right-region.left)*100+'%',height:(region.bottom-region.top)*100+'%'});
          surface.append(marker);
          marker.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
          return;
        }
      }
      page.scrollIntoView({block:'start',behavior:'instant'});stop();return;
    }
  };
  observer=new MutationObserver(locate);observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});timer=setTimeout(stop,15000);locate();
};
// Use only inline citations actually rendered in this reply. A code example or external link is not a source control.
function qxReplyCitations(root,materials) {
  const citations=[], counts=new Map();
  for(const el of root.querySelectorAll('code')){
    if(el.parentElement.closest('pre,a,button,[role="button"],[role="link"]'))continue;
    const location=el.textContent;
    if(!/^(?:word\/document\.xml:.+|page:\d+(?::.+)?):chars:\d+-\d+$/.test(location))continue;
    const position=window.qxSourcePosition({location});
    const label=position?'核对'+position+'原文':'核对原文片段';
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
  return citations.filter(({el,location,citationContext})=>{
    const preceding=citationContext.split(location,1)[0].trimEnd();
    if(/(?:代码示例|示例|样例|举例|例如|示范|\bexample|\bsample)(?:如下)?\s*[:：]?$/i.test(preceding))return false;
    if(!materials)return true;
    const cell=el.closest?.('td,th');
    const lead=cell?.textContent.trim()===location&&cell.previousElementSibling
      ?cell.previousElementSibling.textContent:preceding;
    const named=/^《?(.+?\.(?:pdf|docx))》?\s*[:：]\s*(.+)$/iu.exec(lead.trim().split('\n').at(-1));
    if(!named)return false;
    const filename=named[1].replaceAll('\\','/'),quote=named[2].trim().replace(/^“(.+)”$/,'$1');
    return materials.some(m=>m.location===location&&(m.label===filename||m.qualifiedLabel===filename)&&m.quote===quote);
  });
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
  async function api(action,data){
    const response=await fetch('/api/qx-compare/'+action,{method:'POST',credentials:'same-origin',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]),
      headers:{'content-type':'application/json','x-qx-compare':'1'},body:JSON.stringify(data)});
    if(response.ok)return action==='note-word'?response.blob():response.json();
    const value=await response.json();
    if(value.code==='SCOPE_CHANGED')window.dispatchEvent(new CustomEvent('qx-comparison-scope-changed',{detail:{sessionId:data.sessionId}}));
    throw Object.assign(Error(value.error||'操作未完成，请重试。'),{status:response.status});
  }
  const state=window.qxCreateComparisonState(api);
  function Picker({label,sessionId,scopeKey,value,onChange,disabled}){
    const [folder,setFolder]=React.useState(''),[files,setFiles]=React.useState(null),[error,setError]=React.useState('');
    React.useEffect(()=>{let live=true;setFiles(null);setError('');api('list',{sessionId,path:folder,expectedScope:scopeKey}).then(data=>{if(live)setFiles(data)}).catch(e=>{if(live)setError(e.message)});return()=>{live=false};},[folder,sessionId,scopeKey]);
    const labels=qxContractFileLabels(files?.entries||[]);
    return h('div',{className:'qx-compare-picker'},h('label',null,label,h('select',{'aria-label':label,disabled:disabled||!files,value:'',onChange:event=>{const entry=files.entries[Number(event.target.value)];if(!entry)return;const path=entry.path||[folder,entry.name].filter(Boolean).join('/');entry.type==='directory'?setFolder(path):onChange(path);}},h('option',{value:''},files?'选择文件或进入文件夹':'正在读取文件…'),files?.entries.map((entry,i)=>h('option',{key:entry.path||entry.name,value:i},labels[i])))),folder&&h('button',{type:'button',disabled,onClick:()=>setFolder(folder.split('/').slice(0,-1).join('/'))},'返回上层'),h('p',null,value||'尚未选择'),error&&h('p',{role:'alert'},error),files?.truncated&&h('p',null,'文件较多，请从具体子文件夹选择。'));
  }
  const location=ref=>window.qxSourcePosition(ref)||'原文片段';
  const viewLabel=mode=>mode==='original'?'原始稿':mode==='accepted_view'?'接受修订稿':'';
  const clauseLabels=new Map(Object.entries({price:'价款',payment:'付款',delivery:'履行与交付',acceptance:'验收',
    term:'期限与生效',termination:'解除与终止',breach:'违约责任',dispute:'争议解决',confidentiality:'保密',extra:'其他约定'}));
  function noteSource(item){
    const quote=item?.quote??item?.exact_quote;
    return item?.status==='matched'&&typeof item.path==='string'&&item.path.trim()&&
      (item.revision_mode==null||(/\.docx$/i.test(item.path)&&viewLabel(item.revision_mode)))&&
      typeof quote==='string'&&quote.trim()&&typeof item.link_id==='string'&&item.link_id.trim()&&
      Number.isSafeInteger(item.chunk)&&item.chunk>=0&&Number.isSafeInteger(item.version)&&item.version>0&&/^[a-f0-9]{64}$/.test(item.sha256);
  }
  const savedReview=note=>['contract_review','review'].includes(note?.kind)&&typeof note.id==='string'&&!!note.case_id;
  function toolReceipt(block,phase){
    if(phase!=='result'||block.isError)return;
    try{return JSON.parse(block.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'));}
    catch{ /* Older tool calls may not have a structured result. */ }
  }
  function CaseSources(props){
    const result=toolReceipt(props.block,props.phase);
    const notes=Array.isArray(result?.notes)?result.notes.filter(savedReview):[];
    if(notes.length)return h(React.Fragment,null,notes.map(stored=>h(SourceCard,{...props,key:stored.id,stored,note:true})));
    if(props.reply)return null;
    const label=props.phase!=='result'?'正在读取案件…':props.block.isError?'读取案件失败':'查看案件记录';
    return props.inspect?h('button',{type:'button',onClick:props.inspect},label):h('span',null,label);
  }
  const sourceIcon = (path, size=16) => h('svg', {
    width:size, height:size, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor',
    strokeWidth:1.65, strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true,
  }, h('path',{d:path}));
  const fileIcon = 'M6 3.5h8l4 4V20H6z M14 3.5V8h4 M9 12h6 M9 15.5h5';
  const chevron = 'm9 6 6 6-6 6';
  function SourceExcerpt({source, citation, sectionRef, onReturn, returnLabel='返回回答中的引文'}) {
    const view=viewLabel(source.reference.revision_mode), archive=source.archived||!!view;
    const archiveTitle=!view&&/\.docx$/i.test(source.reference.path)?'历史归档（未记录修订视图）':view+'归档原文';
    const position=location(source.reference);
    const title=h('h3',null,(archive?archiveTitle:'原文回看')+' · '+position);
    const context=h('div',{className:'qx-source-context'},source.context.map(row=>{
      const key=row.paragraph,quote=source.quote||source.text;
      if(!row.selected||!quote)return h('p',{key},row.text);
      let start=row.text.indexOf(quote);
      if(citation?.start!==undefined||citation?.end!==undefined){
        // The archive endpoint verifies the saved citation and its Python code-point offsets.
        const chars=Array.from(row.text),{start:from,end}=citation;
        start=Number.isSafeInteger(from)&&Number.isSafeInteger(end)&&from>=0&&end<=chars.length&&
          chars.slice(from,end).join('')===quote?chars.slice(0,from).join('').length:-1;
      }else if(start!==row.text.lastIndexOf(quote))start=-1;
      if(start<0)return h(React.Fragment,{key},h('p',null,row.text),h('p',null,'无法在此片段中唯一定位引文。'));
      return h('p',{key},row.text.slice(0,start),h('mark',null,quote),row.text.slice(start+quote.length));
    }));
    const metadata=h('dl',{className:'qx-source-metadata'},
      h('dt',null,'文件路径'),h('dd',null,source.reference.path),
      h('dt',null,'原件校验'),h('dd',null,h('details',null,h('summary',null,'查看文件校验值（SHA-256）'),h('code',{className:'qx-source-hash'},source.reference.sha256))),
      ((archive&&source.reference.location)||(!source.reference.page&&!source.reference.line))&&h(React.Fragment,null,
        h('dt',null,'来源位置'),h('dd',null,position,
          !archive&&source.reference.location?.startsWith('word/document.xml:')&&'。Word 页码随排版变化，请在右侧原件中核对。')));
    return h('section',{className:'qx-compare-source qx-source-reading',tabIndex:-1,ref:sectionRef,'aria-label':'已核验原文位置',
      onKeyDown:event=>{if(onReturn&&event.key==='Escape'&&!event.defaultPrevented){event.stopPropagation();onReturn();}}},
      h('div',{className:'qx-source-header'},title,onReturn&&h('button',{type:'button',className:'qx-source-back',onClick:onReturn},
        sourceIcon('m10 6-6 6 6 6 M4 12h15',14),returnLabel)),
      onReturn?h(React.Fragment,null,
        h('p',{className:'qx-source-file',title:source.reference.path},sourceIcon(fileIcon,15),source.reference.path.split(/[\\/]/).pop()),
        h('blockquote',{className:'qx-source-passage'},h('mark',null,source.quote||source.text)),
        h('details',null,h('summary',null,sourceIcon(chevron,14),'查看上下文与文件信息'),
          h('div',{className:'qx-source-details'},context,metadata))):h(React.Fragment,null,context,metadata));
  }

  let lastSourceRequest = 0;
  function SourceCard({sessionId,callId,block,phase,inspect,reply=false,note=false,stored}) {
    const [busy,setBusy]=React.useState(null),[source,setSource]=React.useState(null),[error,setError]=React.useState('');
    const [exporting,setExporting]=React.useState(false),[exportNotice,setExportNotice]=React.useState('');
    const exportRequest=React.useRef(null);
    const section=React.useRef(null),trigger=React.useRef(null),ticket=React.useRef(0);
    React.useEffect(()=>{
      function clear(){
        if(ticket.current===lastSourceRequest&&ticket.current)window.qxContractPreview.cancel?.();
        ticket.current=0;setBusy(null);setSource(null);setError('');
        exportRequest.current=null;setExporting(false);setExportNotice('');
      }
      window.addEventListener('qx-knowledge-binding-changed',clear);
      return ()=>{window.removeEventListener('qx-knowledge-binding-changed',clear);if(ticket.current===lastSourceRequest&&ticket.current)window.qxContractPreview.cancel?.();ticket.current=0;exportRequest.current=null;};
    },[sessionId,callId]);
    React.useLayoutEffect(()=>{
      if(!source&&!error)return;
      section.current?.focus({preventScroll:true});
      section.current?.scrollIntoView({block:'start',inline:'nearest'});
    },[source,error]);
    const receipt=stored||toolReceipt(block,phase);
    const rows=(note?receipt?.citations:receipt?.source_ledger)||[];
    const available=note?savedReview(receipt):Array.isArray(rows)&&rows.length&&receipt.status==='draft';
    if(!available){
      if(reply)return null;
      const label=note?(phase!=='result'?'正在处理案件记录…':block.isError?'案件记录操作失败':'查看案件记录'):
        phase!=='result'?'正在生成开庭提纲…':block.isError?'开庭提纲生成失败':'已生成开庭提纲';
      return inspect?h('button',{type:'button',onClick:inspect},label):h('span',null,label);
    }
    async function open(event,row) {
      if(note&&source?.row===row){back();return;}
      if(busy===row)return;
      const stamp=++lastSourceRequest;ticket.current=stamp;trigger.current=event.currentTarget;
      setBusy(row);setSource(null);setError('');window.qxContractPreview.cancel?.();
      const active=()=>ticket.current===stamp&&stamp===lastSourceRequest&&document.documentElement.dataset.qxSessionId===sessionId;
      try{
        const value=await api(note?'note-source':'dossier-source',{sessionId,callId,row,...(stored&&{noteId:stored.id})});
        if(active()){window.qxContractPreview(ctx,sessionId,value);setSource({value,row,citation:note?rows[row]:undefined});}
      }catch(e){if(active())setError(e.message);}
      finally{if(ticket.current===stamp)setBusy(null);}
    }
    async function exportWord(){
      if(exportRequest.current)return;
      const request={};exportRequest.current=request;setExporting(true);setExportNotice('');
      const active=()=>exportRequest.current===request&&document.documentElement.dataset.qxSessionId===sessionId;
      try{
        const blob=await api('note-word',{sessionId,callId,...(stored&&{noteId:stored.id})});
        if(!active())return;
        const url=URL.createObjectURL(blob),link=document.createElement('a');
        link.href=url;link.download='合同审查意见.docx';link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);setExportNotice('Word 已生成。');
      }catch(e){if(active())setExportNotice(e.message||'Word 导出未完成，可重试。');}
      finally{if(exportRequest.current===request){exportRequest.current=null;setExporting(false);}}
    }
    function back(){
      setSource(null);setError('');
      trigger.current?.focus({preventScroll:true});
      trigger.current?.scrollIntoView({block:'center',inline:'nearest'});
    }
    const returnLabel=note?'返回意见引文':'返回判断依据';
    const excerpt=source&&h(SourceExcerpt,{source:source.value,citation:source.citation,sectionRef:section,onReturn:back,returnLabel});
    const views=note?new Set(rows.map(item=>viewLabel(item?.revision_mode))):null;
    const singleView=views?.size===1&&views.values().next().value;
    function citationRow(item,row,shownQuote){
        if(note){
          const check=item.claim_check;
          const missing=Array.isArray(check?.missing_literals)?check.missing_literals.join('、'):'';
          const review=typeof item.claim==='string' && ['needs_review','source_unlocated'].includes(check?.status)
            && (shownQuote===undefined
              ?h('p',null,'结论待核　',item.claim,missing&&h('small',null,'（引文未包含 '+missing+'）'))
              :h('small',null,missing?'本段引文未包含 '+missing:'摘要为归纳表述，可核对原文。'));
          if(!noteSource(item))return h('li',{key:row},review,item.quote||item.exact_quote||item.path||'引用',
            h('p',null,item.status==='matched'?'无法核对这条引文的归档版本或位置。':'此处引文待核。'));
          const view=viewLabel(item.revision_mode),label=view?'查看'+view+'原文':'查看历史归档原文';
          const fileName=item.path.split(/[\\/]/).pop(),expanded=source?.row===row;
          const quote=item.quote||item.exact_quote;
          return h('li',{key:row,'data-citation-row':row},review,shownQuote!==quote&&h('blockquote',{className:'qx-review-quote'},quote),
            h('div',{className:'qx-reply-sources'},
              h('span',{className:'qx-review-file',title:item.path},sourceIcon(fileIcon),
                h('span',null,fileName),h('small',null,'版本 '+item.version)),
              h('button',{type:'button',className:'qx-review-open',onClick:event=>open(event,row),'aria-label':label,
                'aria-busy':busy===row,'aria-expanded':expanded},busy===row?'正在核对…':label,sourceIcon(chevron,14))),
            expanded&&excerpt);
        }
        const material=item.status==='material',state=material?'已读材料':item.status==='oral'?'当事人口述':'待核';
        return h('li',{key:row},h('p',null,h('strong',{className:material?'':'qx-dossier-unverified'},state),'　',item.judgment),
          material?h(React.Fragment,null,h('p',{className:'qx-dossier-quote'},'“'+item.quote+'”'),
            h('div',{className:'qx-reply-sources'},h('span',null,item.path.split(/[\\/]/).pop()+' · 版本 '+item.version),
              h('button',{type:'button',onClick:event=>open(event,row),'aria-label':'查看第 '+(row+1)+' 项原文','aria-busy':busy===row},busy===row?'正在核对…':'查看原文'))):
            item.reason&&h('p',{className:'qx-dossier-note'},item.reason));
    }
    const groupedIndices=new Set(),groups=new Map();
    function groupFor(name){
      if(!groups.has(name))groups.set(name,{summary:[],more:[]});
      return groups.get(name);
    }
    const verified=note&&Array.isArray(receipt.verified_clauses)?receipt.verified_clauses:[];
    const summary=note&&Array.isArray(receipt.contract_summary)?receipt.contract_summary:null;
    const summarySources=new Map();
    if(summary){
      summary.forEach((item,index)=>groupFor(item.key.split(/[_./-]/u)[0]).summary.push({item,index}));
      rows.forEach((citation,index)=>{
        const row=citation.summary_row;
        if(!Number.isSafeInteger(row)||row<0||row>=summary.length||citation.verified_clause||!noteSource(citation))return;
        if(!summarySources.has(row))summarySources.set(row,[]);
        summarySources.get(row).push(index);
        groupedIndices.add(index);
      });
    }
    for(const clause of verified){
      if(!Array.isArray(clause.citation_indices)||!clause.citation_indices.length||
         !clause.citation_indices.every(i=>Number.isSafeInteger(i)&&noteSource(rows[i])&&rows[i].verified_clause?.id===clause.id))continue;
      groupFor(clause.group).more.push(clause);
      for(const index of clause.citation_indices)groupedIndices.add(index);
    }
    return h('section',{className:'qx-dossier-ledger qx-contract-reply'+(note?' qx-review-note':''),'data-qx-ui':true,'aria-label':note?'合同审查意见依据':'开庭提纲判断依据'},
      h('h3',null,note?(singleView?singleView+'审查意见':'合同审查意见'):'开庭提纲 · 判断依据'),
      note&&Array.isArray(receipt.warnings)&&receipt.warnings.map((warning,index)=>
        typeof warning==='string'&&h('p',{key:index,className:'qx-review-content'},warning)),
      note&&!summary&&receipt.content&&h('p',{className:'qx-review-content'},receipt.content),
      Array.from(groups,([group,{summary:entries,more}])=>h('section',{key:group,'aria-label':clauseLabels.get(group)||group},
        h('h4',null,clauseLabels.get(group)||group),
        entries.map(({item,index})=>h('div',{key:index,className:'qx-clause-summary','data-summary-row':index},h('p',{className:'qx-review-content'},item.value),
          h('blockquote',{className:'qx-review-quote'},item.paragraph_id+'　'+item.quote),
          summarySources.has(index)&&h('ol',null,summarySources.get(index).map(i=>citationRow(rows[i],i,item.quote))))),
        more.length>0&&h('details',{className:'qx-verified-more','data-clause-group':group},
          h('summary',null,'更多已核实条款（'+more.length+'）'),
          more.map(clause=>h('div',{key:clause.id,className:'qx-clause-extra'},h('p',{className:'qx-review-content'},clause.claim),
            h('ol',null,clause.citation_indices.map(index=>citationRow(rows[index],index)))))))),
      note&&h('button',{type:'button',className:'qx-review-open',onClick:exportWord,disabled:exporting},exporting?'正在导出…':'导出 Word'),
      note&&exportNotice&&h('p',{role:'status'},exportNotice),
      h('ol',null,rows.map((item,row)=>groupedIndices.has(row)?null:citationRow(item,row))),
      !note&&excerpt,
      error&&h('p',{ref:section,role:'alert',tabIndex:-1},error,' ',h('button',{type:'button',onClick:back},returnLabel)));
  }
  function MessageSourceReply({sessionId, messageSeq, text, materials, children}) {
    const body=React.useRef(null), section=React.useRef(null), trigger=React.useRef(null), ticket=React.useRef(0);
    const [source,setSource]=React.useState(null),[error,setError]=React.useState('');
    const [links,setLinks]=React.useState([]);
    // The native Markdown renderer owns the nodes. Enhance only locator code spans in completed replies.
    React.useLayoutEffect(()=>{
      const root=body.current, marked=new Set();
      function mark() {
        const unique=new Map();
        for(const {el,location,label,citationContext} of qxReplyCitations(root,materials)){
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
    },[sessionId,messageSeq,text,materials]);
    React.useLayoutEffect(()=>{
      if(source||error){section.current?.focus({preventScroll:true});section.current?.scrollIntoView({block:'start'});}
    },[source,error]);
    function openInline(event) {
      if(event.type==='keydown'&&!['Enter',' '].includes(event.key))return;
      const el=event.target.closest?.('code[data-qx-source-label]');
      if(!el||!body.current?.contains(el))return;
      event.preventDefault();event.stopPropagation();
      const citation=qxReplyCitations(body.current,materials).find(item=>item.el===el);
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
  .qx-dossier-ledger{color:var(--qx-ui-text);font:var(--dsh-content-font-size,14px)/1.65 var(--qx-ui-font);overflow-wrap:anywhere;min-width:0}
  .qx-dossier-ledger h3{font-size:1em;margin:8px 0}.qx-dossier-ledger ol{list-style:none;padding:0;margin:0}
  .qx-dossier-ledger li{padding:8px 0;border-top:1px solid var(--qx-ui-border)}
  .qx-dossier-ledger p{margin:2px 0}.qx-dossier-ledger .qx-reply-sources{margin:4px 0;justify-content:space-between}
  .qx-dossier-quote,.qx-dossier-note,.qx-dossier-ledger .qx-reply-sources>span{font-size:13px;color:var(--qx-ui-muted)}
  .qx-dossier-unverified{color:var(--qx-ui-text);text-decoration:underline dotted;text-underline-offset:3px}
  [data-document-preview] div:has(> [data-slot="sidebar.right.tab.document.actions"] .qx-compare-preview.qx-compare-open){flex-wrap:wrap;height:auto;min-height:38px;align-items:flex-start}
  .qx-compare-preview.qx-compare-open{flex-basis:100%;width:100%}.qx-compare-preview>button{white-space:nowrap}.qx-compare-preview:not(.qx-compare-open){flex:none;margin-bottom:0}
  .qx-compare,.qx-contract-reply {
    --qx-ink:var(--qx-ui-text);
    --qx-paper:var(--qx-ui-bg);
    --qx-line:var(--qx-ui-border);
    --qx-subtle:var(--qx-ui-muted);
    --qx-blue:var(--qx-ui-link);
    --qx-tint:var(--qx-ui-selected);
    --qx-row:var(--qx-ui-subtle);
  }
  .qx-compare {
    --qx-delete:var(--qx-ui-danger);--qx-insert:var(--qx-ui-success);min-width:0;margin:0 0 8px;color:var(--qx-ink);
    font:13px/1.6 var(--qx-ui-font);font-variant-numeric:tabular-nums;
  }
  .qx-compare * {box-sizing:border-box}
  section.qx-compare :is(button,select,input),.qx-reply-sources button,.qx-source-header button {
    max-width:100%;min-height:34px;padding:5px 10px;border:1px solid var(--qx-line);border-radius:8px;
    background:var(--qx-paper);color:var(--qx-ink);font:inherit;
  }
  .qx-compare button,.qx-reply-sources button,.qx-source-header button {cursor:pointer}
  .qx-compare button:disabled {opacity:.5;cursor:default}
  section.qx-compare>button,.qx-compare .qx-compare-primary,.qx-reply-sources button {
    background:var(--qx-tint);color:var(--qx-blue);border-color:transparent;font-weight:600;
  }
  .qx-compare .qx-compare-filters button[aria-pressed=true],.qx-compare>button[aria-expanded=true],.qx-reply-sources button[aria-pressed=true] {
    background:var(--qx-ui-primary);color:var(--qx-ui-on-primary);border-color:transparent;
  }
  .qx-compare.qx-compare-open :focus-visible,section.qx-compare>button:focus-visible,.qx-reply-sources button:focus-visible,.qx-source-header button:focus-visible,.qx-contract-reply code[role=button]:focus-visible {
    outline:2px solid var(--qx-ui-focus);outline-offset:2px;
  }
  .qx-reply-sources {display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:10px 0 4px}
  .qx-reply-sources strong {font-size:13px;color:var(--qx-subtle)}
  .qx-reply-sources button,.qx-source-header button {min-height:36px;padding:6px 11px;font-size:13px;line-height:1.45;overflow-wrap:anywhere;scroll-margin-block:16px}
  ::highlight(qx-contract-quote) {background-color:var(--qx-ui-highlight);color:var(--qx-ui-text)}
  .qx-ocr-row-marker {pointer-events:none;outline:2px solid var(--qx-ui-focus);z-index:1}
  .qx-contract-reply code[data-qx-source-label] {
    display:inline-block;white-space:nowrap;scroll-margin-block-start:16px;font-size:0!important;
    cursor:pointer;color:var(--qx-blue);background:none;padding:0;border-radius:3px;
  }
  .qx-contract-reply code[data-qx-source-label]>* {display:none!important}
  .qx-contract-reply code[data-qx-source-label]::after {
    content:attr(data-qx-source-label);font:550 13px/1.6 var(--qx-ui-font);
    text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px;
  }
  .qx-compare-body {
    container:qx-compare / inline-size;min-width:0;max-height:64vh;overflow:auto;margin-top:8px;
    padding:12px 0 0;border-top:1px solid var(--qx-line);background:var(--qx-paper);
  }
  .qx-compare-body,.qx-compare-results {scrollbar-color:var(--qx-ui-scrollbar) transparent}
  .qx-compare p {margin:6px 0;overflow-wrap:anywhere}
  .qx-compare h2,.qx-compare h3 {font-weight:650;line-height:1.45;margin:0;letter-spacing:-.015em}
  .qx-compare h2 {font-size:calc(18px + var(--dsh-content-font-delta,0px))}
  .qx-compare h3 {font-size:calc(15px + var(--dsh-content-font-delta,0px))}
  .qx-compare-heading,.qx-compare-toolbar,.qx-compare-filters,.qx-compare-navigation,.qx-compare-reading-footer,.qx-compare-file-actions {
    display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  }
  .qx-compare-heading,.qx-compare-toolbar,.qx-compare-reading-footer {justify-content:space-between}
  .qx-compare-heading {margin-bottom:8px}
  .qx-compare-pickers,.qx-compare-versions,.qx-compare-document-heads {display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  .qx-compare-pickers {gap:14px;margin:12px 0}
  .qx-compare-pickers[hidden] {display:none}
  .qx-compare-picker {min-width:0}
  .qx-compare-picker label {display:grid;gap:6px;font-weight:550}
  .qx-compare select {width:100%}
  .qx-compare-file-actions {margin:10px 0}
  .qx-compare-toolbar {gap:10px;margin-top:16px}
  .qx-compare-filters {gap:3px;padding:3px;border-radius:10px;background:var(--qx-row)}
  .qx-compare .qx-compare-filters button {padding:4px 8px;border-color:transparent;background:transparent}
  .qx-compare-navigation>span:first-child,.qx-compare-document-heads p,.qx-compare .qx-compare-muted {color:var(--qx-subtle);font-size:12px}
  .qx-compare-documents {border:1px solid var(--qx-line);border-radius:11px;overflow:hidden;margin-top:10px}
  .qx-compare-document-heads {background:var(--qx-row)}
  .qx-compare-document-heads>div {padding:10px 16px;min-width:0;border-bottom:1px solid var(--qx-line)}
  .qx-compare-document-heads>div+div,.qx-compare-cell+.qx-compare-cell {border-inline-start:1px solid var(--qx-line)}
  .qx-compare-document-heads p {margin:2px 0 0}
  .qx-compare-results {max-height:48vh;overflow:auto}
  .qx-compare-results:focus-visible {outline-offset:-2px}
  .qx-compare-versions {margin:0;padding:0;gap:0}
  .qx-compare-cell {min-width:0;padding:12px 16px}
  .qx-compare-unchanged .qx-compare-cell {padding-block:8px}
  .qx-compare-versions+.qx-compare-change,.qx-compare-change+.qx-compare-unchanged {border-block-start:1px solid var(--qx-line)}
  .qx-compare-current {outline:1px solid var(--qx-blue);outline-offset:-1px;background:color-mix(in srgb,var(--qx-blue) 3%,var(--qx-paper))}
  .qx-compare-anchor {display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:6px;color:var(--qx-subtle)}
  .qx-compare .qx-compare-anchor button {min-height:28px;padding:2px 7px;color:var(--qx-blue);font-size:12px}
  .qx-compare-text,.qx-compare-source mark,.qx-compare-source>p {white-space:pre-wrap;overflow-wrap:anywhere}
  .qx-compare-text {font-size:calc(15px + var(--dsh-content-font-delta,0px));line-height:1.8}
  .qx-compare :is(del,ins) {text-decoration-thickness:1px}
  .qx-compare del {background:var(--qx-ui-danger-bg);color:var(--qx-delete);text-decoration-line:line-through}
  .qx-compare ins {background:var(--qx-ui-success-bg);color:var(--qx-insert);text-decoration-line:underline;text-underline-offset:3px}
  .qx-compare-facets,.qx-compare-detail-note {font-size:12px;color:var(--qx-subtle)}
  .qx-compare-facets {display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}
  .qx-compare-detail-note {grid-column:1/-1;padding:0 16px}
  .qx-compare-reading-footer {position:sticky;bottom:0;z-index:1;background:var(--qx-paper);border-top:1px solid var(--qx-line);padding:8px 0;gap:8px 12px}
  .qx-compare-reading-footer p {flex:1;min-width:min(200px,100%);font-size:12px}
  .qx-compare-ai-action {display:flex;align-items:center;gap:10px;max-width:min(390px,100%)}
  .qx-compare-ai-action p {min-width:0;margin:0}
  .qx-compare-ai-action button {flex-shrink:0}
  .qx-compare .qx-compare-error {color:var(--qx-delete)}
  .qx-compare ::selection {background:var(--qx-ui-selection);color:var(--qx-ui-text)}
  @container qx-compare (max-width:490px) {
    .qx-compare-pickers,.qx-compare-versions {grid-template-columns:1fr}
    .qx-compare-navigation>span:first-child {display:none}
    .qx-compare-reading-footer {position:static}
    .qx-compare-cell,.qx-compare-document-heads>div {padding:8px 10px}
    .qx-compare-cell+.qx-compare-cell {border-inline-start:0;border-top:1px dashed var(--qx-line)}
    .qx-compare-cell::before {content:attr(data-side);display:block;font-size:12px;font-weight:600;color:var(--qx-subtle)}
  }
  @media(hover:hover) {
    section.qx-compare button:hover:enabled,.qx-reply-sources button:hover,.qx-contract-reply code[data-qx-source-label]:hover {
      background:color-mix(in srgb,var(--qx-blue) 13%,var(--qx-paper));color:var(--qx-blue);
    }
    .qx-compare .qx-compare-filters button[aria-pressed=true]:hover,section.qx-compare>button[aria-expanded=true]:hover,.qx-reply-sources button[aria-pressed=true]:hover {
      background:var(--qx-ui-primary);color:var(--qx-ui-on-primary);
    }
  }
  @media(pointer:coarse) {
    section.qx-compare :is(button,select),.qx-compare .qx-compare-anchor button,.qx-reply-sources button,.qx-source-header button {min-height:44px}
  }
  @media(prefers-reduced-motion:no-preference) {
    .qx-compare button,.qx-reply-sources button,.qx-contract-reply code[data-qx-source-label] {transition:background-color 140ms ease-out,color 140ms ease-out}
    .qx-compare-body {animation:qx-compare-open 160ms cubic-bezier(.2,.75,.25,1)}
    @keyframes qx-compare-open {from{opacity:.65;transform:translateY(-3px)}to{opacity:1;transform:translateY(0)}}
  }

  .qx-review-note,.qx-source-reading {
    --qx-mark:var(--qx-ui-highlight);
    color:var(--qx-ink);
    font-family:var(--qx-ui-font);
    font-variant-numeric:tabular-nums;
    overflow-wrap:anywhere;
  }
  .qx-review-note {
    margin:12px 0;padding:15px 18px 13px;border:1px solid var(--qx-line);border-radius:14px;
    background:var(--qx-paper);box-sizing:border-box;min-width:0;
  }
  .qx-review-note>h3,.qx-source-reading .qx-source-header h3 {
    color:var(--qx-ink);font-size:calc(15px + var(--dsh-content-font-delta,0px));
    line-height:1.45;font-weight:650;margin:0;letter-spacing:-.015em;
  }
  .qx-review-note .qx-review-content {font-size:var(--dsh-content-font-size,14px);line-height:1.75;margin:5px 0 0;white-space:pre-wrap}
  .qx-review-note h4{margin:12px 0 4px;font-size:1em}
  .qx-verified-more{margin:6px 0 12px}.qx-verified-more summary{cursor:pointer;color:var(--qx-ui-text);width:fit-content}
  .qx-verified-more .qx-clause-extra{margin:8px 0 12px;padding-inline-start:12px;border-inline-start:2px solid var(--qx-ui-border)}
  .qx-review-note>ol {margin-top:12px}
  .qx-review-note>ol>li {padding:10px 0 0;border-color:var(--qx-line)}
  .qx-review-note>ol>li+li {margin-top:10px}
  .qx-review-note .qx-review-quote {
    margin:0 0 8px;padding:0;border:0;color:var(--qx-subtle);font:inherit;line-height:1.65;white-space:pre-wrap;
  }
  .qx-review-note .qx-reply-sources {gap:6px 14px;margin:0;justify-content:space-between}
  .qx-review-note .qx-review-file,.qx-source-reading .qx-source-file {
    display:flex;align-items:center;gap:7px;color:var(--qx-subtle);font:inherit;font-size:12px;line-height:1.5;min-width:0;
  }
  .qx-review-file>span {min-width:0}
  .qx-review-file small {border-inline-start:1px solid var(--qx-line);padding-inline-start:7px;white-space:nowrap;font:inherit}
  :is(.qx-review-note,.qx-source-reading) svg {flex:none}
  .qx-review-note .qx-review-open,.qx-source-reading .qx-source-header button,.qx-review-note [role=alert] button {
    display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:34px;max-width:100%;
    padding:5px 10px;border:1px solid transparent;border-radius:8px;background:var(--qx-tint);color:var(--qx-blue);
    font:600 13px/1.5 var(--qx-ui-font);cursor:pointer;scroll-margin-block:14px;
  }
  .qx-review-note .qx-review-open[aria-expanded=true] svg,.qx-source-reading details[open]>summary svg {transform:rotate(90deg)}
  .qx-review-note .qx-review-open[aria-busy=true] {cursor:progress}
  .qx-source-reading .qx-source-header button,.qx-review-note [role=alert] button {background:transparent}
  .qx-source-reading {
    box-sizing:border-box;min-width:0;max-width:100%;margin:14px 0 0;padding:14px 0 0;
    border:0;border-top:1px solid var(--qx-line);scroll-margin-block:16px;
  }
  .qx-source-reading .qx-source-header {display:flex;align-items:center;justify-content:space-between;gap:4px 12px;flex-wrap:wrap}
  .qx-source-reading .qx-source-header h3 {font-size:calc(14px + var(--dsh-content-font-delta,0px))}
  .qx-source-reading .qx-source-file {margin:3px 0 8px}
  .qx-source-reading .qx-source-passage {
    margin:8px 0 4px;padding:12px 14px;background:var(--qx-row);border:0;border-radius:9px;
    font-size:calc(16px + var(--dsh-content-font-delta,0px));line-height:1.8;
  }
  .qx-source-reading mark {
    display:inline;background:var(--qx-mark);color:var(--qx-ink);padding:.06em .18em;border-radius:3px;
    box-decoration-break:clone;-webkit-box-decoration-break:clone;white-space:pre-wrap;
  }
  .qx-source-reading details {margin:6px 0 0}
  .qx-source-reading summary {
    display:flex;align-items:center;gap:5px;cursor:pointer;list-style:none;width:fit-content;
    max-width:100%;min-height:34px;color:var(--qx-subtle);font-size:13px;font-weight:550;border-radius:4px;
  }
  .qx-source-reading summary::-webkit-details-marker {display:none}
  .qx-source-context {margin:6px 0 12px;max-width:72ch;font-size:var(--dsh-content-font-size,14px);line-height:1.8}
  .qx-source-context p {margin:3px 0;white-space:pre-wrap}
  .qx-source-metadata {
    display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 14px;margin:0;
    padding-top:10px;border-top:1px solid var(--qx-line);color:var(--qx-subtle);font-size:12px;line-height:1.65;
  }
  .qx-source-metadata dt,.qx-source-metadata dd {margin:0}
  .qx-source-hash {font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace)}
  .qx-review-note [role=alert] {margin:12px 0 0;color:var(--qx-ui-danger)}
  :is(.qx-review-note,.qx-source-reading) :is(button,summary):focus-visible,.qx-source-reading:focus-visible {
    outline:2px solid var(--qx-ui-focus);outline-offset:2px;
  }
  .qx-source-reading:focus:not(:focus-visible) {outline:0}
  :is(.qx-review-note,.qx-source-reading) ::selection {background:var(--qx-ui-selection);color:var(--qx-ui-text)}
  @media(hover:hover) {
    .qx-review-note .qx-review-open:hover,.qx-source-reading .qx-source-header button:hover,.qx-review-note [role=alert] button:hover {background:color-mix(in srgb,var(--qx-blue) 14%,var(--qx-paper))}
    .qx-source-reading summary:hover {color:var(--qx-blue)}
  }
  @media(pointer:coarse) {
    .qx-review-note .qx-review-open,.qx-source-reading .qx-source-header button,.qx-source-reading summary {min-height:44px}
  }
  @media(prefers-reduced-motion:no-preference) {
    .qx-review-note .qx-review-open,.qx-source-reading .qx-source-header button {transition:background-color 120ms,transform 120ms}
    .qx-review-note .qx-review-open:active,.qx-source-reading .qx-source-header button:active {transform:scale(.98)}
    .qx-review-open svg,.qx-source-reading summary svg {transition:transform 160ms ease-out}
    .qx-source-reading,.qx-source-reading details[open]>.qx-source-details {animation:qx-source-reveal 180ms cubic-bezier(.2,.75,.25,1)}
    @keyframes qx-source-reveal {from{opacity:.55;transform:translateY(-4px)}to{opacity:1;transform:none}}
  }
  @media(max-width:620px) {.qx-review-note{padding:12px}.qx-source-metadata{column-gap:8px}}
  @media(forced-colors:active) {
    .qx-review-note .qx-review-open,.qx-source-reading .qx-source-header button{color:ButtonText;border-color:ButtonText}
    .qx-source-reading mark{color:MarkText;background:Mark}
  }
  `;document.head.append(style);
  return()=>{controller.abort();state.dispose();if(window.qxComparisonPanel===Panel)delete window.qxComparisonPanel;if(window.qxDossierCard===SourceCard)delete window.qxDossierCard;if(window.qxCaseSources===CaseSources)delete window.qxCaseSources;if(window.qxContractSourceReply===MessageSourceReply)delete window.qxContractSourceReply;window.qxContractPreview.cancel?.();disposeCards.forEach(stop=>stop());dispose();style.remove();};
};
