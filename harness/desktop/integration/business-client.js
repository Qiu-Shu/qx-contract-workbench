// Loaded by the desktop integration; all actions stay on the resident session/input APIs.
window.qxCreateDraftRetainer=function(sessions){
  const held=new Map();let closed=false;
  const release=id=>{const reference=held.get(id);held.delete(id);reference?.release();};
  const unsubscribe=sessions.list.subscribe(()=>{const rows=sessions.list.getSnapshot().byId;for(const id of held.keys())if(!rows[id]||rows[id].removed)release(id);});
  return {update(id,input){
    if(closed)return;
    if(!input.attachmentIds?.length){release(id);return;}
    if(held.has(id))return;
    // Keep the resident input shell and its original upload receipts; never copy or re-upload files.
    const reference=sessions.retain(id,{source:'qxDraft'});held.set(id,reference);
    reference.ready.catch(()=>{if(held.get(id)===reference)release(id);});
  },dispose(){if(closed)return;closed=true;unsubscribe();for(const id of held.keys())release(id);}};
};
// A deliberate AI action uses the resident composer and rechecks it after file verification.
window.qxCreateComparisonAnalysis=function(read){
  const pending=new Set();
  const ready=(id,value)=>{
    if(!value||value.activeId!==id)throw Error('对话已切换，请回原对话分析。');
    if(!value.actions||value.input?.phase!=='plain'||value.input.draft.trim()||value.input.attachmentIds?.length||value.running)throw Error('请先保存或发送原对话中的草稿和附件，等待本轮回复完成后再分析。');
  };
  return async(id,prepare)=>{
    if(pending.has(id))throw Error('正在核对版本，请稍候。');
    const before=read(id);ready(id,before);const epoch=before.epoch,party=before.party||'';
    pending.add(id);
    try{
      const text=await prepare(party),live=read(id);ready(id,live);
      if(live.epoch!==epoch||(live.party||'')!==party)throw Error('对话或我方立场已变化，请重新点击分析。');
      if(typeof text!=='string'||!text.trim())throw Error('分析请求未准备好，请重试。');
      live.actions.setDraft(text);live.actions.persistDraft();return await live.actions.submit();
    }finally{pending.delete(id);}
  };
};
// Lives with the plugin, so navigating away cannot drop a pending field or change its session.
window.qxBusinessDrafts=function(api,changed){
  const records=new Map();
  function init(id,state){
    if(!records.has(id)){
      const draft=state?.draft||null;
      records.set(id,{draft,base:draft,saved:draft,tail:Promise.resolve(),status:''});
    }
    return records.get(id);
  }
  function enqueue(record,operation){
    const work=record.tail.then(operation);
    record.tail=work.catch(()=>{});
    return work;
  }
  // Reapply only edits made since this window saw the given base.
  function rebaseDraft(base,local,latest){
    const group=Object.keys(local||{})[0];
    const edits=Object.entries(local?.[group]||{}).filter(([key,value])=>base?.[group]?.[key]!==value);
    return edits.length?{[group]:{...latest?.[group],...Object.fromEntries(edits)}}:latest;
  }
  function flush(id,verify=false){
    const rec=records.get(id);
    if(!rec)return Promise.resolve(null);
    clearTimeout(rec.timer);
    return enqueue(rec,async()=>{
      const draft=rec.draft;
      if(rec.conflict)throw Error(rec.conflict.message);
      if(!draft||rec.submitted===draft||(rec.saved===draft&&!verify))return rec.hash||null;
      try{
        const {draft:latest,draft_hash}=await api(id,{action:'saveDraft',draft,baseDraft:rec.base});
        const group=Object.keys(draft)[0],values=draft[group],current=latest?.[group];
        const same=current&&Object.keys(current).length===Object.keys(values).length&&Object.keys(values).every(key=>current[key]===values[key]);
        rec.saved=same?draft:latest;rec.base=latest;rec.hash=draft_hash;
        if(rec.draft===draft){rec.draft=rec.saved;rec.status='草稿已保存';changed();}
        else if(!same){rec.draft=rebaseDraft(draft,rec.draft,latest);changed();}
        return rec.hash;
      }catch(error){
        if(error.currentDraft!==undefined)rec.conflict={message:error.message,latest:error.currentDraft};
        if(rec.draft===draft||rec.conflict){rec.status='草稿未保存：'+error.message;changed();}
        throw error;
      }
    });
  }
  function edit(id,group,patch){
    const rec=records.get(id);
    rec.draft={[group]:{...rec.draft?.[group],...patch}};
    clearTimeout(rec.timer);
    if(!rec.conflict){
      rec.status='正在保存草稿…';
      rec.timer=setTimeout(()=>{void flush(id).catch(()=>{});},500);
    }
    changed();
  }
  function retry(id,useStored=false){
    const rec=records.get(id);
    if(rec.conflict){
      const {latest}=rec.conflict;
      rec.draft=useStored?latest:rebaseDraft(rec.base,rec.draft,latest);
      rec.base=latest;rec.saved=latest;rec.hash=null;rec.conflict=null;rec.status='';changed();
    }
    return flush(id,true);
  }
  function commit(id,operation){
    const rec=records.get(id),draft=rec?.draft;
    if(!rec)return operation(null);
    const receipt=draft?flush(id,true):Promise.resolve(null);
    return enqueue(rec,async()=>{
      const hash=await receipt;
      if(draft&&rec.draft!==draft)throw Error(draft.case_handoff?'交接摘要已更新，请重新核对。':'草稿选项已更新，请核对后开始审查。');
      let result;
      try{result=await operation(hash);}catch(error){
        if(error.currentDraft!==undefined){
          rec.base=error.currentDraft;rec.saved=rec.base;rec.hash=null;
          rec.draft=rebaseDraft(draft,rec.draft,rec.base);changed();
        }
        throw error;
      }
      rec.submitted=draft;
      rec.base=null;
      if(rec.draft===draft){rec.draft=null;rec.saved=null;rec.hash=null;rec.status='';changed();}
      else if(draft){rec.draft=rebaseDraft(draft,rec.draft,null);rec.saved=null;rec.hash=null;changed();}
      return result;
    });
  }
  function flushAll(){
    return Promise.allSettled([...records.entries()].filter(([,rec])=>rec.draft&&rec.saved!==rec.draft)
      .map(([id])=>flush(id)));
  }
  return {init,edit,flush,retry,flushAll,commit,get:id=>records.get(id)};
};
window.qxInstallBusiness=function(ctx,React){
  const h=React.createElement,controller=new AbortController(),disposers=[];
  const draftRetainer=window.qxCreateDraftRetainer(ctx.sessions);disposers.push(()=>draftRetainer.dispose());
  const modes=[{id:'reception',title:'客户接待',hint:'粘贴客户原话或截图，准备回复并推进下一步',icon:'M4 4h16v11H9l-5 4V4m4 4h8m-8 3h5'},
    {id:'contract',title:'合同审查',hint:'先发合同，再确认我方立场和审查程度',icon:'M14 3H5v18h14V8l-5-5v5h5M8 12h8m-8 4h5'},
    {id:'case',title:'办案整理',hint:'直接发送材料，逐步理清事实、证据和办案目标',icon:'M3 7h7l2 2h9v11H3V7m0 0V4h7l2 3h7v2M7 13h10m-10 3h6'},
    {id:'hearing',title:'模拟法庭',hint:'发送案件材料，确认我方角色后开始演练',icon:'M12 3v17m-6 1h12M4 7h16M6 7l-4 8h8L6 7m12 0-4 8h8l-4-8'},
    {id:'media',title:'律师账号运营',hint:'从账号定位、选题到文稿与拍摄清单，逐步完成',icon:'M3 5h13v14H3V5m13 5 5-3v10l-5-3M7 9l5 3-5 3V9'}];
  const stages={new:'初次接触',consulting:'沟通需求',scheduling:'推进预约',quoted:'已报价',pending:'待委托',engaged:'已委托'};
  let snapshot={states:{},index:[],busy:false,error:''},indexReady=false;const listeners=new Set(),inputs=new Map(),pendingCreations=new Map();
  const publish=patch=>{if(controller.signal.aborted)return;snapshot={...snapshot,...patch};listeners.forEach(fn=>fn());};
  const subscribe=fn=>{listeners.add(fn);return()=>listeners.delete(fn);};
  const useBusiness=()=>React.useSyncExternalStore(subscribe,()=>snapshot);
  const useSessions=()=>React.useSyncExternalStore(fn=>ctx.sessions.list.subscribe(fn),()=>ctx.sessions.list.getSnapshot());
  const workspaceList=ctx.get('workspaces')?.list;
  const useWorkspaces=()=>React.useSyncExternalStore(fn=>workspaceList?.subscribe(fn)||(()=>{}),()=>workspaceList?.getSnapshot());
  // A workflow has meaningful state even before its first message. Keep it out of plain-chat reuse.
  const priorReuse=ctx.uiWorkspace.canReuseBlank;
  const canReuseBlank=id=>indexReady&&!snapshot.busy&&!snapshot.states[id]&&!snapshot.index.some(flow=>flow.sessionId===id)&&(priorReuse?.call(ctx.uiWorkspace,id)??true);
  ctx.uiWorkspace.canReuseBlank=canReuseBlank;
  disposers.push(()=>{if(ctx.uiWorkspace.canReuseBlank===canReuseBlank)ctx.uiWorkspace.canReuseBlank=priorReuse;});
  const activeId=()=>Object.values(ctx.sessions.list.getSnapshot().byId).find(row=>(row.retainedBy?.mainView||0)>0)?.id;
  let navigationEpoch=0,lastActive=activeId(),lastWorkspaceId,initialSelectionReady=Boolean(lastActive);
  const observeNavigation=()=>{
    const id=activeId();if(id)initialSelectionReady=true;if(id!==lastActive){navigationEpoch++;lastActive=id;}
    const workspace=ctx.get('workspaces')?.list.getSnapshot().items.find(item=>item.sessionIds.includes(id));
    if(workspace)lastWorkspaceId=workspace.workspaceId;
  };
  disposers.push(ctx.sessions.list.subscribe(observeNavigation));observeNavigation();
  async function api(id,body){
    const response=await fetch('/api/qx-business/state'+(id?'?sessionId='+encodeURIComponent(id):''),{credentials:'same-origin',signal:controller.signal,
      ...(body?{method:'POST',keepalive:body.action==='saveDraft',headers:{'content-type':'application/json','x-qx-workflow':'1'},body:JSON.stringify(body)}:{})});
    const data=await response.json();
    if(!response.ok)throw Object.assign(Error(data.error||'业务设置暂不可用'),{status:response.status,currentDraft:data.currentDraft});
    return data;
  }
  const drafts=window.qxBusinessDrafts(api,()=>publish({}));
  const saveOnHide=()=>{void drafts.flushAll();};
  window.addEventListener('pagehide',saveOnHide);
  disposers.push(()=>window.removeEventListener('pagehide',saveOnHide));
  function remember(state,id=state?.sessionId){
    if(!id)return;
    if(snapshot.states[id]&&(!state||snapshot.states[id].revision>state.revision))return;
    if(state)drafts.init(id,state);
    publish({states:{...snapshot.states,[id]:state},index:state?[...snapshot.index.filter(item=>item.sessionId!==id),state]:snapshot.index});
  }
  async function load(id){const {state}=await api(id);remember(state,id);return state;}
  function contractSettingsSummary(state){
    const review={quick:'快速审查',full:'全面审查',focused:'重点审查'}[state.review];
    return '我方：'+(state.party||'尚未选择')+' · '+review+
      (state.review==='focused'&&state.focus?'（'+state.focus+'）':'');
  }
  async function save(id,patch){
    const revision=snapshot.states[id]?.revision||0;
    try{
      const {state}=await api(id,{revision,...patch});remember(state);return state;
    }catch(error){
      if(error.status===409){
        const latest=await load(id);
        if(latest&&latest.revision!==revision){
          const current=latest.mode==='contract'?'已保存的设置为「'+contractSettingsSummary(latest)+'」。':'';
          throw Error('业务设置已更新。'+current+'请核对后重试。');
        }
      }
      throw error;
    }
  }
  function useFlow(id){
    const data=useBusiness();const [error,setError]=React.useState('');
    const reload=React.useCallback(()=>{let live=true;setError('');load(id).catch(e=>{if(live&&!controller.signal.aborted)setError(e.message)});return()=>{live=false};},[id]);
    React.useEffect(reload,[reload]);return {state:data.states[id],error,reload};
  }
  async function create(mode,extra,draftHash){
    if(snapshot.busy){if(extra)throw Error('请等待当前操作完成。');return;}const before=activeId(),epoch=navigationEpoch,current=ctx.sessions.list.getSnapshot().byId[before];
    if(extra&&(typeof extra.summary!=='string'||!extra.summary.trim()||extra.summary.length>12000))throw Error('交接摘要须为 1–12000 字。');
    if(extra&&extra.sourceSessionId!==before)throw Error('接待对话已切换，请回到原对话确认交接。');
    publish({busy:true,error:''});
    try{
      const workspaces=ctx.get('workspaces')?.list.getSnapshot().items||[];
      const workspace=workspaces.find(item=>item.sessionIds.includes(before))||workspaces.find(item=>item.path===current?.cwd)||workspaces.find(item=>item.workspaceId===lastWorkspaceId)||(workspaces.length===1?workspaces[0]:undefined);
      if(!workspace)throw Error('请先在工作区中选择或添加一个文件夹，再新建业务对话。');
      if(!extra&&current?.blank&&snapshot.states[before]?.mode===mode&&workspace.sessionIds.includes(before)){ctx.uiWorkspace.openSession(before);return before;}
      const key=JSON.stringify([workspace.workspaceId,mode,extra]);
      const reserved=draftHash?(await api(before,{action:'handoffTarget',draft_hash:draftHash})).target:null;
      let id=reserved||pendingCreations.get(key);
      if(!reserved&&(!id||!ctx.sessions.list.getSnapshot().byId[id]?.blank)){id=await ctx.sessions.create({workspaceId:workspace.workspaceId,agentPreset:'qunxing'});pendingCreations.set(key,id);}
      if(draftHash&&!reserved)id=(await api(before,{action:'handoffTarget',draft_hash:draftHash,target:id})).target;
      const existing=await load(id);
      if(reserved&&existing&&(existing.sourceSessionId!==before||existing.summary!==extra.summary.trim()))throw Error('办案对话已变更，请从办案历史核对交接记录。');
      if(!existing)await save(id,{mode,...extra,...(draftHash?{sourceDraftHash:draftHash}:{})});
      if(draftHash)await api(before,{action:'clearDraft',draft_hash:draftHash});
      pendingCreations.delete(key);
      if(activeId()===before&&navigationEpoch===epoch&&!controller.signal.aborted)ctx.uiWorkspace.openSession(id);
      return id;
    }catch(e){if(!controller.signal.aborted)publish({error:e.message});throw e;}
    finally{publish({busy:false});}
  }
  function send(id,text){
    if(activeId()!==id)throw Error('对话已切换，请在原对话中操作。');
    const live=inputs.get(id);
    if(!live||live.input.phase!=='plain'||live.input.draft.trim()||live.input.attachmentIds?.length||ctx.sessions.list.getSnapshot().byId[id]?.running)throw Error('请先发送或保存输入框中的内容，等待本轮回复完成后再操作。');
    live.actions.setDraft(text);live.actions.persistDraft();live.actions.submit();
  }
  const analyzeComparison=window.qxCreateComparisonAnalysis(id=>controller.signal.aborted?null:{...inputs.get(id),activeId:activeId(),epoch:navigationEpoch,party:snapshot.states[id]?.party||'',running:ctx.sessions.list.getSnapshot().byId[id]?.running});
  window.qxAnalyzeComparison=analyzeComparison;
  disposers.push(()=>{if(window.qxAnalyzeComparison===analyzeComparison)delete window.qxAnalyzeComparison;});
  const icon=item=>h('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.5,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:item.icon}));
  function Entries({wide=true}){
    const data=useBusiness(),sessions=useSessions(),workspaces=useWorkspaces(),[expanded,setExpanded]=React.useState(null);
    const current=Object.values(sessions.byId).find(row=>(row.retainedBy?.mainView||0)>0)?.id;
    return h('section',{className:'qx-business-entries','data-compact':wide?undefined:'','aria-label':'业务入口'},wide&&h('p',{className:'qx-business-eyebrow'},'开始一项工作'),
      modes.map(item=>h('div',{key:item.id},h('div',{className:'qx-business-entry-row'},
        h('button',{type:'button',className:'qx-business-entry',disabled:data.busy||!initialSelectionReady||sessions.phase!=='ready'||workspaces?.phase!=='ready'||!workspaces.items.length,title:workspaces?.items.length?item.title:'请先选择或添加工作区','aria-label':'新建'+item.title+'对话','aria-current':data.states[current]?.mode===item.id?'true':undefined,onClick:()=>{void create(item.id).catch(()=>{})}},icon(item),wide&&h('span',null,item.title),wide&&h('span',{className:'qx-business-plus','aria-hidden':true},'+')),
        wide&&h('button',{type:'button',className:'qx-business-history-toggle','aria-label':item.title+'历史对话','aria-expanded':expanded===item.id,onClick:()=>setExpanded(expanded===item.id?null:item.id)})),
        wide&&expanded===item.id&&h('div',{className:'qx-business-history'},
          data.index.filter(flow=>flow.mode===item.id&&sessions.byId[flow.sessionId]).sort((a,b)=>(sessions.byId[b.sessionId].updatedAt||b.updatedAt)-(sessions.byId[a.sessionId].updatedAt||a.updatedAt)).map(flow=>h('button',{type:'button',key:flow.sessionId,onClick:()=>ctx.uiWorkspace.openSession(flow.sessionId),'aria-current':current===flow.sessionId?'page':undefined},sessions.byId[flow.sessionId].displayTitle||'新对话')),
          !data.index.some(flow=>flow.mode===item.id&&sessions.byId[flow.sessionId])&&h('p',null,'暂无对话')))),
      data.error&&h('p',{role:'alert',className:'qx-business-error'},data.error));
  }
  function ContractComparison(props){
    const [ready,setReady]=React.useState(Boolean(window.qxComparisonPanel));
    React.useEffect(()=>{const update=()=>setReady(Boolean(window.qxComparisonPanel));window.addEventListener('qx-comparison-ready',update);update();return()=>window.removeEventListener('qx-comparison-ready',update)},[]);
    const View=props.caseOverview?window.qxCaseSources:props.dossier?window.qxDossierCard:props.messageSeq===undefined?window.qxComparisonPanel:window.qxContractSourceReply;
    return ready&&View?h(View,props):props.children||null;
  }
  function FlowDock({session,input,inputActions}){
    const id=session.sessionId||session.id,{state,error,reload}=useFlow(id),data=useBusiness();
    const [notice,setNotice]=React.useState(''),[busy,setBusy]=React.useState(false);
    const [confirmSigned,setConfirmSigned]=React.useState(false),[handoff,setHandoff]=React.useState(false),[confirmed,setConfirmed]=React.useState(false),alive=React.useRef(true);
    React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;inputs.delete(id);if(drafts.get(id)?.status.startsWith('正在'))void drafts.flush(id).catch(()=>{})}},[id]);
    React.useEffect(()=>{inputs.set(id,{input,actions:inputActions});return()=>inputs.delete(id)},[id,input,inputActions]);
    React.useEffect(()=>{draftRetainer.update(id,input);},[id,input]);
    const record=drafts.get(id),options=record?.draft?.contract_options||{};
    const party=options.party??state?.party??'',review=options.review??state?.review??'full',focus=options.focus??state?.focus??'';
    const [editingCustom,setEditingCustom]=React.useState(false),customInput=React.useRef(null);
    const partyChoices=['甲方','乙方','采购方','供货方'];
    const customParty=editingCustom||(!partyChoices.includes(party)&&(Boolean(party)||options.party===''));
    const summary=record?.draft?.case_handoff?.summary??'';
    const setParty=party=>drafts.edit(id,'contract_options',{party});
    const setReview=review=>drafts.edit(id,'contract_options',{review});
    const setFocus=focus=>drafts.edit(id,'contract_options',{focus});
    const setSummary=summary=>drafts.edit(id,'case_handoff',{summary});
    async function act(operation){setBusy(true);setNotice('');try{await operation()}catch(e){if(alive.current)setNotice(e.message)}finally{if(alive.current)setBusy(false)}}
    if(error)return h('section',{className:'qx-business-dock'},h('p',{role:'alert'},error),h('button',{type:'button',onClick:reload},'重试业务设置'));
    if(state===undefined)return h('p',{className:'qx-business-loading',role:'status'},'正在读取业务设置…');
    if(!state)return null;
    const item=modes.find(item=>item.id===state.mode),disabled=busy||data.busy||input.phase!=='plain'||Boolean(session.running);
    const button=(label,fn,extra={})=>h('button',{type:'button',disabled,onClick:()=>void act(fn),...extra},label);
    const title=h('div',{className:'qx-business-dock-title'},h('strong',null,item.title),h('span',null,item.hint));
    let controls=null;
    if(state.mode==='contract')controls=state.confirmed?h('div',{className:'qx-business-controls'},h('span',null,contractSettingsSummary(state)),button('按此选项继续',async()=>send(id,'请按我已确认的立场和程度继续审查。'),{className:'qx-business-primary'}),button('调整审查选项',()=>save(id,{confirmed:false}))):
      session.blank?h('p',{className:'qx-business-help'},'第一步：把合同拖入或上传后发送。启用脱敏时，请先逐份完成右侧复核。'):
      h('div',null,h('div',{role:'group','aria-label':'我方立场'},h('p',null,'我们代表哪一方？'),
        h('div',{className:'qx-business-controls'},...partyChoices.map(value=>button(value,()=>{
          setEditingCustom(false);setParty(value);return save(id,{party:value});
        },{key:value,'aria-pressed':!customParty&&party===value})),
        h('button',{type:'button',disabled,'aria-pressed':customParty,onClick:()=>{
          if(!customParty)setParty('');
          setEditingCustom(true);customInput.current?.focus();
        }},'其他立场')),
        customParty&&h('label',{className:'qx-business-field'},'主体名称或角色',h('input',{
          'aria-label':'其他我方立场',value:party,maxLength:100,disabled,ref:customInput,autoFocus:editingCustom,
          onChange:e=>{setEditingCustom(true);setParty(e.target.value)}
        }))),
        party.trim()&&h('div',null,h('div',{role:'group','aria-label':'审查程度'},h('p',null,'审查程度'),
          h('div',{className:'qx-business-controls'},...[['quick','快速审查'],['full','全面审查（推荐）'],['focused','重点审查']].map(([value,label])=>
            h('button',{type:'button',disabled,key:value,'aria-pressed':review===value,onClick:()=>setReview(value)},label)))),
          review==='focused'&&h('label',{className:'qx-business-field'},'重点审查事项',h('textarea',{
            'aria-label':'重点审查事项',placeholder:'例如：付款、违约责任、解除条件',value:focus,maxLength:2000,disabled,onChange:e=>setFocus(e.target.value)
          })),
          button('开始审查',async()=>{if(input.draft.trim()||input.attachmentIds?.length)throw Error('请先发送输入框中的补充材料，再开始审查。');await drafts.commit(id,hash=>save(id,{party,review,...review==='focused'?{focus}:{},confirmed:true,expectedDraftHash:hash}));send(id,'我方立场和审查程度已确认，请开始审查。');},{className:'qx-business-primary',disabled:disabled||(review==='focused'&&!focus.trim())})));
    if(state.mode==='reception')controls=h('div',null,h('div',{className:'qx-business-controls'},
      h('label',null,'接待阶段 ',h('select',{'aria-label':'接待阶段',value:state.stage,disabled,onChange:e=>{const value=e.target.value;if(value==='engaged')setConfirmSigned(true);else void act(()=>save(id,{stage:value}));}},Object.entries(stages).map(([value,label])=>h('option',{key:value,value},label)))),
      button('转入办案',async()=>{setHandoff(!handoff);setConfirmed(false)})),
      confirmSigned&&h('div',{className:'qx-business-confirm'},h('p',null,'请核实委托已经成立，再标记为“已委托”。'),button('确认已委托',async()=>{await save(id,{stage:'engaged',confirmEngagement:true});if(alive.current)setConfirmSigned(false)}),button('暂不标记',async()=>setConfirmSigned(false))),
      handoff&&h('div',{className:'qx-business-handoff'},h('label',{className:'qx-business-field'},'办案交接摘要',h('textarea',{'aria-label':'办案交接摘要',placeholder:'填写已核实的当事人、核心事实、目标和材料位置。尚未核实的内容请明确标注。',value:summary,maxLength:12000,onChange:e=>{setSummary(e.target.value);setConfirmed(false)}})),
        h('label',null,h('input',{type:'checkbox',checked:confirmed===summary,onChange:e=>setConfirmed(e.target.checked?summary:false)}),' 我已核对上述摘要，确认带入办案对话'),button('确认并新建办案对话',()=>drafts.commit(id,hash=>create('case',{sourceSessionId:id,summary,confirmHandoff:true},hash)),{disabled:disabled||confirmed!==summary||!summary.trim(),className:'qx-business-primary'})));
    if(state.mode==='case'&&state.summary)controls=h('details',null,h('summary',null,'已确认的接待交接摘要'),h('p',{className:'qx-business-prose'},state.summary));
    const contract=state.mode==='contract', compact=contract&&session.blank===false;
    const fields=h(React.Fragment,null,controls,contract&&h(ContractComparison,{session,input,inputActions}));
    return h('section',{className:['qx-business-dock',contract&&'qx-contract-flow',compact&&'qx-contract-dock'].filter(Boolean).join(' '),'aria-label':item.title+'业务引导'},
      compact?h('details',null,h('summary',null,'合同审查选项'),h('div',{className:'qx-contract-settings'},fields)):h(React.Fragment,null,title,fields),
      record?.status&&h('small',{role:'status'},record.status),record?.conflict?
        h('div',{className:'qx-business-controls'},button('保留本窗修改',()=>drafts.retry(id)),button('采用已存草稿',()=>drafts.retry(id,true))):
        record?.status.startsWith('草稿未保存')&&button('重试保存',()=>drafts.flush(id)),
      notice&&h('p',{role:'status',className:'qx-business-error'},notice));
  }
  function Reply(props){
    const turn=props.node?.location?.turn, data=props.node?.data;
    const closing=turn?.data?.get('turn-tail')?.closing?.finalNode;
    const original=h(ReplyContent,props);
    if(props.groupPart==='reasoning'||turn?.status!=='closed'||!closing||closing.seq!==data?.finalNode?.seq)return original;
    const callIds=turn.steps.flatMap(step=>(step.data.get('assistant-step')?.blocks||[])
      .filter(block=>block.kind==='tool-call'&&sourceTools.has(block.name))
      .map(block=>block.callId));
    return callIds.length?h(React.Fragment,null,original,h(SourceResults,{...props,callIds,turnNumber:turn.turn})):original;
  }
  const sourceTools=new Set(['mcp__qx_legal__generate_judge_dossier','mcp__qx_legal__record_case_note','mcp__qx_legal__read_case_note','mcp__qx_legal__get_case']);
  function SourceResults({useChat,useSession,callIds,turnNumber}){
    const id=useSession(session=>session.sessionId||session.id),nodes=useChat(snapshot=>snapshot.nodes);
    const rows=[];
    for(const node of nodes.values()){
      const result=node.kind==='tool-call'&&node.location?.turn?.turn===turnNumber&&node.data.root;
      if(result?.kind==='tool-result'&&sourceTools.has(result.name)&&!result.isError&&callIds.includes(result.callId)){
        rows.push(h(ContractComparison,{key:result.callId,dossier:true,caseOverview:result.name==='mcp__qx_legal__get_case',
          note:result.name!=='mcp__qx_legal__generate_judge_dossier',sessionId:id,callId:result.callId,block:result,phase:'result',reply:true}));
      }
    }
    return rows;
  }
  // Refresh existing answers if the evidence plugin loads after the business renderer.
  const evidenceChanged=()=>publish({});
  window.addEventListener('qx-evidence-ready',evidenceChanged);
  disposers.push(()=>window.removeEventListener('qx-evidence-ready',evidenceChanged));
  function ReplyContent(props){
    const id=props.useSession(session=>session.sessionId||session.id),data=useBusiness(),[notice,setNotice]=React.useState('');
    const blocks=props.node?.data?.blocks||[],text=blocks.filter(block=>block.kind==='text').map(block=>block.text).join('');
    const final=props.node?.data?.finalNode;
    if(props.groupPart==='reasoning')return props.renderOriginal();
    function markdown(parts=blocks){
      const linked=window.qxEvidenceLinkedBlocks?.(parts,id,final?.messageId)??parts;
      if(linked===blocks)return props.renderOriginal();
      return props.renderOriginal({node:{...props.node,data:{...props.node.data,blocks:linked}}});
    }
    function withEvidence(render,lawText){
      const Boundary=window.qxEvidenceReply;
      if(!Boundary||!final)return render();
      return h(Boundary,{sessionId:id,messageId:final.messageId,messageSeq:final.seq,lawText,
        turn:props.node.location?.turn?.turn??props.node.data.turn},render);
    }
    if(data.states[id]?.mode==='contract'&&props.node.data.status==='settled'&&Number.isSafeInteger(final?.seq)&&text.includes(':chars:'))
      return h(ContractComparison,{sessionId:id,messageSeq:final.seq,text,key:id+':'+final.seq},withEvidence(markdown));
    const start=text.indexOf('【可发送回复】'),split=text.indexOf('【律师参考】',start+7);
    if(data.states[id]?.mode!=='reception'||start<0||split<0)return withEvidence(prose=>{
      if(typeof prose==='string'){
        let first=true;
        return markdown(blocks.flatMap(block=>{
          if(block.kind!=='text')return [block];
          if(!first)return [];
          first=false;return [{...block,text:prose}];
        }));
      }
      const body=markdown();
      const materials=text.includes(':chars:')&&Number.isSafeInteger(final?.seq)&&window.qxEvidenceMaterials?.(id,final.messageId);
      if(materials?.length)return h(ContractComparison,{sessionId:id,messageSeq:final.seq,text,materials,key:id+':'+final.seq},body);
      return body;
    },props.node.data.status==='settled'&&!text.includes(':chars:')?text:undefined);
    const reply=text.slice(start+'【可发送回复】'.length,split).trim(),notes=text.slice(split+'【律师参考】'.length).trim();
    let inserted=false;const visible=blocks.flatMap(block=>{if(block.kind!=='text')return [block];if(inserted)return [];inserted=true;return [{...block,text:reply}];});
    const settled=props.node.data.status==='settled';
    async function action(task){try{await task();}catch(e){setNotice(e.message)}}
    return withEvidence(()=>h('section',{className:'qx-business-reply','aria-label':'客户接待回复'},h('p',{className:'qx-business-eyebrow'},'可发送给客户'),markdown(visible),
      settled&&h('div',{className:'qx-business-controls'},h('button',{type:'button',onClick:()=>void action(async()=>{await navigator.clipboard.writeText(reply);setNotice('已复制客户回复，不含律师参考。')})},'复制回复'),
        h('button',{type:'button',onClick:()=>void action(()=>send(id,'请把以下客户回复缩短，保留关键事实和下一步。待改写文本：'+JSON.stringify(reply)))},'更简短'),
        h('button',{type:'button',onClick:()=>void action(()=>send(id,'请基于当前客户情况，拟一段自然推进预约咨询的回复；未确认的时间和费用不要编造。'))},'推进预约')),
      notes&&h('details',{className:'qx-business-notes'},h('summary',null,'律师参考 · 内部使用'),markdown([{kind:'text',text:notes}])),notice&&h('p',{role:'status'},notice)));
  }
  disposers.push(ctx.slots.inject('sidebar.workspaces.business',()=>ctx.slots.register({name:'sidebar.workspaces.business',id:'qx-business-entries',order:0},Entries)));
  disposers.push(ctx.slots.inject('conversation.chat.assistant.business',()=>ctx.slots.register({name:'conversation.chat.assistant.business',priority:-100,select:props=>props},Reply)));
  disposers.push(ctx.slots.inject('conversation.input.dock',()=>ctx.slots.register({name:'conversation.input.dock',id:'qx-business-flow',order:-100},props=>h(FlowDock,{...props,key:props.session.sessionId||props.session.id}))));
  const refresh=()=>api().then(data=>{indexReady=true;publish({index:data.items});}).catch(e=>{if(!controller.signal.aborted)publish({error:e.message})});
  void refresh();window.addEventListener('focus',refresh);disposers.push(()=>window.removeEventListener('focus',refresh));
  const style=document.createElement('style');style.textContent=`
  .qx-business-sidebar{display:flex;flex-direction:column;min-height:0;height:100%;width:100%}.qx-business-native-workspaces{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}.qx-business-entries{padding:6px 8px 12px;border-bottom:1px solid var(--qx-ui-border);flex-shrink:0;max-height:50vh;overflow:auto}.qx-business-eyebrow{font-size:11px;color:var(--qx-ui-muted);margin:6px 6px 9px;letter-spacing:.04em}
  .qx-business-entries,.qx-contract-flow{
    --qx-action:var(--qx-ui-link);
    --qx-action-wash:var(--qx-ui-selected);
    --qx-action-surface:var(--qx-ui-subtle);
    --qx-action-line:var(--qx-ui-border);
    font-family:var(--qx-ui-font);
    color:var(--qx-ui-text);
  }
  .qx-business-entry-row{display:flex;align-items:center;gap:2px}
  .qx-business-entry,.qx-business-history-toggle,.qx-business-history button{
    border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer;
  }
  .qx-business-entry{display:flex;align-items:center;gap:10px;flex:1;min-width:0;min-height:38px;padding:7px 9px;text-align:left}
  .qx-business-entry>svg{flex:none}
  .qx-business-entries[data-compact]{padding-inline:0}
  .qx-business-entries[data-compact] .qx-business-entry{width:100%;justify-content:center;padding-inline:0}
  .qx-business-plus{margin-left:auto;color:var(--qx-ui-muted)}
  .qx-business-entry:hover:enabled,.qx-business-history-toggle:hover,.qx-business-history button:hover{background:var(--qx-ui-hover)}
  .qx-business-entry[aria-current=true]{color:var(--qx-action);font-weight:600}
  .qx-business-history-toggle{display:grid;place-items:center;width:28px;min-height:32px;color:var(--qx-ui-muted)}
  .qx-business-history-toggle::before,.qx-contract-dock>details>summary::after{
    content:"";box-sizing:border-box;width:7px;height:7px;flex:none;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);
  }
  .qx-business-history-toggle[aria-expanded=true]::before,.qx-contract-dock>details[open]>summary::after{transform:rotate(45deg)}
  .qx-business-history{padding:2px 4px 5px 28px;max-height:200px;overflow:auto}
  .qx-business-history button{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;width:100%;min-height:32px;text-align:left;font-size:13px;padding:5px 9px}
  .qx-business-history button[aria-current=page]{background:var(--qx-action-wash);color:var(--qx-action);font-weight:600}
  .qx-business-history p{font-size:12px;color:var(--qx-ui-muted)}
.qx-business-dock{padding:10px var(--qx-ui-space-3);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);margin:0 0 var(--qx-ui-space-2);background:var(--qx-ui-surface);font-size:13px}.qx-business-dock-title{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.qx-business-dock-title span,.qx-business-help,.qx-business-loading{font-size:12px;color:var(--qx-ui-muted)}.qx-business-controls{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:var(--qx-ui-space-2)}.qx-business-controls button,.qx-business-dock button{min-height:var(--qx-ui-control-height);border:1px solid var(--qx-ui-border);background:var(--qx-ui-surface);color:inherit;padding:6px 10px;border-radius:var(--qx-ui-radius-sm);cursor:pointer;font:inherit}.qx-business-controls button:hover:enabled,.qx-business-dock button:hover:enabled{background:var(--qx-ui-hover)}.qx-business-dock button[aria-pressed=true]{background:var(--qx-ui-selected);color:var(--qx-ui-text);border-color:var(--qx-ui-border-strong)}.qx-business-dock input:not([type=checkbox]),.qx-business-dock select,.qx-business-dock textarea{font:inherit;color:inherit;background:transparent;border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);padding:6px;max-width:100%;min-width:0}.qx-business-dock textarea{width:100%;min-height:70px;box-sizing:border-box;margin:var(--qx-ui-space-2) 0}.qx-business-field{display:flex;flex-direction:column;gap:6px;margin:10px 0}.qx-business-confirm,.qx-business-handoff{margin-top:var(--qx-ui-space-3);padding-top:10px;border-top:1px solid var(--qx-ui-border)}.qx-business-error{color:var(--qx-ui-danger);font-size:12px;overflow-wrap:anywhere}.qx-business-prose{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.7}.qx-business-reply .qx-business-eyebrow{margin-left:0}.qx-business-notes{margin-top:14px;padding:10px var(--qx-ui-space-3);border-left:1px solid var(--qx-ui-border);background:var(--qx-ui-subtle)}.qx-business-notes summary{cursor:pointer;font-size:12px;color:var(--qx-ui-muted)}.qx-business-entries button:focus-visible,.qx-business-dock button:focus-visible,.qx-business-reply button:focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:2px}.qx-business-dock button:disabled,.qx-business-entries button:disabled{opacity:.5;cursor:wait}@media(max-width:700px){.qx-business-dock-title span{display:block;width:100%}.qx-business-controls{gap:5px}.qx-business-dock{padding:var(--qx-ui-space-2)}.qx-business-dock button{min-height:var(--qx-ui-control-height)}}
  .qx-business-dock.qx-contract-flow{
    width:min(calc(100% - 32px),44.5rem);box-sizing:border-box;margin:0 auto 6px;padding:12px 14px;border:1px solid var(--qx-action-line);
    border-radius:12px;background:var(--qx-ui-bg);font-size:13px;line-height:1.55;overflow-wrap:anywhere;
  }
  .qx-business-dock.qx-contract-dock{padding:0}
  .qx-contract-dock>details>summary{
    display:flex;align-items:center;justify-content:space-between;gap:12px;box-sizing:border-box;min-height:36px;
    padding:7px 15px;border-radius:11px;list-style:none;font-weight:600;cursor:pointer;
  }
  .qx-contract-dock>details>summary::-webkit-details-marker{display:none}
  .qx-contract-dock>details>summary::after{margin-right:2px;color:var(--qx-ui-muted)}
  .qx-contract-dock>details>summary:hover{background:var(--qx-action-surface)}
  .qx-contract-settings{max-height:min(35vh,22rem);overflow:auto;overscroll-behavior:contain;padding:2px 14px 12px;border-top:1px solid var(--qx-action-line)}
  .qx-contract-flow [role=group]{margin:10px 0 12px}
  .qx-contract-flow [role=group]>p,.qx-contract-flow .qx-business-field{font-weight:600}
  .qx-contract-flow .qx-business-controls{margin-top:6px;gap:6px}
  .qx-contract-flow .qx-business-controls button,.qx-contract-flow .qx-business-primary,.qx-contract-flow>button{
    display:inline-flex;align-items:center;justify-content:center;gap:6px;max-width:100%;min-height:32px;
    padding:5px 11px;border:1px solid transparent;border-radius:8px;background:var(--qx-action-surface);line-height:1.45;
  }
  .qx-contract-flow .qx-business-controls button:hover:enabled,.qx-contract-flow>button:hover:enabled{background:var(--qx-ui-hover)}
  .qx-contract-flow .qx-business-controls button[aria-pressed]::before{
    content:"";box-sizing:border-box;flex:none;width:9px;height:9px;border:1px solid currentColor;border-radius:50%;
  }
  .qx-contract-flow .qx-business-controls button[aria-pressed=true]::before{border-width:3px}
  .qx-contract-flow .qx-business-controls button[aria-pressed=true],.qx-contract-flow .qx-business-controls button[aria-pressed=true]:hover:enabled{
    background:var(--qx-action-wash);color:var(--qx-action);border-color:var(--qx-action);font-weight:600;
  }
  .qx-contract-flow button.qx-business-primary{
    background:var(--qx-ui-primary);color:var(--qx-ui-on-primary);font-weight:600;
  }
  .qx-contract-flow button.qx-business-primary:hover:enabled{background:var(--qx-ui-primary-hover)}
  .qx-contract-flow .qx-business-field :is(input,textarea){font-weight:400;border-color:var(--qx-action-line);border-radius:8px;padding:7px 10px;caret-color:var(--qx-action)}
  .qx-contract-flow .qx-business-error{color:var(--qx-ui-danger)}
  .qx-contract-dock>:is(small,p,button,.qx-business-controls){margin:4px 14px 8px}
  .qx-business-entries button:focus-visible,.qx-contract-flow :is(button,summary,input,textarea):focus-visible{outline:2px solid var(--qx-action);outline-offset:2px}
  .qx-business-history button:focus-visible{outline-offset:-2px}
  @media(prefers-reduced-motion:no-preference){
    .qx-business-entry,.qx-business-history-toggle,.qx-business-history button,.qx-contract-flow .qx-business-controls button:not([aria-pressed]),.qx-contract-dock>details>summary{transition:background-color 120ms ease-out}
    .qx-business-history-toggle::before,.qx-contract-dock>details>summary::after{transition:transform 160ms cubic-bezier(.2,.75,.25,1)}
    .qx-business-history,.qx-contract-dock>details[open]>.qx-contract-settings{animation:qx-choices-appear 150ms ease-out}
    @keyframes qx-choices-appear{from{opacity:.45;transform:translateY(-3px)}to{opacity:1;transform:none}}
  }
  @media(pointer:coarse){
    .qx-business-history-toggle,.qx-business-entry,.qx-business-history button,.qx-contract-dock>details>summary,.qx-contract-flow .qx-business-controls button,.qx-contract-flow .qx-business-primary{min-height:44px}
    .qx-business-history-toggle{width:44px}
  }
  `;document.head.append(style);disposers.push(()=>style.remove());
  return()=>{disposers.reverse().forEach(dispose=>dispose());inputs.clear();listeners.clear();return drafts.flushAll().finally(()=>controller.abort());};
};
