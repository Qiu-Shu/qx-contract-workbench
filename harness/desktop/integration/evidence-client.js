/* Read-only projection over the resident session. This feature never retrieves sources itself. */
window.qxCreateEvidenceAutoOpen=function(options){
  return {update(sessionId,count){
    if(!count||options.current()!==sessionId||options.handled.has(sessionId))return;
    // Consume the first opportunity even when another resource owns the user's attention.
    options.handled.add(sessionId);
    const kind=options.activeKind();
    // A fresh dock has no tab. A collapsed dock with a tab has already been used.
    if(options.narrow()||(!options.expanded()&&kind)||(kind&&kind!=='guide'&&kind!=='qx-evidence')||options.occupied?.(sessionId))return;
    options.preserveFocus(()=>options.open(sessionId));
  }};
};

function qxEvidenceQuotedText(text){
  const matches=[...new Set([...String(text).matchAll(/“([^”\n]+)”|「([^」\n]+)」|"([^"\n]+)"/g)].map(match=>match[1]??match[2]??match[3]))];
  return matches.length===1?matches[0]:'';
}
window.qxEvidenceExactQuote=function(text,source){
  if(source.status!=='read-text'||!source.text)return '';
  const quote=qxEvidenceQuotedText(text),at=source.text.indexOf(quote);
  return quote&&at>=0&&source.text.indexOf(quote,at+1)<0?quote:'';
};

window.qxReadEvidenceDocument=async function(source,{fetch,current,signal}){
  const match=/^KB:([0-9a-f-]{36}):(\d+):([0-9a-f]{12}):([0-9a-f]{16})$/.exec(source.reference||'');
  if(source.recorded!==true||!(source.lawReceipt&&/^LAW:[0-9a-f]{64}$/.test(source.reference)||
     source.type==='document'&&match&&source.documentId===match[1]&&source.sha256?.slice(0,12)===match[3]))throw Error('引用信息不完整，请重新检索资料。');
  if(current()!==source.sessionId)throw Error('对话已切换，请回原对话核对。');
  const historical=Number.isSafeInteger(source.answerSeq)&&source.status==='read-text';
  if(source.lawReceipt&&!historical)throw Error('请选择已保存回答中的法规引用。');
  const path=historical?'answer-evidence?sessionId='+encodeURIComponent(source.sessionId)+'&messageSeq='+source.answerSeq+'&':'citation?';
  const response=await fetch('/api/qx-knowledge/'+path+(source.lawReceipt?'':'preview=row&')+'reference='+encodeURIComponent(source.reference),{credentials:'same-origin',headers:{'x-qx-knowledge':'1','x-qx-session':source.sessionId},signal});
  if(!response.headers.get('content-type')?.includes('application/json'))throw Error('资料服务暂不可用，请稍后重试。');
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'原文核对未完成，请重新检索资料。');
  if(current()!==source.sessionId||signal?.aborted)throw Error('对话已切换，请回原对话核对。');
  if(source.lawReceipt){
    if(data.state!=='historical_read'||data.text!==source.text)throw Error('历史法规内容与读取收据不一致。');
    return data;
  }
  if(historical&&(data.historical!==true||data.text!==source.text))throw Error('历史资料内容与读取收据不一致。');
  if(data.citation!==source.reference||data.document_id!==source.documentId||data.sha256!==source.sha256||data.ordinal!==Number(match[2])||typeof data.text!=='string')throw Error('资料版本与引用不一致，请重新检索。');
  return data;
};

window.qxReadEvidenceMaterial=async function(source,{fetch,current,signal}){
  const material=source.material;
  if(!source.recorded||!Number.isSafeInteger(source.asOfSeq)||!material?.location||!material.citationContext)throw Error('材料标注不完整。');
  if(current()!==source.sessionId)throw Error('对话已切换。');
  const response=await fetch('/api/qx-compare/message-source',{method:'POST',credentials:'same-origin',signal,
    headers:{'content-type':'application/json','x-qx-compare':'1'},body:JSON.stringify({sessionId:source.sessionId,
      messageSeq:source.asOfSeq,location:material.location,citationContext:material.citationContext})});
  if(!response.headers.get('content-type')?.includes('application/json'))throw Error('材料核对服务暂不可用。');
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'当前案件材料无法核对。');
  if(current()!==source.sessionId||signal?.aborted)throw Error('对话已切换。');
  if(data.reference?.sha256!==source.sha256||data.reference?.location!==material.location||data.text!==source.text||
    (material.version!=null&&data.reference.version!==material.version)||
    (data.reference.revision_mode!=null&&material.revisionMode!=null&&data.reference.revision_mode!==material.revisionMode))throw Error('材料内容或版本与读取记录不一致。');
  return data;
};

// Each answer owns the source view captured at its settlement. Keep a later read available as a separate record.
window.qxEvidenceRows=function(model,messages,scope,citations){
  const rows=[],latestCitation=new Map();
  for(const message of messages){
    for(const source of citations(model,message)){
      rows.push({key:JSON.stringify([source.id,message.seq]),source:{...source,asOfSeq:message.seq,answerSeq:message.seq},message});
      const id=source.baseId||source.id;
      latestCitation.set(id,Math.max(latestCitation.get(id)??-1,source.latestSeq??-1));
    }
  }
  for(const source of model.sources){
    if(scope!=='all'&&String(source.turn)!==String(scope))continue;
    if((latestCitation.get(source.id)??-1)>=source.latestSeq)continue;
    rows.push({key:JSON.stringify([source.id,null]),source});
  }
  return rows;
};

window.qxEvidenceKeyboardMove=function(event,sender){
  const doc=sender?.ownerDocument;
  const activation=event.type==='keydown'?event.key==='Enter'&&!event.repeat:event.detail===0&&event.button===0;
  if(!doc||doc.activeElement!==sender||!activation||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
  return (target,replacement)=>{
    const focused=doc.activeElement;
    if(!target?.isConnected)return false;
    if(focused!==sender&&focused!==replacement&&focused!==target.closest?.('[data-dockkit-pane],[data-dockkit-float]')){
      if(focused!==doc.body||sender.isConnected&&sender.getClientRects().length&&!sender.closest('[hidden],[inert]'))return false;
    }
    target.focus({preventScroll:true});
    return doc.activeElement===target;
  };
};

window.qxRevealEvidenceAnswer=async function(message,{findNode,loadThrough,active,frame,hidePane}){
  if(!active())return false;
  if(!findNode()?.isConnected)await loadThrough(message.seq);
  if(!active())return false;
  hidePane();
  await frame();
  if(!active())return false;
  const node=findNode();
  if(!node?.isConnected)return false;
  // The host keeps collapsed process rows searchable and owns their expansion.
  for(let ancestor=node;ancestor;ancestor=ancestor.parentElement){
    if(ancestor.matches('[hidden="until-found"]'))ancestor.dispatchEvent(new Event('beforematch'));
    if(ancestor.tagName==='DETAILS'&&!ancestor.open)ancestor.open=true;
  }
  await frame();
  if(!active()||!node.isConnected||!node.getClientRects().length||node.closest('[hidden],[inert]'))return false;
  node.scrollIntoView({block:'center',inline:'nearest'});
  node.focus({preventScroll:true});
  return true;
};

window.qxCreateEvidenceHub=function(ctx,model,onUpdate=()=>{}){
  const stores=new Map();let closed=false,suspended=false,active=ctx.sidebarRight.mounted.getSnapshot();
  function store(id){
    if(stores.has(id))return stores.get(id);
    const listeners=new Set();
    const record={id,source:null,stop:null,entries:null,hasMore:null,raw:null,checks:new Map(),
      snapshot:{model:model.build({sessionId:id,entries:[],hasMore:false}),phase:'loading'},
      getSnapshot:()=>record.snapshot,
      subscribe(fn){listeners.add(fn);bind(record);return()=>{listeners.delete(fn);releaseUnused(record)}},
      listeners};
    stores.set(id,record);return record;
  }
  function publish(record,phase,data){
    record.snapshot={model:data,phase};
    for(const fn of [...record.listeners])fn();
    onUpdate(record.id,data);
  }
  function project(record){
    const raw=record.raw;if(!raw)return;
    const authorizedLawTurns=new Set([...record.checks].filter(([,check])=>check.allowed).map(([turn])=>turn));
    const hiddenLawTurns=new Set();
    const sources=raw.sources.filter(s=>{
      if(!(s.lawReceipt||s.lawSearch)||authorizedLawTurns.has(s.turn))return true;
      hiddenLawTurns.add(s.turn);return false;
    });
    publish(record,'ready',{...raw,sources,hiddenLawTurns,authorizedLawTurns});
  }
  function forget(record){
    for(const item of record.checks.values())item.controller.abort();
    record.checks.clear();
  }
  function verify(record){
    if(!record.raw||suspended||record.id!==active)return;
    for(const [turn,stamp] of record.lawStamps){
      if(!Number.isSafeInteger(turn)||record.checks.has(turn))continue;
      const item={controller:new AbortController(),allowed:false,stamp};record.checks.set(turn,item);
      (async()=>{
        try{
          const url='/api/qx-knowledge/law-turn-access?sessionId='+encodeURIComponent(record.id)+'&turn='+turn;
          const response=await window.fetch(url,{credentials:'same-origin',cache:'no-store',signal:item.controller.signal});
          const body=response.ok&&await response.json();
          if(record.checks.get(turn)!==item||!body||body.turn!==turn||body.allowed!==true)return;
          item.allowed=true;project(record);
        }catch{/* Keep this turn hidden until a fresh host check succeeds. */}
      })();
    }
  }
  function lawStamps(raw,entries){
    // A scope pin or saved answer can become available after the first read. Retry on durable milestones.
    const stamps=new Map();
    for(const s of raw.sources)if(s.lawReceipt||s.lawSearch)stamps.set(s.turn,(stamps.get(s.turn)||'')+'r'+s.latestSeq);
    let currentTurn;
    if(stamps.size)for(const {event:e} of entries){
      if(!e?.data)continue;
      if(e.type==='turn/start')currentTurn=e.data.turn;
      const turn=e.data.turn??currentTurn;
      if(!stamps.has(turn))continue;
      const m=e.data.message;
      const answered=e.type==='assistant/message'&&m?.content?.some(b=>b.type==='text')&&!m.content.some(b=>b.type==='tool-call');
      const notice=e.type==='user/message'&&e.data.source?.kind==='qx-knowledge-budget'&&e.data.source.form==='notice';
      if(answered||notice||e.type==='turn/end')stamps.set(turn,stamps.get(turn)+'e'+e.seq);
    }
    return stamps;
  }
  function reset(){
    for(const record of stores.values()){forget(record);if(record.raw){project(record);verify(record);}}
  }
  function recheck(id){
    const record=stores.get(id);
    if(record?.checks.size){forget(record);project(record);verify(record);}
  }
  const onBlur=()=>{suspended=true;reset();},onFocus=()=>{suspended=false;reset();};
  window.addEventListener?.('qx-knowledge-binding-changed',reset);
  window.addEventListener?.('blur',onBlur);window.addEventListener?.('focus',onFocus);
  function refresh(record){
    if(closed||!record.source)return;
    const raw=record.source.getSnapshot(),entries=(raw?.entries||[]).filter(item=>item.type==='event');
    if(record.entries&&record.hasMore===Boolean(raw?.hasMore)&&entries.length===record.entries.length&&entries.every((entry,i)=>entry===record.entries[i]))return;
    record.entries=entries;record.hasMore=Boolean(raw?.hasMore);
    record.raw=model.build({sessionId:record.id,entries,hasMore:record.hasMore});
    record.lawStamps=lawStamps(record.raw,entries);
    for(const [turn,item] of record.checks)if(record.lawStamps.get(turn)!==item.stamp){
      item.controller.abort();record.checks.delete(turn);
    }
    project(record);verify(record);
  }
  function releaseUnused(record){
    if(record.id===active||record.listeners.size)return;
    record.stop?.();record.stop=null;record.source=null;
    record.entries=null;record.raw=null;forget(record);
    record.snapshot={model:model.build({sessionId:record.id,entries:[],hasMore:false}),phase:'loading'};
  }
  function bind(record){
    if(closed)return;
    const source=ctx.sessions.binding(record.id)?.eventSource;
    if(source===record.source)return;
    record.stop?.();record.source=source;record.entries=null;record.stop=null;record.raw=null;forget(record);
    if(source){record.stop=source.subscribe(()=>refresh(record));refresh(record)}
    else publish(record,'loading',model.build({sessionId:record.id,entries:[],hasMore:false}));
  }
  function synchronize(){
    if(closed)return;
    const next=ctx.sidebarRight.mounted.getSnapshot();
    if(active!==next){active=next;reset();}
    if(active)bind(store(active));
    for(const record of stores.values()){
      if(record.id===active||record.listeners.size)bind(record);else releaseUnused(record);
    }
  }
  const stopMounted=ctx.sidebarRight.mounted.subscribe(synchronize),stopList=ctx.sessions.list.subscribe(synchronize);
  synchronize();
  return {store,recheck,dispose(){closed=true;stopMounted();stopList();
    window.removeEventListener?.('qx-knowledge-binding-changed',reset);
    window.removeEventListener?.('blur',onBlur);window.removeEventListener?.('focus',onFocus);
    for(const record of stores.values()){forget(record);record.stop?.();record.listeners.clear()}stores.clear()}};
};

window.qxInstallEvidence=function(ctx,React){
  const h=React.createElement,modelApi=window.qxEvidenceModel;
  if(!modelApi||!ctx.sidebarRightTabs||!ctx.sidebarRight?.mounted)return()=>{};
  const disposers=[],answerNodes=new Map(),kind='qx-evidence',provider='@qunxing/evidence';
  const labels={regulation:'法规',case:'案例',website:'网站',document:'材料'};
  const statuses={'search-summary':'检索摘要','read-text':'已读取正文',unresolved:'链接待核对',failed:'核对失败'};
  const current=()=>ctx.sidebarRight.mounted.getSnapshot();
  let auto,disposed=false;
  const citationCache=new WeakMap();
  function citations(data,message){
    if(data.hiddenLawTurns?.has(message.turn))return [];
    if(!citationCache.has(data))citationCache.set(data,new Map());
    const cache=citationCache.get(data);
    if(!cache.has(message))cache.set(message,modelApi.citationsForMessage(data,message));
    return cache.get(message);
  }
  const hub=window.qxCreateEvidenceHub(ctx,modelApi);
  disposers.push(()=>hub.dispose());
  const handled={has(id){if(this.local.has(id))return true;try{return window.sessionStorage.getItem('qx-evidence-seen:'+id)==='1'}catch{return false}},
    add(id){this.local.add(id);try{window.sessionStorage.setItem('qx-evidence-seen:'+id,'1')}catch{}},local:new Set()};
  let cancelMove,returnTo,browserVisit,keyboardDock,releaseDock;
  function clearKeyboard(){cancelMove?.();releaseDock?.();returnTo=null;browserVisit=null}
  disposers.push(clearKeyboard,ctx.sidebarRight.mounted.subscribe(clearKeyboard));
  function navigate(event,sender,sessionId,tabKind,action,{rowKey,answerKey,reading}={}){
    cancelMove?.();browserVisit=null;
    const move=event&&window.qxEvidenceKeyboardMove(event,sender);
    if(!move)releaseDock?.();
    if(tabKind===kind||!move)returnTo=move?{sessionId,sender,answerKey,tabs:new Set()}:null;
    action();
    const tab=ctx.sidebarRight.active();
    if(!move||tab?.kind!==tabKind)return;
    returnTo?.tabs.add(tab.id);
    if(reading)browserVisit={sessionId,browserTab:tab.id,...reading};
    focusOpened(sessionId,tab,sender,move,rowKey);
  }
  function watchKeyboardDock(dock,sessionId){
    if(keyboardDock===dock)return;
    releaseDock?.();keyboardDock=dock;
    const collapse=event=>{
      const button=event.target.closest?.('[data-sidebar-right-toggle]'),held=returnTo;
      if(!button||held?.sessionId!==sessionId||!held.tabs.has(ctx.sidebarRight.active()?.id)||
        !window.qxEvidenceKeyboardMove(event,button)||!ctx.sidebarRight.isExpanded())return;
      window.requestAnimationFrame(()=>{
        if(returnTo!==held||disposed||current()!==sessionId||ctx.sidebarRight.isExpanded()||document.activeElement!==document.body)return;
        returnTo=null;
        const origin=held.sender.isConnected?held.sender:answerNodes.get(held.answerKey);
        if(origin?.getClientRects().length&&!origin.closest('[hidden],[inert]'))origin.focus({preventScroll:true});
      });
    };
    const resume=event=>{
      const visit=browserVisit,header=event.target.closest?.('[role="tab"]');
      if(!visit||visit.sessionId!==sessionId||visit.browserTab!==ctx.sidebarRight.active()?.id||
        !header||header.querySelector('[data-sidebar-right-tab]')?.dataset.sidebarRightTab!==visit.evidenceTab)return;
      const move=window.qxEvidenceKeyboardMove(event,header);
      if(!move)return;
      // DockKit owns roving focus and activates the tab on Enter. Only follow a committed return.
      visit.resuming=true;
      window.requestAnimationFrame(()=>{
        if(disposed||browserVisit!==visit||current()!==sessionId)return;
        const tab=ctx.sidebarRight.active();
        if(tab?.id===visit.evidenceTab)focusOpened(sessionId,tab,header,move,visit.rowKey,true);
        else visit.resuming=false;
      });
    };
    dock.addEventListener('click',collapse,true);
    dock.addEventListener('keydown',resume,true);
    releaseDock=()=>{
      dock.removeEventListener('click',collapse,true);dock.removeEventListener('keydown',resume,true);
      releaseDock=null;keyboardDock=null;
    };
  }
  function focusOpened(sessionId,tab,sender,move,rowKey,returning=false){
    cancelMove?.();
    const dock=sender.ownerDocument.querySelector('[data-sidebar-right-session="'+CSS.escape(sessionId)+'"]');
    if(!dock)return;
    watchKeyboardDock(dock,sessionId);
    const surface='[data-sidebar-right-tab="'+CSS.escape(tab.id)+'"]';
    // The selected record changes synchronously. Its tab strip and React body commit separately.
    const observer=new MutationObserver(settle);
    const frame=window.requestAnimationFrame(settle);
    // Late data can still render, but should never relocate focus long after the gesture.
    const deadline=window.setTimeout(stop,1500);
    function leave(event){
      const next=event.relatedTarget;
      if(returning&&next?.matches('[role="tab"]')&&next.dataset.dockkitTab===tab.id&&dock.contains(next))return;
      if(next&&next!==sender.ownerDocument.body&&!next.matches('[data-dockkit-pane],[data-dockkit-float]'))stop();
    }
    function stop(){
      observer.disconnect();window.cancelAnimationFrame(frame);window.clearTimeout(deadline);
      sender.removeEventListener('blur',leave);cancelMove=undefined;
    }
    cancelMove=stop;
    function settle(){
      if(cancelMove!==stop)return;
      if(disposed||current()!==sessionId||ctx.sidebarRight.active()?.id!==tab.id){stop();return}
      const markers=[...dock.querySelectorAll(surface)];
      const activeTab=markers.map(marker=>marker.closest('[role="tab"][aria-selected="true"]')).find(Boolean);
      let target;
      if(tab.kind==='browser'){
        target=activeTab;
      }else{
        const panel=markers.map(marker=>marker.querySelector('.qx-evidence')).find(Boolean);
        if(rowKey){
          const card=[...(panel?.querySelectorAll('[data-evidence-row][data-selected]')||[])].find(row=>row.dataset.evidenceRow===rowKey);
          target=(returning&&card?.querySelector('[data-evidence-return]'))||card?.querySelector('.qx-evidence-detail > .qx-evidence-original')||
            card?.querySelector('.qx-evidence-source-actions :is(a[href],button:enabled)')||card?.querySelector('button');
        }else target=panel?.querySelector('[data-law-operation-heading]')||panel?.querySelector('select');
      }
      if(target){stop();move(target,returning?activeTab:undefined)}
    }
    sender.addEventListener('blur',leave);
    observer.observe(dock,{childList:true,subtree:true,attributes:true,attributeFilter:['data-selected','aria-selected']});
  }
  function open(sessionId,source,extra={},event,sender=event?.currentTarget){
    if(current()!==sessionId)return false;
    const params={...(source?{sourceId:source.id,turn:source.answerTurn??source.turn,asOfSeq:source.asOfSeq}:{}),...extra};
    navigate(event,sender,sessionId,kind,()=>ctx.sidebarRight.openTab(kind,{params}),
      {rowKey:source&&JSON.stringify([source.id,params.asOfSeq??null]),answerKey:params.messageId&&sessionId+'\0'+params.messageId+'\0'+params.asOfSeq});
    handled.add(sessionId);return true;
  }
  function preserveFocus(operation){
    const focused=document.activeElement,sessionId=current();operation();
    window.requestAnimationFrame(()=>{
      if(!disposed&&current()===sessionId&&focused?.isConnected&&document.activeElement===document.body&&focused!==document.body)focused.focus({preventScroll:true});
    });
  }
  disposers.push(ctx.sidebarRightTabs.register({id:provider,kind,title:()=> '依据',keepMounted:false,
    guide:[{id:'sources',order:25,title:()=> '依据',description:()=> '查看本对话的引用与原文'}]}));
  auto=window.qxCreateEvidenceAutoOpen({handled,current,narrow:()=>window.matchMedia('(max-width: 767px)').matches,
    expanded:()=>ctx.sidebarRight.isExpanded(),activeKind:()=>ctx.sidebarRight.active()?.kind,
    occupied:id=>ctx.sidebarRight.openTabs.getSnapshot().some(tab=>tab.sessionId===id&&tab.kind!=='guide'&&tab.kind!==kind),
    open:id=>open(id),preserveFocus});

  function referenceKind(reference){
    if(reference.startsWith('LAW:'))return '法规引用';
    if(reference.startsWith('CASE:'))return '案例引用';
    return '资料引用';
  }
  function receiptLinks(data,message){
    const links=new Map();
    let caseNumber=0;
    for(const source of citations(data,message)){
      if(!source.recorded||!source.reference||!(source.lawReceipt||source.caseReceipt||source.documentId))continue;
      const ref=source.reference;
      let label=referenceKind(ref),href;
      if(source.caseReceipt){
        label='案例 '+(++caseNumber)+' · '+source.title;
        href=source.url;
      }else{
        if(source.lawReceipt)label='《'+source.title.replace(/^《(.+)》$/,'$1')+'》'+(source.article||'');
        else{
          // The document title and locator text require a fresh access check in the evidence pane.
          const chunk=source.locators?.[0]?.chunk;
          if(Number.isSafeInteger(chunk))label+=' · 片段 '+(chunk+1);
        }
        const path=source.fixedReceipt?'answer-evidence?sessionId='+encodeURIComponent(data.sessionId)+'&messageSeq='+message.seq+'&':'citation?';
        href=window.location.origin+'/api/qx-knowledge/'+path+'reference='+encodeURIComponent(ref);
      }
      links.set(ref,{source,label:label.replace(/\s+/g,' ').trim(),href});
    }
    return links;
  }
  function receiptTarget(href){
    return href?.startsWith('/api/qx-knowledge/')?window.location.origin+href:href;
  }
  function markdownLabel(label){
    return label.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])).replace(/[\\[\]*_`~|]/g,'\\$&');
  }
  function lawTitle(source){
    return '《'+source.title.replace(/^《(.+)》$/,'$1')+'》'+(source.article||'');
  }
  const operationCache=new WeakMap();
  const mentionKey=m=>JSON.stringify([m.action,m.title,m.article,m.extra,m.outcome]);
  function operations(data,message){
    let cache=operationCache.get(data);
    if(!cache){cache=new Map();operationCache.set(data,cache)}
    if(cache.has(message))return cache.get(message);
    const byMention=new Map(),byHref=new Map();
    for(const mention of window.qxCitationLayout?.lawToolMentions?.(message.text)||[]){
      const key=mentionKey(mention);
      if(byMention.has(key)||mention.outcome==='failed')continue;
      const op=modelApi.lawOperationForMention?.(data,message,mention);
      if(!op)continue;
      const href=window.location.origin+'/#qx-law-operation-'+encodeURIComponent(data.sessionId)+'-'+message.seq+'-'+op.seq;
      byMention.set(key,href);byHref.set(href,op);
    }
    const result={byMention,byHref};cache.set(message,result);return result;
  }
  function linkedBlocks(blocks,sessionId,messageId){
    if(!Array.isArray(blocks)||!blocks.some(block=>block.kind==='text'&&/(?:KB|LAW|CASE):|qx_knowledge(?:\.|__)(?:search|read)_law/.test(block.text)))return blocks;
    const data=hub.store(sessionId).getSnapshot().model,message=data.messages.find(item=>item.id===messageId);
    const links=message?receiptLinks(data,message):new Map();
    return blocks.map(block=>{
      if(block.kind!=='text')return block;
      let text=block.text;
      for(const {reference,at,inLink,linkTarget,definition,markupStart,markupEnd} of modelApi.explicitReferences(block.text,true).reverse()){
        if(!reference||!window.qxCitationLayout.receiptIdentifier(reference))continue;
        const link=links.get(reference);
        const label=link&&(!inLink||link.href===receiptTarget(linkTarget))?link.label:referenceKind(reference)+'（待核对）';
        const escaped=markdownLabel(label);
        const replacement=link?.href&&!inLink?'['+escaped+']('+link.href+')':escaped;
        if(definition)text=text.slice(0,definition.start)+'['+definition.key+']'+text.slice(definition.end);
        text=text.slice(0,markupStart??at)+replacement+text.slice(markupEnd??at+reference.length);
      }
      for(const mention of (window.qxCitationLayout?.lawToolMentions?.(text)||[]).reverse()){
        const href=message&&operations(data,message).byMention.get(mentionKey(mention));
        const label=markdownLabel(mention.label||lawTitle(mention));
        const extra=mention.extra?'（'+markdownLabel(mention.extra)+'）':'';
        text=text.slice(0,mention.at)+(href?'['+label+']('+href+')':label)+extra+text.slice(mention.end);
      }
      return text===block.text?block:{...block,text};
    });
  }
  window.qxEvidenceLinkedBlocks=linkedBlocks;
  disposers.push(()=>{if(window.qxEvidenceLinkedBlocks===linkedBlocks)delete window.qxEvidenceLinkedBlocks});
  function materials(sessionId,messageId){
    if(!messageId||current()!==sessionId)return [];
    const data=hub.store(sessionId).getSnapshot().model,message=data.messages.find(item=>item.id===messageId);
    return message?citations(data,message).flatMap(source=>source.recorded&&source.materialCitations||[]):[];
  }
  window.qxEvidenceMaterials=materials;
  disposers.push(()=>{if(window.qxEvidenceMaterials===materials)delete window.qxEvidenceMaterials});

  function useEvidence(sessionId){
    const store=React.useMemo(()=>hub.store(sessionId),[sessionId]);
    return React.useSyncExternalStore(store.subscribe,store.getSnapshot);
  }
  function EvidenceObserver({session}){
    const sessionId=session.sessionId||session.id,{model}=useEvidence(sessionId);
    // mounted changes before the host adopts its sidebar store. Only act after React commits.
    React.useEffect(()=>{
      const dock=[...document.querySelectorAll('[data-sidebar-right-panel]')].find(el=>el.dataset.sidebarRightSession===sessionId);
      if(!dock)return;
      const observer=new MutationObserver(records=>{
        if(records.some(change=>change.oldValue!==null)&&!dock.hasAttribute('data-sidebar-right-open')){handled.add(sessionId);cancelMove?.()}
      });
      observer.observe(dock,{attributes:true,attributeFilter:['data-sidebar-right-open'],attributeOldValue:true});
      return()=>observer.disconnect();
    },[sessionId]);
    React.useEffect(()=>{auto.update(sessionId,model.messages.some(message=>citations(model,message).some(source=>source.recorded)))},[sessionId,model]);
    return null;
  }
  function SourceTitle(props){
    const sessionId=props.useSession(session=>session.sessionId||session.id),{model}=useEvidence(sessionId);
    return h('span',{className:'qx-evidence-tab-title'},'依据',model.sources.length>0&&h('span',{className:'qx-evidence-count'},model.sources.length));
  }
  function Panel(props){
    const sessionId=props.useSession(session=>session.sessionId||session.id),info=props.useTabInfo();
    return h(SessionPanel,{key:sessionId,sessionId,info,sessionState:props.useSession(session=>session.openState),sessionError:props.useSession(session=>session.openError)});
  }
  function SessionPanel({sessionId,info,sessionState,sessionError}){
    const {model,phase}=useEvidence(sessionId);
    React.useLayoutEffect(()=>{if(info.tab.visible)hub.recheck(sessionId);},[sessionId,info.tab.visible]);
    const [scope,setScope]=React.useState('latest'),[filter,setFilter]=React.useState('all'),[selected,setSelected]=React.useState('');
    const [citation,setCitation]=React.useState({});
    const [textLimits,setTextLimits]=React.useState({});
    const [notice,setNotice]=React.useState(''),[loading,setLoading]=React.useState(false),root=React.useRef(null),alive=React.useRef(true);
    const [documentReads,setDocumentReads]=React.useState({}),[reading,setReading]=React.useState(''),requests=React.useRef(new Set());
    React.useEffect(()=>{
      alive.current=true;
      const cancel=()=>{for(const request of requests.current)request.abort();requests.current.clear()};
      const clear=()=>{cancel();setDocumentReads({});setSelected('');setCitation({})};
      const stop=ctx.sidebarRight.mounted.subscribe(()=>{if(current()!==sessionId)clear()});
      window.addEventListener?.('qx-knowledge-binding-changed',clear);
      window.addEventListener?.('blur',clear);
      return()=>{alive.current=false;stop();cancel();window.removeEventListener?.('qx-knowledge-binding-changed',clear);window.removeEventListener?.('blur',clear)};
    },[sessionId]);
    React.useEffect(()=>{
      const visit=browserVisit;
      const params=visit?.resuming&&visit.sessionId===sessionId&&visit.evidenceTab===info.tab.id?visit.params:info.tab.navigation.params;
      if(visit?.resuming&&params===visit.params)visit.resuming=false;
      setNotice('');
      if(params?.sourceId){setSelected(JSON.stringify([params.sourceId,params.asOfSeq??null]));setScope(params.turn??'latest');setFilter('all');
        setCitation({quote:typeof params.quote==='string'?params.quote:'',context:typeof params.context==='string'?params.context:''})}
      else if(params?.turn!==undefined){setScope(params.turn);setSelected('');setFilter('all');setCitation({})}
    },[info.tab.navigation.revision,sessionId]);
    React.useEffect(()=>{
      if(!selected||!info.tab.visible)return;
      const card=[...(root.current?.querySelectorAll('[data-evidence-row]')||[])].find(node=>node.dataset.evidenceRow===selected);
      (card?.querySelector('mark')||card)?.scrollIntoView({block:'nearest'});
    },[selected,citation,info.tab.visible]);
    const turn=scope==='latest'?model.latestTurn:scope;
    const messages=model.messages.filter(message=>scope==='all'||String(message.turn)===String(turn));
    const rows=window.qxEvidenceRows(model,messages,turn,citations);
    const sources=rows.map(row=>row.source);
    const visible=rows.filter(row=>filter==='all'||row.source.type===filter);
    const turns=[...new Set([...model.sources,...model.messages].map(row=>row.turn))].sort((a,b)=>b-a);
    async function older(){
      if(current()!==sessionId||loading)return;
      setLoading(true);setNotice('');
      const binding=ctx.sessions.binding(sessionId);
      try{
        if(!binding)throw Error('对话未就绪。');
        const before=binding.eventSource.getSnapshot();
        await binding.session.loadOlder();
        const after=binding.eventSource.getSnapshot();
        if(after.hasMore&&after.entries[0]===before.entries[0])throw Error('较早来源暂未加载。');
      }catch{if(alive.current&&current()===sessionId)setNotice('较早来源暂未加载，请重试。')}
      finally{if(alive.current&&current()===sessionId)setLoading(false)}
    }
    async function readDocument(source,key){
      const controller=new AbortController();requests.current.add(controller);setReading(key);setNotice('');
      setDocumentReads(previous=>{
        if(!Object.hasOwn(previous,key))return previous;
        const next={...previous};delete next[key];return next;
      });
      try{
        const read=source.material?window.qxReadEvidenceMaterial:window.qxReadEvidenceDocument;
        const value=await read(source,{fetch:(...args)=>window.fetch(...args),current,signal:controller.signal});
        if(alive.current&&!controller.signal.aborted)setDocumentReads(previous=>({...previous,[key]:value}));
      }catch(error){if(alive.current&&!controller.signal.aborted)setNotice(error.message)}
      finally{requests.current.delete(controller);if(alive.current)setReading('')}
    }
    async function goBack(message){
      if(current()!==sessionId)return;
      const controller=new AbortController();requests.current.add(controller);
      const frame=()=>new Promise(resolve=>window.requestAnimationFrame(resolve));
      let hiding=false,switched=false;
      const stop=ctx.sidebarRight.mounted.subscribe(()=>{if(current()!==sessionId){switched=true;controller.abort()}});
      try{
        const ok=await window.qxRevealEvidenceAnswer(message,{
          findNode:()=>answerNodes.get(sessionId+'\0'+message.id+'\0'+message.seq),
          loadThrough:seq=>ctx.sessions.binding(sessionId)?.session.loadThrough(seq),
          active:()=>!disposed&&!switched&&current()===sessionId&&(hiding||!controller.signal.aborted),
          frame,hidePane:()=>{if(info.sidebar.fullscreen&&info.tab.visible){hiding=true;ctx.sidebarRight.hide(info.tab.id)}}
        });
        if(alive.current&&current()===sessionId)setNotice(ok?'':'此回答未能定位，请重新打开对话核对。');
      }catch{if(alive.current&&current()===sessionId)setNotice('无法载入对应回答，请重试。')}
      finally{stop();requests.current.delete(controller)}
    }
    function original(event,source,key,message){
      if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||!ctx.sidebarRightTabs.get('browser'))return;
      if(current()!==sessionId){event.preventDefault();return}
      event.preventDefault();navigate(event,event.currentTarget,sessionId,'browser',()=>info.tab.actions.openTab('browser',{params:{url:source.url}}),
        {reading:{evidenceTab:info.tab.id,rowKey:key,params:{sourceId:source.id,turn:message?.turn??source.turn,asOfSeq:source.asOfSeq,...citation}}});
    }
    function passage(text,quote,key,label){
      if(!text)return null;
      const limit=textLimits[key]||12000,at=quote?text.indexOf(quote):-1;
      const exact=at>=0&&text.indexOf(quote,at+1)<0,start=exact&&at>=limit?Math.max(0,at-1500):0;
      const end=Math.max(start+limit,exact?at+quote.length:0);
      return h(React.Fragment,null,
        h('div',{className:'qx-evidence-original',tabIndex:0,'aria-label':label},exact?
          [text.slice(start,at),h('mark',{key:'quote'},quote),text.slice(at+quote.length,end)]:text.slice(start,end)),
        (start>0||end<text.length)&&h('p',{className:'qx-evidence-hint'},start?'已定位到引文附近。':'正文较长，已先展示开头部分。',' ',
          h('button',{type:'button',className:'qx-evidence-new',onClick:()=>setTextLimits(previous=>({...previous,[key]:text.length}))},'显示全部已保存内容')));
    }
    function sourceRow({key,source,message}){
      const expanded=selected===key,checked=documentReads[key];
      const lookup=source;
      if(source.documentId&&!checked)source={...source,title:'当前工作资料',excerpt:'',text:'',citedQuotes:[],locators:[],sourceQuality:null};
      const law=expanded?modelApi.lawProvision(source,citation):null;
      const checkedLaw=expanded&&checked&&source.documentId?
        modelApi.lawProvision({...source,status:'read-text',text:checked.text,partial:true},citation):null;
      const lawFile=source.type==='document'&&(law||checkedLaw);
      const laterRead=checked&&lawFile&&(source.status!=='read-text'||source.text!==checked.text);
      const body=(!lawFile&&checked?.text)||source.text||source.excerpt||'';
      const canHighlight=Boolean(checked&&!lawFile||source.status==='read-text'&&source.text);
      const displayText=source.versionAmbiguous?'':law&&canHighlight?law.text:body;
      const quote=canHighlight&&(law?law.quote:citation.quote)||'';
      const showSavedText=law&&canHighlight&&body!==displayText;
      const status=law?.status==='failed'?'failed':source.status;
      const positions=(source.locators||[]).map(locator=>{
        if(/^(?:word\/document\.xml|page|image|xlsx|text):/.test(locator.label))
          return window.qxSourcePosition?.({...locator,location:locator.label})||'原文片段';
        return locator.label||[locator.article,window.qxSourcePosition?.(locator),locator.caseNo].filter(Boolean).join(' · ');
      }).filter(Boolean);
      return h('article',{key,className:'qx-evidence-source','data-source-id':source.id,'data-evidence-row':key,'data-selected':expanded||undefined},
        h('div',{className:'qx-evidence-source-meta'},h('span',null,labels[source.type]||'类型待核对'),h('span',{className:'qx-evidence-cited'},message?'回答引用':'工具查阅'),
          h('span',{className:'qx-evidence-status','data-status':status},(source.partial||source.truncated)&&status==='read-text'?'已读片段':statuses[status]||'链接待核对')),
        h('button',{type:'button',className:'qx-evidence-source-title','aria-expanded':expanded,onClick:()=>{setSelected(expanded?'':key);setCitation({});setNotice('');if(!expanded&&scope==='latest')setScope(message?.turn??source.turn)}},
          law?(law.title?'《'+law.title+'》':'法规名称待核对'):source.lawSearch?lawTitle(source):source.title||source.siteName||'未命名来源',
          law?.article&&h('span',{'data-law-location':''},' '+law.article+(law.paragraph||''))),
        h('p',{className:'qx-evidence-domain'},law&&!law.title&&source.title&&source.title!==source.siteName&&'来源标题 · '+source.title+' · ',
          source.siteName||'本对话材料',source.publishedAt&&h('span',null,' · '+source.publishedAt),
          (scope==='all'||message&&source.turn!==message.turn)&&h('span',null,' · 第 '+source.turn+' 轮取得')),
        !expanded&&source.type==='document'&&positions.length>0&&h('p',{className:'qx-evidence-location'},positions.join(' · ')),
        !expanded&&source.citedQuotes?.length>0?h('p',{className:'qx-evidence-excerpt'},'“'+source.citedQuotes.join('” · “')+'”'):
          !expanded&&source.excerpt&&h('p',{className:'qx-evidence-excerpt'},source.excerpt),
        expanded&&h('div',{className:'qx-evidence-detail'},
          law?law.note&&h('p',{className:'qx-evidence-hint'},law.note):
            checked&&!lawFile?h('p',{className:'qx-evidence-hint'},'已核对资料版本，以下为该引用的原文片段。'):
            source.status==='search-summary'&&h('p',{className:'qx-evidence-hint'},source.url?'当前保存的是检索摘要，请打开原网页核对正文。':'当前显示的是检索命中的资料片段。'),
          !law&&source.status==='unresolved'&&h('p',{className:'qx-evidence-hint'},source.recorded===false?'回答提供了这个链接，当前已加载记录中尚无对应的检索或读取结果。':'本次未取得可核对的正文，请打开来源检查。'),
          !law&&source.status==='read-text'&&h('p',{className:'qx-evidence-hint'},source.partial?'以下为本次读取的文档片段，并非完整文件。':source.truncated?'仅保存了部分正文；可打开原网页继续核对。':'以下为本次读取时保存的正文。'),
          (!law||lawFile)&&positions.length>0&&h('div',{className:'qx-evidence-locators'},positions.map((label,i)=>h('span',{key:i},label))),
          !law&&quote&&(body.indexOf(quote)<0||body.indexOf(quote)!==body.lastIndexOf(quote))&&h('p',{className:'qx-evidence-hint'},'引文在这份原文中未能唯一定位。'),
          passage(displayText,quote,key,canHighlight?(law?.article?'条款原文':'已保存原文'):'来源摘要'),
          checked?.row_preview?.mime==='image/png'&&Number.isSafeInteger(checked.row_preview.page)&&Number.isSafeInteger(checked.row_preview.row)&&
            h('figure',{className:'qx-evidence-provenance'},h('figcaption',null,'原件第 '+checked.row_preview.page+' 页 · 表格第 '+checked.row_preview.row+' 行'),
              h('img',{src:'data:image/png;base64,'+checked.row_preview.data,style:{maxWidth:'100%',height:'auto'},alt:'本次固定版本原件的表格行图像'})),
          checked&&lawFile&&h('p',{className:'qx-evidence-hint',role:'status'},laterRead?'本次打开后核对了资料版本和分段，以下为本次取得的原文。':'本次已核对资料版本和分段，与回答时的原文一致。'),
          laterRead&&checkedLaw?.title&&h('p',{className:'qx-evidence-location'},'《'+checkedLaw.title+'》',checkedLaw.article,checkedLaw.paragraph),
          laterRead&&checkedLaw?.note&&h('p',{className:'qx-evidence-hint'},checkedLaw.note),
          laterRead&&passage(checked.text,checkedLaw?.quote||'',key+'-checked','本次核对的资料原文'),
          source.sourceQuality&&(!source.restricted||checked)&&h('div',{className:'qx-evidence-hint'},
            h('p',null,source.sourceQuality.type_candidates?.map(t=>({draft_rule:'草案',historical_form:'历史模板',template:'模板',example_report:'项目报告',practice_guide:'实务参考',due_diligence_checklist:'尽调清单'}[t]||'资料类型待核对')).join(' · '),
              source.sourceQuality.allowed_use==='private_review'&&' · 仅限私下复核'),
            h('p',null,source.sourceQuality.use_notice),
            source.sourceQuality.page_coverage&&h('p',null,'PDF 入库覆盖（页） · 共 ',source.sourceQuality.page_coverage.total??'未知',
              ' · 提取到文字 ',source.sourceQuality.page_coverage.pages_with_text??'未知',' · 处理后无文字 ',
              source.sourceQuality.page_coverage.pages_seen_without_text??'未知',' · 尚未处理 ',source.sourceQuality.page_coverage.unparsed_pages??'未知'),
            source.sourceQuality.spreadsheet&&h('p',null,'索引中的公式单元格 ',source.sourceQuality.spreadsheet.indexed_formula_cells??'未知',
              ' · 有缓存值 ',source.sourceQuality.spreadsheet.indexed_formula_cells_with_cached_value??'未知',
              source.sourceQuality.spreadsheet.formulas_executed===false?' · 入库时未执行公式，缓存值需核对。':' · 计算状态待核。'),
            source.sourceQuality.article_reference_count>0&&h('p',null,'材料自引条文待核（'+source.sourceQuality.article_reference_count+'处）· ',
              source.sourceQuality.article_references.map(r=>[r.law,r.article].filter(Boolean).join(' ')).join('、')),
            source.sourceQuality.title_conflict_candidate&&h('p',null,'文件名与正文标题存在差异，需核对。'),
            source.sourceQuality.warning_count>0&&h('p',null,'解析记录含 '+source.sourceQuality.warning_count+' 项提示。')),
          source.lawReceipt&&h('div',{className:'qx-evidence-hint'},
            h('p',null,source.provenanceDetails?.filename||source.title,message?' · 回答时保存的版本':' · 查阅时保存的版本'),
            h('p',null,source.coverage?.next?'该条仍有未读部分。':'已到本次定位片段末尾。',
              source.quality?.official_comparison?.comparison==='exact'?'指定范围与公布文本逐字一致。':
              source.quality?.official_comparison?.comparison==='different'?'指定范围与公布文本存在差异。':'此段与公布文本的对应关系待核验。','法律效力与结论支持度待核验。'),
            modelApi.safeUrl(source.quality?.official_comparison?.official_url)&&h('p',null,h('a',{
              href:modelApi.safeUrl(source.quality.official_comparison.official_url),target:'_blank',rel:'noopener noreferrer'},'查看公布文本'),
              ' · ',source.quality.official_comparison.official_position,' · ',source.quality.official_comparison.official_fetch_utc),
            source.quality?.missing_attachment_count>0&&h('p',null,'此文缺少 '+source.quality.missing_attachment_count+' 处引用附件，附件内容待补。'),
            source.quality?.context&&h('p',null,'行为日期 ',source.quality.context.conduct_date||'待补',
              ' · 查询日期 ',source.quality.context.query_date||'待补',' · 地域 ',source.quality.context.region||'待补',
              ' · 程序阶段 ',source.quality.context.procedure_stage||'待补'),
            source.quality?.region_check&&h('p',null,source.quality.region_check==='different_candidate'?'资料标注的地域与问题不同，须核对。':'地域适用范围待核。'),
            source.quality?.time_check&&h('p',null,({conduct_date_required:'尚缺行为日期，需先核对修正前后文本。',
              conduct_before_amendment:'行为日期早于修正生效日，需核对旧文和过渡规则。',
              conduct_on_or_after_amendment:'行为日期在修正生效日当日或之后，需核对修正条款。'}[source.quality.time_check]||'行为时点待核。')),
            source.quality?.flags?.some(f=>['draft_review_material','mixed_normative_and_draft'].includes(f))&&h('p',null,'读取范围涉及草案或审议材料。'),
            source.quality?.relations?.map((row,i)=>h('p',{key:i},
              ({amends:'修正',repeals:'废止',interprets:'司法解释',transitional:'过渡适用'}[row.relation]||'版本关联'),' · ',
              modelApi.safeUrl(row.official_url)?h('a',{href:modelApi.safeUrl(row.official_url),target:'_blank',rel:'noopener noreferrer'},row.source_title):row.source_title,
              ' · ',row.source_position,'。',row.verified_scope))),
          source.type==='regulation'&&h('p',{className:'qx-evidence-hint'},'法规效力、版本与适用时间请结合原文核对。'),
          source.legacyReference&&h('p',{className:'qx-evidence-hint'},'旧引用未包含解析版本校验，请对照原件。'),
          h('div',{className:'qx-evidence-source-actions'},modelApi.safeUrl(source.url)&&h('a',{href:source.url,target:'_blank',rel:'noopener noreferrer',onClick:event=>original(event,source,key,message)},ctx.sidebarRightTabs.get('browser')?'打开原网页':'在系统浏览器打开原网页'),
            (source.documentId&&source.reference&&!source.legacyReference||source.lawReceipt&&message||source.material?.citationContext)&&h('button',{type:'button',disabled:Boolean(reading),onClick:()=>void readDocument(lookup,key)},reading===key?'正在核对…':'核对资料原文'),
            message&&h('button',{type:'button','data-evidence-return':'',onClick:()=>void goBack(message)},'返回引用')),
          showSavedText&&h('details',{className:'qx-evidence-provenance'},h('summary',null,lawFile?'查看已保存的资料片段':'查看已保存的网页正文'),passage(body,'',key+'-full','已保存原文')),
          source.provenance?.length>0&&h('details',{className:'qx-evidence-provenance'},h('summary',null,'查看来源记录'),h('ul',null,
            source.provenance.map((event,i)=>h('li',{key:i},({ 'read-text':'读取原文','search-summary':'检索摘要',unresolved:'来源待核对' }[event.status]||'查阅来源')+' · 记录 '+event.seq))),
            message&&h('p',null,'引用回答 · 第 '+message.turn+' 轮 · 记录 '+message.seq)),
          source.url&&h('p',{className:'qx-evidence-url'},source.url)));
    }
    const params=info.tab.navigation.params;
    if(params?.lawCallId){
      const results=modelApi.lawSourcesForCall(model,{turn:params.turn,callId:params.lawCallId,seq:params.lawResultSeq,beforeSeq:params.asOfSeq});
      const search=results[0]?.lawSearch,answer=model.messages.find(m=>m.id===params.messageId&&m.seq===params.asOfSeq&&m.turn===params.turn);
      const version=s=>[s.sourceLabel,s.versionCandidate?.promulgationDate&&'标注公布日期 '+s.versionCandidate.promulgationDate,
        s.versionCandidate?.effectiveDate&&'标注施行日期 '+s.versionCandidate.effectiveDate,
        !s.versionCandidate?.promulgationDate&&s.versionCandidate?.filenameDate&&'文件标注日期 '+s.versionCandidate.filenameDate].filter(Boolean).join(' · ');
      return h('section',{ref:root,className:'qx-evidence','data-qx-ui':true,'aria-label':'法条详情',
        'data-law-operation-seq':params.lawResultSeq,'data-law-operation-action':results.length?(search?'search_law':'read_law'):undefined},
        h('header',{className:'qx-evidence-header'},h('div',null,h('h2',{tabIndex:-1,'data-law-operation-heading':''},results.length?(search?'法条检索结果':'已读取的法条原文'):'法条详情'),
          results.length>0&&h('p',null,search?'本次检索返回 '+results.length+' 条候选':'本次读取保存的原文'),
          search&&results[0].query&&h('p',null,'检索词 · ',results[0].query))),
        !results.length&&h('p',{className:'qx-evidence-empty',role:'status'},'当前无法核对这次查阅的详情。'),
        results.map((s,i)=>h('article',{key:s.id,className:'qx-evidence-source','data-source-id':s.id},
          h('h3',null,search&&results.length>1?'候选 '+(i+1)+' · ':'',lawTitle(s)),
          h('p',{className:'qx-evidence-domain'},version(s)),
          search?s.excerpt&&h('p',{className:'qx-evidence-excerpt'},s.excerpt):
            h('div',{className:'qx-evidence-detail'},h('p',null,'本次读回 '+Array.from(s.text).length+' 个字符'),
              passage(s.text,'',s.id,'本次读取的法条原文')),
          s.equivalentSources?.length>0&&h('div',null,h('h4',null,'等价来源（'+s.equivalentSources.length+'）'),
            h('ul',null,s.equivalentSources.map((row,j)=>h('li',{key:j},lawTitle(row),' · ',version(row))))),
          s.relatedSources?.length>0&&h('div',null,h('h4',null,'相关资料'),h('ul',null,s.relatedSources.map((row,j)=>
            h('li',{key:j},row.title)))))),
        h('div',{className:'qx-evidence-source-actions'},answer&&h('button',{type:'button',onClick:()=>void goBack(answer)},'返回回答'),
          h('button',{type:'button',onClick:event=>open(sessionId,undefined,{turn:params.turn},event)},'查看本轮全部依据')),
        notice&&h('p',{role:'status'},notice));
    }
    return h('section',{ref:root,className:'qx-evidence','data-qx-ui':true,'aria-label':'本对话引用依据'},
      h('header',{className:'qx-evidence-header'},h('div',null,h('h2',null,'引用与依据'),h('p',{'aria-live':'polite'},`回答引用 ${rows.filter(row=>row.message).length} · 来源 ${new Set(sources.filter(source=>source.recorded).map(source=>source.id)).size}`)),
        h('label',{className:'qx-evidence-scope'},h('span',{className:'qx-evidence-sr'},'来源范围'),h('select',{value:scope,onChange:event=>{setScope(event.target.value);setSelected('');setCitation({})}},
          h('option',{value:'latest'},'本轮'),h('option',{value:'all'},'全部已加载'),turns.map(value=>h('option',{key:value,value:String(value)},'第 '+value+' 轮'))))),
      h('div',{className:'qx-evidence-filters','aria-label':'来源分类'},[['all','全部'],...Object.entries(labels)].map(([value,label])=>h('button',{type:'button',key:value,'aria-pressed':filter===value,onClick:()=>setFilter(value)},label,
        value!=='all'&&sources.filter(source=>source.type===value).length>0&&h('span',null,sources.filter(source=>source.type===value).length)))),
      !selected&&info.tab.navigation.params?.uncertainVersion&&h('p',{className:'qx-evidence-hint',role:'status'},'同一链接有多份来源记录，本处引用的版本待核对。'),
      scope!=='latest'&&scope!=='all'&&String(scope)!==String(model.latestTurn)&&h('button',{type:'button',className:'qx-evidence-new',onClick:()=>{setScope('latest');setSelected('');setCitation({})}},'查看本轮来源'),
      sessionState==='error'?h('p',{className:'qx-evidence-notice',role:'alert'},'对话历史无法读取。'+(sessionError?.message||'请重新打开对话。')):
        phase==='loading'||sessionState==='loading'?h('p',{className:'qx-evidence-empty',role:'status'},'正在读取本对话来源…'):visible.length?visible.map(sourceRow):h('div',{className:'qx-evidence-empty'},h('p',null,filter==='all'?'这一范围尚无可展示的来源。':'这一分类暂时没有来源。'),h('p',null,'真实检索结果和回答里的明确链接会显示在这里。')),
      model.hasMore&&h('div',{className:'qx-evidence-history'},h('p',null,'当前仅包含已加载的对话记录。'),h('button',{type:'button',disabled:loading,onClick:()=>void older()},loading?'正在加载…':'加载较早来源')),
      notice&&h('p',{className:'qx-evidence-notice',role:'status'},notice));
  }
  function CitationCheck({sessionId,seq,lawHidden}){
    const [check,setCheck]=React.useState(null);
    React.useEffect(()=>{
      let controller;
      const verify=async()=>{
        controller?.abort();controller=new AbortController();const {signal}=controller;
        setCheck(null);
        try{
          const u='/api/qx-knowledge/answer-check?'+new URLSearchParams({sessionId,messageSeq:String(seq)});
          const response=await window.fetch(u,{credentials:'same-origin',cache:'no-store',signal});
          if(!response.ok)throw Error('当前回答的资料范围或读取记录无法核对。');
          const result=await response.json();
          if(result.messageSeq!==seq||!Array.isArray(result.missing)||!Array.isArray(result.matched)||(!result.matched.length&&!result.missing.length))throw Error('缺少本回答的有效引用收据。');
          if(!signal.aborted)setCheck(result);
        }catch(error){if(!signal.aborted)setCheck({missing:[{reason:error.message}]})}
      };
      void verify();
      window.addEventListener('qx-knowledge-binding-changed',verify);
      window.addEventListener('focus',verify);
      return()=>{controller?.abort();window.removeEventListener('qx-knowledge-binding-changed',verify);window.removeEventListener('focus',verify)};
    },[sessionId,seq]);
    if(!check)return h('p',{role:'status'},'正在核对本回答的本地引用…');
    const missing=lawHidden?[{reason:'当前回答的资料范围或读取记录无法核对。'}]:check.missing;
    if(missing.length)return h('section',{'aria-label':'引用待核对'},h('strong',null,'本回答有引用待核对'),
      h('ul',null,missing.map((r,i)=>h('li',{key:i},r.reference&&referenceKind(r.reference)+' · ',r.reason))));
    return h('p',{className:'qx-evidence-hint'},'已核对固定版本原文。结论支持度与法律适用仍需复核。');
  }
  function LawDisclosure({sections,links}){
    const [notice,setNotice]=React.useState('');
    const articles=[...new Set(sections.records.map(item=>item.reference))].map(ref=>links.get(ref));
    async function copy(include){
      const list=include?'\n\n法律依据（已读原文，适用条件仍须核对）\n'+articles.map(a=>a.label).join('\n'):'';
      try{
        await navigator.clipboard.writeText(sections.body+list);
        setNotice(include?'已复制正文及法律依据':'已复制正文');
      }catch{setNotice('未能写入剪贴板，请选中正文手动复制。')}
    }
    return h('div',{className:'qx-law-details'},
      h('details',null,h('summary',null,'查看法律依据（'+articles.length+' 条）'),
        h('ul',null,...articles.map(({href,label})=>h('li',{key:href},h('a',{href},label))))),
      h('details',null,h('summary',null,'律师核验记录（'+sections.records.length+' 段）'),
        h('p',null,'点选法条可回查原文、版本和来源。已核对引文文字，效力和适用条件仍须确认。'),
        ...sections.records.map(({reference,quote},i)=>{
          const {href,label}=links.get(reference);
          return h('p',{key:i},'「'+quote+'」 ',h('a',{href},label));
        })),
      h('div',{className:'qx-evidence-turn'},
        h('button',{type:'button',onClick:()=>copy(false)},'复制正文'),
        h('button',{type:'button',onClick:()=>copy(true)},'复制正文及法律依据'),
        h('span',{role:'status'},notice)));
  }
  function ReplyBoundary({sessionId,messageId,messageSeq,turn,children,lawText}){
    const {model}=useEvidence(sessionId),root=React.useRef(null);
    const message=model.messages.find(item=>item.id===messageId&&item.turn===turn&&(messageSeq===undefined||item.seq===messageSeq));
    React.useLayoutEffect(()=>{
      if(!message)return;
      const key=sessionId+'\0'+messageId+'\0'+message.seq,node=root.current;answerNodes.set(key,node);
      return()=>{if(answerNodes.get(key)===node)answerNodes.delete(key)};
    },[sessionId,messageId,message?.seq]);
    function clicked(event){
      if(!message||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      const anchor=event.target.closest?.('a[href],code[data-qx-source-label]');if(!anchor||!root.current?.contains(anchor))return;
      const href=receiptTarget(anchor.getAttribute('href')||'');
      if(href.startsWith(window.location.origin+'/#qx-law-operation-')){
        const op=operations(model,message).byHref.get(href);
        event.preventDefault();event.stopPropagation();
        if(op)open(sessionId,undefined,{turn:op.turn,lawCallId:op.callId,lawResultSeq:op.seq,messageId,asOfSeq:message.seq},event,anchor);
        return;
      }
      const url=modelApi.safeUrl(href);
      const text=anchor.textContent.trim(),links=citations(model,message);
      const block=anchor.closest('td,th,p,li,blockquote');
      let source,before='',after='',previous,next;
      if(block){
        const anchors=[...block.querySelectorAll('a[href],code[data-qx-source-label]')];
        const index=anchors.indexOf(anchor);
        previous=anchors[index-1];next=anchors[index+1];
        const range=anchor.ownerDocument.createRange();
        range.selectNodeContents(block);
        if(previous)range.setStartAfter(previous);
        range.setEndBefore(anchor);before=range.toString();
        range.selectNodeContents(block);range.setStartAfter(anchor);
        if(next)range.setEndBefore(next);
        after=range.toString();
      }
      const citation=modelApi.citationText(before,text,after,Boolean(previous),Boolean(next));
      let quote=citation.quote;
      if(anchor.tagName==='CODE'){
        const matches=links.filter(item=>item.material?.location===text&&block?.textContent.includes(item.material.quote));
        if(matches.length===1)source=matches[0];
      }else{
        // Local URLs pin the saved answer and receipt. Cases can share one public URL.
        const receipt=[...receiptLinks(model,message).values()].find(item=>item.href&&item.href===href&&(!item.source.caseReceipt||item.label===text));
        if(receipt)source=receipt.source;
        else if(href.startsWith(window.location.origin+'/api/qx-knowledge/'))return;
        else if(url){
          const matches=links.filter(item=>item.url===url);
          if(matches.length===1)source=matches[0];
          else if(matches.length>1){
            const version=modelApi.citedWebVersion(model,{url,...citation},message);
            source=matches.find(item=>item.id===version?.id);
            if(!source&&open(sessionId,undefined,{turn:message.turn,uncertainVersion:true},event,anchor)){
              event.preventDefault();event.stopPropagation();return;
            }
          }
        }
      }
      if(!source)return;
      if(source.material?.quote)quote=source.material.quote;
      else if(!quote&&source.status==='read-text'&&modelApi.hasSentence(source.text,citation.sentence))quote=citation.sentence;
      if(open(sessionId,source,{messageId,asOfSeq:message.seq,turn:message.turn,quote,context:citation.context},event,anchor)){event.preventDefault();event.stopPropagation()}
    }
    // Only collapse an exact, settled answer and references owned by that answer.
    // A scope change or missing receipt returns to the original visible text.
    const sections=lawText&&lawText===message?.text?window.qxCitationLayout?.lawAnswer?.(lawText):null;
    const links=sections?.records.length&&receiptLinks(model,message);
    const fold=links&&sections.records.every(({reference,quote})=>{
      const source=links.get(reference)?.source;
      return source?.lawReceipt&&source.fixedReceipt&&source.text?.includes(quote);
    });
    const body=typeof children==='function'?children(fold?sections.markdown:undefined):children;
    const local=message?.text&&(modelApi.explicitReferences?.(message.text,true).some(ref=>ref.reference)||
      model.localReads?.some(read=>read.turn===message.turn&&read.seq<message.seq));
    return h('div',{ref:root,className:'qx-evidence-answer',tabIndex:-1,'data-qx-evidence-message':messageId,onClickCapture:clicked},
      body,...(fold?[h(LawDisclosure,{key:sessionId+':law:'+message.seq,sections,links})]:[]),
      local?h(CitationCheck,{key:sessionId+':'+message.seq,sessionId,seq:message.seq,lawHidden:model.hiddenLawTurns?.has(message.turn)}):null);
  }
  function TurnSources(props){
    const sessionId=props.useSession(session=>session.sessionId||session.id),{model}=useEvidence(sessionId);
    const turn=props.turn?.turn??props.turn?.id??props.turn;
    const messages=model.messages.filter(message=>message.turn===turn),linked=new Map();
    for(const message of messages)for(const source of citations(model,message))linked.set(source.id,{...source,asOfSeq:message.seq,answerTurn:message.turn});
    const inspected=model.sources.filter(source=>source.turn===turn);
    if(!linked.size&&!inspected.length)return null;
    return h('div',{className:'qx-evidence-turn','data-qx-ui':true},h('button',{type:'button',onClick:event=>open(sessionId,undefined,{turn},event)},linked.size?`引用依据 ${linked.size}`:`本轮查阅 ${inspected.length}`),
      [...linked.values()].slice(0,2).map(source=>h('button',{type:'button',className:'qx-evidence-chip',key:source.id,title:source.documentId?'当前工作资料':source.title,onClick:event=>open(sessionId,source,{},event)},(source.documentId?'当前工作资料':source.title)||source.siteName||'来源')),
      [...linked.values()].some(source=>source.status==='unresolved')&&h('span',{className:'qx-evidence-pending'},'含待核对链接'));
  }
  // The default tool viewer prints raw persisted JSON, including old private titles and paragraphs.
  function KnowledgeToolCard({sessionId,callId,phase,block,label,tool}){
    const {model}=useEvidence(sessionId);
    if(tool==='search_law'||tool==='read_law'){
      const calls=model.localReads?.filter(c=>c.callId===callId&&c.toolName==='mcp__qx_knowledge__'+tool)||[];
      const call=calls.length===1&&calls[0];
      const results=call&&phase==='result'&&!block?.isError?modelApi.lawSourcesForCall(model,{turn:call.turn,callId}):[];
      if(results.length){
        const titles=[...new Set(results.map(lawTitle))],seq=results[0].latestSeq;
        return h('div',{className:'qx-evidence-turn'},h('button',{type:'button',onClick:event=>
          open(sessionId,undefined,{turn:call.turn,lawCallId:callId,lawResultSeq:seq},event)},titles[0]+(titles.length>1?' 等 '+titles.length+' 项':'')),
          h('span',null,tool==='search_law'?'检索结果':'已读原文'));
      }
      return h('div',{className:'qx-evidence-turn'},phase==='result'?(block?.isError?'法规查阅未完成':'法规查阅记录'):'正在查阅法规');
    }
    const source=model.sources.find(s=>s.provenance?.some(p=>p.callId===callId));
    return h('div',{className:'qx-evidence-turn'},h('span',null,phase==='result'?(block?.isError?'资料查阅未完成':label+'查阅记录'):'正在查阅'+label),
      source&&h('button',{type:'button',onClick:event=>open(sessionId,undefined,{turn:source.turn},event)},'核对本轮资料'));
  }
  for(const tool of ['list_knowledge','search_knowledge','read_knowledge','read_knowledge_citation','search_law','read_law','search_precedent','read_precedent'])
    disposers.push(ctx.slots.inject('tool.call.toolview',()=>ctx.slots.register({
      name:'tool.call.toolview',key:'mcp__qx_knowledge__'+tool,inject:sessionId=>({sessionId,tool,label:tool.endsWith('_law')?'法规':tool.endsWith('_precedent')?'案例':'律所资料'})},KnowledgeToolCard)));
  for(const [name,Component] of [['sidebar.right.pane.tab',Panel],['sidebar.right.pane.tab.title',SourceTitle]])
    disposers.push(ctx.slots.inject(name,()=>ctx.slots.register({name,key:provider},Component)));
  disposers.push(ctx.slots.inject('conversation.chat.turnTail',()=>ctx.slots.register({name:'conversation.chat.turnTail',id:'qx-evidence-sources',order:20},TurnSources)));
  disposers.push(ctx.slots.inject('conversation.input.dock',()=>ctx.slots.register({name:'conversation.input.dock',id:'qx-evidence-observer',order:1000},EvidenceObserver)));
  window.qxEvidenceReply=ReplyBoundary;window.dispatchEvent(new Event('qx-evidence-ready'));
  return()=>{disposed=true;disposers.reverse().forEach(dispose=>dispose());answerNodes.clear();if(window.qxEvidenceReply===ReplyBoundary)delete window.qxEvidenceReply;window.dispatchEvent(new Event('qx-evidence-ready'))};
};
