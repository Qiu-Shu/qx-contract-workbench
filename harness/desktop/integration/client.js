// The session client loads before the knowledge, evidence and comparison views.
window.qxSourcePosition=function(ref){
  const loc=typeof ref.location==='string'?ref.location:'';
  if(/^第\s*\d+\s*(?:页|段|行)(?:\s*第\s*\d+\s*(?:段|行))?$/.test(loc))return loc;
  const page=/^(page|image):(\d+)(?::ocr-row:(\d+))?(?=:|$)/.exec(loc);
  if(page)return (page[1]==='image'?'第 '+page[2]+' 张图':'第 '+page[2]+' 页')+(page[3]?' · 识别行 '+page[3]:'');
  if(loc.startsWith('word/document.xml:')){
    const path=loc.slice('word/document.xml:'.length).split(/:(?:grid|layout|chars):/,1)[0].replace(/\bw:/g,'');
    const parts=[];
    if(/^(?:\/document\/|\/?)body(?:\/(?:tbl|tr|tc|p)(?:\[\d+\])?)+$/.test(path))for(const m of path.matchAll(/\/(tbl|tr|tc|p)(?:\[(\d+)\])?/g)){
      parts.push('第 '+(m[2]||'1')+({tbl:' 个表格',tr:' 行',tc:' 列',p:' 段'}[m[1]]));
    }
    if(parts.length)return parts.join(' · ');
  }
  const sheet=/^xlsx:sheet:(\d+):row:(\d+)(?=:|$)/.exec(loc);
  if(sheet){
    let name;
    const layout=/:layout:(\{.*\})(?::chars:\d+-\d+)?$/.exec(loc);
    if(layout)try{name=JSON.parse(layout[1]).sheet_name}catch{}
    return (typeof name==='string'&&name?'工作表“'+name+'”':'第 '+sheet[1]+' 张工作表')+' · 第 '+sheet[2]+' 行';
  }
  const text=/^text:(\d+):chars:(\d+)-(\d+)$/.exec(loc);
  if(text&&Number(text[3])>Number(text[2]))return '第 '+(Number(text[1])+Number(text[2])+1)+'–'+(Number(text[1])+Number(text[3]))+' 个字符';
  const fields=[];
  if(Number.isSafeInteger(ref.page)&&ref.page>0)fields.push('第 '+ref.page+' 页');
  if(Number.isSafeInteger(ref.line)&&ref.line>0)fields.push('第 '+ref.line+' 行');
  if(fields.length)return fields.join(' · ');
  if(Number.isSafeInteger(ref.paragraph)&&ref.paragraph>0)return '提取段'+ref.paragraph;
  const index=ref.ordinal??ref.chunk;
  return Number.isSafeInteger(index)&&index>=0?'片段 '+(index+1):'';
};
window.__ModuleLoader__.load({id:'@qunxing/desktop-session',factory:require=>{
  const React=require('react');
  const h=React.createElement;
  // The library view ships in the same registered client bundle as its entry.
  function createKnowledgeView(React){
    const h=React.createElement;
    const css=`
    .qx-kb{width:min(1120px,94vw);max-height:90vh;padding:0;border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-bg);color:var(--qx-ui-text);font:14px/1.6 var(--qx-ui-font);box-shadow:var(--qx-ui-shadow)}
    .qx-kb::backdrop{background:var(--qx-ui-backdrop)}.qx-kb *{box-sizing:border-box}.qx-kb button,.qx-kb input{font:inherit}.qx-kb button,.qx-kb a{touch-action:manipulation}
    .qx-kb-head{display:flex;align-items:center;justify-content:space-between;padding:20px 26px;border-bottom:1px solid var(--qx-ui-border)}.qx-kb h2{margin:0;font-size:22px}.qx-kb h3{font-size:16px;margin:0 0 10px}.qx-kb p{margin:6px 0}
    .qx-kb-body{padding:20px 26px;overflow:auto;max-height:calc(90vh - 85px)}.qx-kb-muted{color:var(--qx-ui-muted);font-size:13px}.qx-kb-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:18px 0}
    .qx-kb input{min-width:0;padding:9px var(--qx-ui-space-3);border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);color:var(--qx-ui-text);background:var(--qx-ui-bg)}.qx-kb input[type=search]{flex:1;min-width:180px}.qx-kb input:focus-visible,.qx-kb button:focus-visible,.qx-kb a:focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:2px}
    .qx-kb button{border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);padding:var(--qx-ui-space-2) var(--qx-ui-space-3);color:var(--qx-ui-text);cursor:pointer}.qx-kb button:hover:enabled{background:var(--qx-ui-subtle)}.qx-kb button:disabled{opacity:.55;cursor:wait}
    .qx-kb-table{width:100%;border-collapse:collapse;text-align:left}.qx-kb-table th{padding:10px var(--qx-ui-space-2);background:var(--qx-ui-subtle);color:var(--qx-ui-muted);font-weight:500;white-space:nowrap}.qx-kb-table td{padding:14px var(--qx-ui-space-2);border-bottom:1px solid var(--qx-ui-border);vertical-align:top}.qx-kb-table td:nth-child(2),.qx-kb-table td:nth-child(3){white-space:nowrap}.qx-kb-title{overflow-wrap:anywhere;font-weight:600}.qx-kb-actions{display:flex;flex-wrap:wrap;gap:6px;min-width:180px}.qx-kb-actions button{padding:5px 9px}.qx-kb a{color:var(--qx-ui-link);text-decoration:underline;text-underline-offset:3px}
    .qx-kb-notice{padding:10px 14px;background:var(--qx-ui-subtle);border-left:1px solid var(--qx-ui-border-strong);margin:var(--qx-ui-space-3) 0;white-space:pre-wrap}.qx-kb-error{background:var(--qx-ui-danger-bg);border-color:var(--qx-ui-danger);color:var(--qx-ui-danger)}.qx-kb-result{padding:var(--qx-ui-space-4) 0;border-bottom:1px solid var(--qx-ui-border)}.qx-kb-result blockquote{margin:10px 0;padding:0 0 0 14px;border-left:1px solid var(--qx-ui-border);white-space:pre-wrap;overflow-wrap:anywhere}.qx-kb-empty{padding:40px var(--qx-ui-space-3);text-align:center;color:var(--qx-ui-muted)}.qx-kb-source{padding:18px;background:var(--qx-ui-subtle);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);margin:20px 0}.qx-kb-source pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.85}.qx-kb .qx-kb-close{font-size:20px;padding:var(--qx-ui-space-1) var(--qx-ui-space-3)}.qx-kb-pager{display:flex;justify-content:space-between;gap:10px;margin:var(--qx-ui-space-4) 0}
    @media(max-width:650px){.qx-kb-head,.qx-kb-body{padding:var(--qx-ui-space-4)}.qx-kb-table th:nth-child(2),.qx-kb-table td:nth-child(2){display:none}.qx-kb-table th,.qx-kb-table td{padding:10px var(--qx-ui-space-1)}.qx-kb-actions{min-width:110px;flex-direction:column}.qx-kb-toolbar input{width:100%}.qx-kb{width:96vw}.qx-kb h2{font-size:20px}}
    `;
    const states={pending:'待解析',indexing:'解析中',partial:'部分已解析',ready:'可检索',no_text:'未提取到文字',error:'解析未完成',interrupted:'解析中断'};
    const emptyCatalog={documents:[],total:0,next_offset:null};
    const fileBytes=bytes=>bytes.toLocaleString('zh-CN')+' 字节';
    async function request(path,options={}){
      const response=await fetch('/api/qx-knowledge/'+path,{credentials:'same-origin',...options,headers:{'x-qx-knowledge':'1','x-qx-session':document.documentElement.dataset.qxSessionId||'',...options.headers}});
      if(response.status===401||response.status===403)throw Object.assign(new Error('当前工作无权访问资料库，或工作台连接已失效。'),{status:response.status});
      if(!response.headers.get('content-type')?.includes('application/json'))throw new Error(`知识库服务暂时不可用（${response.status}），请稍后重试。`);
      const data=await response.json();if(!response.ok)throw Object.assign(new Error(data.error||'操作未完成'),{status:response.status});return data;
    }
    return function KnowledgePanel({onClose,onGraph}){
      const dialog=React.useRef(null),file=React.useRef(null),backupFile=React.useRef(null),alive=React.useRef(true);
      const [catalog,setCatalog]=React.useState(emptyCatalog);
      const view=React.useRef({epoch:0,visible:true}),picker=React.useRef(null),restorePicker=React.useRef(null),batch=React.useRef(null),scope=React.useRef('');
      const [refreshId,refreshList]=React.useReducer(n=>n+1,0),[uploading,setUploading]=React.useState(false);
      const [offset,setOffset]=React.useState(0),[archived,setArchived]=React.useState(false),[category,setCategory]=React.useState('');
      const [query,setQuery]=React.useState(''),[results,setResults]=React.useState(null),[searchOffset,setSearchOffset]=React.useState(0);
      const [source,setSource]=React.useState(null),[busy,setBusy]=React.useState(false),[loading,setLoading]=React.useState(true);
      const [error,setError]=React.useState(''),[notice,setNotice]=React.useState('');
      const [loadError,setLoadError]=React.useState('');
      const [backupUrl,setBackupUrl]=React.useState('');
      async function api(path,options){
        const epoch=view.current.epoch;
        let data;
        try{data=await request(path,options);}
        finally{if(!alive.current||!view.current.visible||epoch!==view.current.epoch)throw new DOMException('页面已变化','AbortError');}
        if(path.startsWith('documents?')){
          if(scope.current&&scope.current!==data.uploadScope){
            view.current.epoch++;setSource(null);setResults(null);setBackupUrl('');setNotice('');setQuery('');setCategory('');
          }
          scope.current=data.uploadScope||'';
        }
        return data;
      }
      const load=React.useCallback(async()=>{const data=await api(`documents?offset=${offset}&archived=${archived?1:0}`);if(alive.current)setCatalog(data);},[offset,archived]);
      React.useEffect(()=>{
        alive.current=true;
        const element=dialog.current;
        if(!element.open)element.showModal();
        function blur(){
          view.current.visible=false;view.current.epoch++;
          setCatalog(emptyCatalog);setResults(null);setSource(null);setBackupUrl('');setNotice('');setError('');setLoadError('');setQuery('');setCategory('');
        }
        function focus(){view.current.visible=true;refreshList();}
        window.addEventListener('blur',blur);window.addEventListener('focus',focus);
        return()=>{alive.current=false;batch.current?.abort();window.removeEventListener('blur',blur);window.removeEventListener('focus',focus);if(element.open)element.close();};
      },[]);
      React.useEffect(()=>{
        let cancelled=false,timer;
        const controller=new AbortController();
        const refresh=async()=>{
          try{
            if(document.visibilityState==='visible'&&view.current.visible){
              const data=await api(`documents?offset=${offset}&archived=${archived?1:0}`,{signal:controller.signal});
              if(!cancelled){setCatalog(data);setLoading(false);setLoadError('');}
            }
          }catch(e){if(!cancelled&&view.current.visible&&e.name!=='AbortError'){setLoadError(e.message);setLoading(false);}}
          finally{if(!cancelled)timer=setTimeout(refresh,4000);}
        };
        setLoading(true);void refresh();
        return()=>{cancelled=true;clearTimeout(timer);controller.abort();};
      },[offset,archived,refreshId]);
      async function act(task){setBusy(true);setError('');try{await task();}catch(e){if(alive.current&&view.current.visible&&e.name!=='AbortError')setError(e.message);}finally{if(alive.current)setBusy(false);}}
      function selection(){return {scope:scope.current,category:category.trim(),session:document.documentElement.dataset.qxSessionId||''};}
      async function upload(files,origin=selection()){
        const selected=Array.from(files);
        if(!selected.length||busy||batch.current)return;
        if(!origin.scope){setError('资料库正在读取工作归属，请稍后重新添加。');return;}
        if(origin.session!==(document.documentElement.dataset.qxSessionId||'')){setError('工作归属已变化，请重新选择资料。');return;}
        const controller=new AbortController();batch.current=controller;setUploading(true);
        const report=message=>{if(alive.current&&view.current.visible)setNotice(message);};
        try{await act(async()=>{
          const failed=[],warnings=[];let saved=0,savedBytes=0,skipped=0;
          for(const [i,item] of selected.entries()){
            if(controller.signal.aborted)break;
            report(`正在上传 ${i+1}/${selected.length}：${item.name}（入库副本 ${fileBytes(item.size)}）`);
            try{
              const result=await request('upload',{method:'POST',signal:controller.signal,headers:{'content-type':'application/octet-stream','x-qx-filename':encodeURIComponent(item.name),'x-qx-session':origin.session,'x-qx-upload-scope':origin.scope,...(origin.category?{'x-qx-category':encodeURIComponent(origin.category)}:{})},body:item});
              saved++;savedBytes+=item.size;if(result.linkWarning)warnings.push(`${item.name}：${result.linkWarning}`);
            }catch(e){
              if(controller.signal.aborted)break;
              failed.push(`${item.name}：${e.message}`);
              if([401,403,409].includes(e.status)){skipped=selected.length-i-1;break;}
            }
          }
          report([controller.signal.aborted?`本批上传已取消。已确认保存 ${saved} 份，请在列表核对取消时正在上传的资料。`:`已上传 ${saved} 份，入库副本合计 ${fileBytes(savedBytes)}。`,
            ...warnings,...failed.map(message=>'未完成：'+message),...(skipped?[`其余 ${skipped} 份未上传。`]:[])].join('\n'));
          if(alive.current){setResults(null);setArchived(false);setOffset(0);refreshList();}
        });}finally{batch.current=null;if(alive.current)setUploading(false);}
      }
      function transfer(event){
        if(event.target.closest?.('.qx-review'))return;
        const data=event.dataTransfer||event.clipboardData;
        if(!data)return;
        let files=data.files||[];
        if(event.type==='paste'){
          const items=Array.from(data.items||[]).filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);
          if(items.length)files=items;
          if(!files.length)return;
        }else if(!files.length&&!Array.from(data.types||[]).includes('Files'))return;
        event.preventDefault();event.stopPropagation();
        if(event.type==='dragover'){data.dropEffect=busy?'none':'copy';return;}
        if(!busy)void upload(files);
      }
      function selectedFiles(event){
        const replayScope=event.nativeEvent?.qxLibraryUploadScope;
        const origin=replayScope===undefined?(picker.current||selection()):{...selection(),scope:replayScope};
        picker.current=null;void upload(event.target.files,origin);event.target.value='';
      }
      async function search(next=0){await act(async()=>{const data=await api(`search?q=${encodeURIComponent(query.trim())}&offset=${next}`);setResults(data);setSearchOffset(next);setSource(null);});}
      async function backup(){await act(async()=>{
        setNotice('正在整理原件和引用索引，请保持工作台开启。');setBackupUrl('');
        const data=await api('backup',{method:'POST'});setBackupUrl(data.download);
        setNotice(`已生成 ${data.documents} 份资料的备份。请点击“下载备份”保存到安全位置，下载链接 30 分钟内有效。`);
      });}
      async function restore(item){
        const origin=restorePicker.current||selection();restorePicker.current=null;
        if(!item)return;
        if(!origin.scope||origin.session!==selection().session||origin.scope!==scope.current){
          setError('工作归属已变化，请在当前工作重新选择备份。');return;
        }
        await act(async()=>{
        setNotice('正在校验并合并备份，请保持工作台开启。');
        const data=await api('restore',{method:'POST',headers:{'content-type':'application/zip','x-qx-session':origin.session,'x-qx-upload-scope':origin.scope},body:item});
        setNotice(`已恢复 ${data.imported} 份资料，跳过 ${data.skipped} 份已有资料。现有资料保留。`);
        setResults(null);setSource(null);setOffset(0);await load();
      });}
      async function read(id,start=0){await act(async()=>{setSource(await api(`read?id=${id}&start=${start}`));});}
      async function citation(ref){await act(async()=>{const data=await api('citation?reference='+encodeURIComponent(ref));setSource({document_id:data.document_id,title:data.title,chunks:[data],next_start:null});});}
      async function copy(chunk,title,forChat=false){
        await act(async()=>{
          const value=await api('citation?reference='+encodeURIComponent(chunk.citation));
          const label=[value.title||title,window.qxSourcePosition(value),forChat&&value.citation].filter(Boolean).join('｜');
          const text='【'+label+'】\n'+value.text;
          if(!navigator.clipboard?.writeText){setNotice('当前环境无法直接复制，请在原文区域选中内容复制。');return;}
          await navigator.clipboard.writeText(text);setNotice(forChat?'已复制原文和核验编号，可粘贴到对话中。':'已复制原文和中文出处。');
        });
      }
      function docActions(d){return h('div',{className:'qx-kb-actions'},
        !archived&&h('button',{disabled:busy||d.busy,onClick:()=>read(d.id)},'查看原文'),
        h('a',{href:`/api/qx-knowledge/source?id=${d.id}&sessionId=${encodeURIComponent(document.documentElement.dataset.qxSessionId||'')}`,download:true},'下载原件'),
        !archived&&d.state!=='ready'&&h('button',{disabled:busy||d.busy,onClick:()=>act(async()=>{await api(`index?id=${d.id}`,{method:'POST'});await load();})},d.busy?'解析中…':'重新解析'),
        h('button',{disabled:busy||d.busy,onClick:()=>act(async()=>{await api(`archive?id=${d.id}${archived?'&restore=1':''}`,{method:'POST'});setSource(null);setResults(null);await load();})},archived?'恢复到库':'归档'));
      }
      return h('dialog',{className:'qx-kb',ref:dialog,'aria-labelledby':'qx-kb-heading',onDragOver:transfer,onDrop:transfer,onPaste:transfer,onCancel:e=>{if(e.target!==e.currentTarget)return;e.preventDefault();if(!busy)onClose();}},
        h('style',null,css),
        h('header',{className:'qx-kb-head'},h('div',null,h('h2',{id:'qx-kb-heading'},'资料库'),h('p',{className:'qx-kb-muted'},'本机保存 · 原文可追溯')),h('button',{className:'qx-kb-close',disabled:busy,onClick:onClose,'aria-label':'关闭知识库'},'×')),
        h('div',{className:'qx-kb-body'},
          h('div',{className:'qx-kb-toolbar'},h('button',{disabled:busy,onClick:onGraph},'返回知识库')),
          h('p',{className:'qx-kb-muted'},'在当前工作上传的资料仅供该工作使用。无工作会话时上传的资料全所共享。用于 AI 问答的片段会发送给当前配置的模型。'),
          h('div',{className:'qx-kb-toolbar'},
            h('input',{ref:file,type:'file',multiple:true,hidden:true,disabled:busy,'data-qx-library-upload':'','data-qx-library-scope':scope.current,accept:'.txt,.md,.csv,.tsv,.json,.html,.htm,.rtf,.doc,.docx,.pdf,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff',onCancel:()=>{picker.current=null;},onChange:selectedFiles}),
            h('button',{className:'qx-kb-primary',disabled:busy||!catalog.uploadScope,onClick:()=>{picker.current=selection();file.current.click();}},busy?'正在处理…':'上传资料'),
            uploading&&h('button',{onClick:()=>batch.current?.abort()},'取消上传'),
            h('span',{className:'qx-kb-muted'},'可选择、粘贴或拖入多份资料。上传份数和文件大小不设固定上限。')),
          h('details',null,h('summary',null,'资料管理与备份'),h('div',{className:'qx-kb-toolbar'},
            h('input',{value:category,onChange:e=>setCategory(e.target.value),placeholder:'自动分类，可手动指定',maxLength:80,'aria-label':'上传资料分类'}),
            h('button',{disabled:busy,onClick:()=>{setArchived(!archived);setOffset(0);setResults(null);setSource(null);}},archived?'返回资料库':'已归档'),
            h('button',{disabled:busy,onClick:backup},'备份知识库'),
            h('input',{ref:backupFile,type:'file',hidden:true,accept:'.zip',onChange:e=>{void restore(e.target.files[0]);e.target.value='';}}),
            h('button',{disabled:busy||!catalog.uploadScope,onClick:()=>{restorePicker.current=selection();backupFile.current.click();}},'从备份恢复'),
            backupUrl&&h('a',{href:backupUrl,download:true},'下载备份'),
            h('span',{className:'qx-kb-muted'},'仅备份已入库资料，文件未加密；恢复只合并，不覆盖已有资料。')),
          h('p',{className:'qx-kb-muted'},'备份包括已归档资料、入库文件和引用索引，不含案件、对话、脱敏原件或映射。脱敏后入库的资料只备份脱敏副本。请只恢复来源可信的备份。旧版未记录归属的资料仅恢复到当前工作，不会自动全所共享。单份文件上限 512 MiB，展开总量 2 GiB，最多 10,000 份资料，清单 64 MiB。超限将停止并提示。恢复时请保持工作台开启。')),
          h('form',{className:'qx-kb-toolbar',onSubmit:e=>{e.preventDefault();void search();}},h('input',{type:'search',value:query,onChange:e=>setQuery(e.target.value),maxLength:300,placeholder:'检索原文关键词，如：劳动合同 解除','aria-label':'检索知识库关键词'}),h('button',{type:'submit',disabled:busy||!query.trim()},'检索'),results&&h('button',{type:'button',onClick:()=>{setResults(null);setSource(null);}},'返回列表')),
          (error||loadError)&&h('div',{className:'qx-kb-notice qx-kb-error',role:'alert'},error||loadError),notice&&h('div',{className:'qx-kb-notice',role:'status'},notice),
          source&&h('section',{className:'qx-kb-source','aria-label':'资料原文'},h('div',{className:'qx-kb-pager'},h('h3',null,source.title),h('button',{onClick:()=>setSource(null)},'收起原文')),
            source.chunks.length?source.chunks.map(chunk=>h('article',{key:chunk.ordinal??chunk.citation},
              h('p',{className:'qx-kb-muted'},window.qxSourcePosition(chunk)||'原文片段'),h('pre',null,chunk.text),h('button',{disabled:busy,onClick:()=>copy(chunk,source.title)},'复制原文和出处'),h('button',{disabled:busy,onClick:()=>copy(chunk,source.title,true)},'复制到对话核验'))):h('p',null,'暂无可读取文字，请完成解析后重试。'),
            source.next_start!==null&&source.next_start!==undefined&&h('button',{disabled:busy,onClick:()=>read(source.document_id,source.next_start)},'下一段')),
          results?h('section',{'aria-label':'检索结果'},h('p',{className:'qx-kb-muted'},'仅显示未归档且已解析的资料。原文关键词检索，不代表语义检索或现行法律核验。'),
            results.matches.length?results.matches.map(item=>h('article',{className:'qx-kb-result',key:item.citation},h('h3',null,item.title),h('p',{className:'qx-kb-muted'},[item.category,window.qxSourcePosition(item)].filter(Boolean).join(' · ')),h('blockquote',null,item.excerpt),
              (item.citations||[{citation:item.citation}]).map((ref,index,refs)=>h('button',{key:ref.citation,disabled:busy,onClick:()=>citation(ref.citation)},refs.length>1?`定位第 ${index+1} 段原文`:'定位引用原文')))):h('div',{className:'qx-kb-empty'},'没有找到匹配原文。请尝试更短的关键词，或确认资料已经解析完成。'),
            h('div',{className:'qx-kb-pager'},h('button',{disabled:busy||searchOffset===0,onClick:()=>search(Math.max(0,searchOffset-12))},'上一页'),h('button',{disabled:busy||!results.has_more,onClick:()=>search(searchOffset+12)},'下一页')))
            :h('section',{'aria-label':archived?'已归档资料':'资料列表'},h('p',{className:'qx-kb-muted'},`${archived?'已归档':'资料库'} · 共 ${catalog.total} 份${archived?' · 保留原件，可恢复':''}`),
              catalog.documents.length?h('table',{className:'qx-kb-table'},h('thead',null,h('tr',null,['资料','分类','状态','操作'].map(s=>h('th',{key:s,scope:'col'},s)))),h('tbody',null,catalog.documents.map(d=>h('tr',{key:d.id},h('td',null,h('div',{className:'qx-kb-title'},d.title),h('div',{className:'qx-kb-muted'},new Date(d.created_at).toLocaleDateString('zh-CN'),Number.isSafeInteger(d.bytes)&&d.bytes>=0?' · 入库副本 '+fileBytes(d.bytes):''),d.error&&h('div',{className:'qx-kb-error'},d.error),d.warnings?.length>0&&h('div',{className:'qx-kb-muted'},d.warnings.join('；'))),h('td',null,d.category),h('td',null,d.busy?'解析中…':states[d.state]||d.state),h('td',null,docActions(d))))))
                :h('div',{className:'qx-kb-empty'},loading?'正在读取资料…':archived?'还没有归档资料。':'还没有资料。点击“上传资料”，建立属于律所的知识库。'),
              h('div',{className:'qx-kb-pager'},h('button',{disabled:busy||offset===0,onClick:()=>setOffset(Math.max(0,offset-50))},'上一页'),h('button',{disabled:busy||catalog.next_offset===null,onClick:()=>setOffset(catalog.next_offset)},'下一页')))));
    };
  }
  const LibraryPanel=createKnowledgeView(React);
  function KnowledgePanel({onClose,onMemory,initialProject='',onScopeChange}){
    const [scopeGeneration,setScopeGeneration]=React.useState(0);
    React.useEffect(()=>{
      const reset=()=>setScopeGeneration(value=>value+1);
      window.addEventListener('qx-knowledge-binding-changed',reset);
      return ()=>window.removeEventListener('qx-knowledge-binding-changed',reset);
    },[]);
    const [graph,setGraph]=React.useState(true),[ready,setReady]=React.useState(!!window.qxKnowledgePanel);
    const [scope,setScope]=React.useState(initialProject);
    const changeScope=value=>{setScope(value);onScopeChange?.(value);};
    React.useEffect(()=>{const loaded=()=>setReady(true);window.addEventListener('qx-knowledge-ready',loaded);return()=>window.removeEventListener('qx-knowledge-ready',loaded);},[]);
    if(graph&&ready&&window.qxKnowledgePanel)return h(window.qxKnowledgePanel,{onClose,onMemory,initialProject:scope,onScopeChange:changeScope,onLibrary:()=>setGraph(false)});
    return h(LibraryPanel,{key:scopeGeneration,onClose,onGraph:()=>{if(window.qxKnowledgePanel){setReady(true);setGraph(true);}else window.alert('工作知识组件正在加载，请稍后重试。');}});
  }
  function createMemoryView(React){
    const h=React.createElement;
    const css=`
      .qx-memory{width:min(940px,94vw);max-height:90vh;padding:0;border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-bg);color:var(--qx-ui-text);font:14px/1.65 var(--qx-ui-font);box-shadow:var(--qx-ui-shadow)}
      .qx-memory::backdrop{background:var(--qx-ui-backdrop)}.qx-memory *{box-sizing:border-box}.qx-memory ::selection{background:var(--qx-ui-selection)}.qx-memory header{display:flex;justify-content:space-between;align-items:center;gap:var(--qx-ui-space-4);padding:18px var(--qx-ui-space-5);border-bottom:1px solid var(--qx-ui-border)}.qx-memory h2{margin:0;font-size:22px}.qx-memory h3{margin:0 0 10px;font-size:16px}.qx-memory p{margin:var(--qx-ui-space-2) 0}.qx-memory-body{padding:20px var(--qx-ui-space-5);max-height:calc(90vh - 80px);overflow:auto;scrollbar-color:var(--qx-ui-scrollbar) transparent}
      .qx-memory button,.qx-memory input,.qx-memory select,.qx-memory textarea{font:inherit;max-width:100%;color:inherit}.qx-memory button{border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);padding:var(--qx-ui-space-2) var(--qx-ui-space-3);color:var(--qx-ui-text);cursor:pointer;touch-action:manipulation}.qx-memory button:hover:enabled{background:var(--qx-ui-subtle)}.qx-memory button:disabled{opacity:.55;cursor:default}.qx-memory button.danger{color:var(--qx-ui-danger);border-color:var(--qx-ui-danger)}.qx-memory input:not([type=checkbox]),.qx-memory select,.qx-memory textarea{width:100%;padding:9px var(--qx-ui-space-3);border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);caret-color:var(--qx-ui-link)}.qx-memory textarea{min-height:120px;resize:vertical;line-height:1.75}.qx-memory input[type=checkbox]{accent-color:var(--qx-ui-link);width:17px;height:17px;margin:0}
      .qx-memory :is(button,input,select,textarea,summary):focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:2px}.qx-memory label{display:block}.qx-memory .check{display:flex;align-items:center;gap:9px}.qx-memory .muted{color:var(--qx-ui-muted);font-size:13px}.qx-memory .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:var(--qx-ui-space-3) 0}.qx-memory .row>input{flex:1;min-width:180px}.qx-memory .field{margin:14px 0}.qx-memory .field>span{display:block;margin-bottom:6px}.qx-memory .notice{padding:10px 14px;background:var(--qx-ui-subtle);margin:var(--qx-ui-space-3) 0;white-space:pre-wrap;overflow-wrap:anywhere}.qx-memory .error{color:var(--qx-ui-danger);background:var(--qx-ui-danger-bg)}.qx-memory .section{margin-top:22px;padding-top:20px;border-top:1px solid var(--qx-ui-border)}.qx-memory article{padding:18px 0;border-bottom:1px solid var(--qx-ui-border)}.qx-memory .body-text{white-space:pre-wrap;overflow-wrap:anywhere;max-width:75ch}.qx-memory pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto;background:var(--qx-ui-subtle);padding:14px}.qx-memory details{margin:10px 0}.qx-memory summary{cursor:pointer}.qx-memory .pager{display:flex;justify-content:space-between;gap:10px;margin:var(--qx-ui-space-3) 0}.qx-memory .confirm{padding:var(--qx-ui-space-4);background:var(--qx-ui-warning-bg);margin:14px 0}.qx-memory .empty{padding:var(--qx-ui-space-5) 0;color:var(--qx-ui-muted)}.qx-memory .case-select{max-width:100%}
      @media(max-width:650px){.qx-memory{width:96vw}.qx-memory header,.qx-memory-body{padding:var(--qx-ui-space-4)}.qx-memory h2{font-size:20px}.qx-memory .row>input{width:100%;flex-basis:100%}.qx-memory button{min-height:40px}.qx-memory .row{gap:var(--qx-ui-space-2)}}
    `;
    async function api(path,options={}){
      const response=await fetch('/api/qx-case-memory/'+path,{credentials:'same-origin',cache:'no-store',...options,
        headers:{'x-qx-case-memory':'1',...(options.body?{'content-type':'application/json'}:{}),...options.headers}});
      if(response.status===401||response.status===403)throw Error('工作台连接已失效，请从“工作台 → 重新连接”恢复。');
      if(!response.headers.get('content-type')?.includes('application/json'))throw Error('案件记忆服务暂时不可用，请稍后重试。');
      const value=await response.json();if(!response.ok)throw Error(value.error||'操作未完成，请重试。');return value;
    }
    const post=(path,value)=>api(path,{method:'POST',body:JSON.stringify(value)});
    const kinds={fact:'事实记录',timeline:'时间线',consultation:'接待记录',client_reply:'客户回复',internal_note:'内部笔记',todo:'待办',manual:'手工记忆'};
    function CaseMemories({caseId,enabled,onStatus}){
      const alive=React.useRef(true),cancelDelete=React.useRef(null),listVersion=React.useRef(0);
      const [catalog,setCatalog]=React.useState({memories:[],total:0,next_offset:null}),[offset,setOffset]=React.useState(0);
      const [loading,setLoading]=React.useState(true),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[notice,setNotice]=React.useState('');
      const [query,setQuery]=React.useState(''),[results,setResults]=React.useState(null),[adding,setAdding]=React.useState(false);
      const [mode,setMode]=React.useState('note'),[notes,setNotes]=React.useState({notes:[],total:0,next_offset:null}),[noteOffset,setNoteOffset]=React.useState(0),[noteId,setNoteId]=React.useState('');
      const [content,setContent]=React.useState(''),[source,setSource]=React.useState(''),[confirmed,setConfirmed]=React.useState(false);
      const [editing,setEditing]=React.useState(null),[editContent,setEditContent]=React.useState(''),[deleting,setDeleting]=React.useState(null);
      React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
      const load=React.useCallback(async()=>{const version=++listVersion.current;const next=await api(`list?case_id=${caseId}&offset=${offset}`);if(alive.current&&version===listVersion.current)setCatalog(next);},[caseId,offset]);
      React.useEffect(()=>{let cancelled=false;setLoading(true);setError('');void load().catch(e=>{if(!cancelled)setError(e.message);}).finally(()=>{if(!cancelled)setLoading(false);});return()=>{cancelled=true;};},[load]);
      React.useEffect(()=>{
        if(!adding||mode!=='note')return;const controller=new AbortController();setNoteId('');
        void api(`sources?case_id=${caseId}&offset=${noteOffset}`,{signal:controller.signal}).then(next=>{if(!controller.signal.aborted)setNotes(next);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
        return()=>controller.abort();
      },[caseId,adding,mode,noteOffset]);
      React.useEffect(()=>{if(deleting)cancelDelete.current?.focus();},[deleting]);
      async function act(task){setBusy(true);setError('');try{await task();}catch(e){if(alive.current)setError(e.message);}finally{if(alive.current)setBusy(false);}}
      async function refresh(){await load();if(alive.current)await onStatus();}
      async function readSource(item){await act(async()=>{
        const current=await api(`read?case_id=${caseId}&memory_id=${item.id}`);if(!alive.current)return;
        setCatalog(previous=>({...previous,memories:previous.memories.map(value=>value.id===current.id?current:value)}));
        setResults(previous=>previous?{...previous,matches:previous.matches.map(value=>value.id===current.id?current:value)}:null);
      });}
      async function add(){await act(async()=>{
        await post('add',mode==='note'?{case_id:caseId,note_id:noteId}:{case_id:caseId,content,source,confirmed});
        if(!alive.current)return;setAdding(false);setContent('');setSource('');setConfirmed(false);setNoteId('');setResults(null);
        setNotice('已保存到本案记忆。后台同步不影响本机查看。');await refresh();
      });}
      async function update(){await act(async()=>{
        await post('update',{case_id:caseId,memory_id:editing.id,revision:editing.revision,content:editContent});
        if(!alive.current)return;setEditing(null);setResults(null);setNotice('记忆已修订，保存时的来源原文保留。');await refresh();
      });}
      async function remove(){await act(async()=>{
        const result=await post('delete',{case_id:caseId,memory_id:deleting.id,revision:deleting.revision});
        if(!alive.current)return;setDeleting(null);setResults(null);
        setNotice(result.pending_cleanup?'本机记忆已删除，案件原始记录保留。增强服务中的旧索引待后台清理，请留意上方状态。':'本机记忆已删除，案件原始记录保留。');await refresh();
      });}
      const selectedNote=notes.notes.find(item=>item.id===noteId);
      const shown=results?results.matches:catalog.memories;
      return h('section',{className:'section','aria-label':'本案记忆内容'},
        h('div',{className:'row'},h('h3',null,`本案记忆 · ${catalog.total} 条`),h('button',{type:'button',disabled:busy||!enabled,onClick:()=>{setAdding(!adding);setEditing(null);setDeleting(null);setError('');}},adding?'收起添加':'添加记忆'),h('button',{type:'button',disabled:busy,onClick:()=>act(async()=>{setResults(null);await refresh();})},'刷新列表')),
        !enabled&&h('p',{className:'notice'},'记忆已关闭，已有记录仍可查看、修订和删除。开启后才能添加或检索。'),
        error&&h('p',{className:'notice error',role:'alert'},error),notice&&h('p',{className:'notice',role:'status'},notice),
        adding&&h('form',{className:'section',onSubmit:e=>{e.preventDefault();void add();},'aria-label':'添加案件记忆'},
          h('label',{className:'field'},h('span',null,'记忆来源'),h('select',{'aria-label':'记忆来源',value:mode,disabled:busy,onChange:e=>setMode(e.target.value)},h('option',{value:'note'},'选择本案记录'),h('option',{value:'manual'},'手工填写已确认内容'))),
          h('p',{className:'muted'},'单条记忆最多 16000 字，每案最多 500 条。较长记录不在选择列表中，可手工摘录重点并注明来源。'),
          mode==='note'?h(React.Fragment,null,
            h('label',{className:'field'},h('span',null,'选择一条记录'),h('select',{'aria-label':'选择一条记录',value:noteId,disabled:busy,onChange:e=>setNoteId(e.target.value)},h('option',{value:''},'请选择要保存的本案记录'),notes.notes.map(item=>h('option',{key:item.id,value:item.id},`${kinds[item.kind]||item.kind} · ${item.content.slice(0,65)}`)))),
            h('p',{className:'muted'},'只列出本案当前版本、正文不超过 16,000 字的记录。不会读取全部聊天或其他案件正文。'),
            selectedNote&&h('div',null,h('p',{className:'muted'},`来源：${selectedNote.source||'案件记录'} · ${kinds[selectedNote.kind]||selectedNote.kind}`),h('pre',null,selectedNote.content)),
            h('div',{className:'pager'},h('button',{type:'button',disabled:busy||noteOffset===0,onClick:()=>setNoteOffset(Math.max(0,noteOffset-20))},'上一页记录'),h('button',{type:'button',disabled:busy||notes.next_offset==null,onClick:()=>setNoteOffset(notes.next_offset)},'下一页记录')))
            :h(React.Fragment,null,h('label',{className:'field'},h('span',null,'来源说明'),h('input',{value:source,onChange:e=>setSource(e.target.value),maxLength:1000,required:true,disabled:busy,placeholder:'例如：2026年11月4日，客户电话确认'})),
              h('label',{className:'field'},h('span',null,'记忆正文'),h('textarea',{value:content,onChange:e=>setContent(e.target.value),maxLength:16000,required:true,disabled:busy})),
              h('label',{className:'check'},h('input',{type:'checkbox',checked:confirmed,onChange:e=>setConfirmed(e.target.checked),disabled:busy,required:true}),'我已核对上述内容和来源')),
          h('p',{className:'muted'},'仅保存你选中的这一条。增强服务运行时，该记忆片段会交由当前配置的 DeepSeek 处理。'),
          h('button',{type:'submit',className:'primary',disabled:busy||!enabled||(mode==='note'?!noteId:!content.trim()||!source.trim()||!confirmed)},busy?'正在保存…':'保存到本案记忆')),
        h('form',{className:'row',onSubmit:e=>{e.preventDefault();void act(async()=>{const found=await api(`recall?case_id=${caseId}&query=${encodeURIComponent(query.trim())}`);if(alive.current){setResults(found);setEditing(null);setDeleting(null);}});}},
          h('input',{type:'search',value:query,onChange:e=>setQuery(e.target.value),maxLength:300,'aria-label':'检索本案记忆',placeholder:'检索本案已保存的记忆'}),h('button',{type:'submit',disabled:busy||!enabled||!query.trim()},'检索记忆'),results&&h('button',{type:'button',onClick:()=>setResults(null)},'返回全部')),
        results&&h('p',{className:'muted'},results.mode==='hindsight'?'增强记忆检索 · 最多显示 10 条；结果均对应本案保存的来源。':results.mode==='disabled'?'本案记忆已关闭。':'当前使用本机关键词匹配 · 增强服务未就绪或暂不可用，最多显示 10 条。'),
        deleting&&h('section',{className:'confirm','aria-labelledby':'qx-memory-delete-title'},h('h3',{id:'qx-memory-delete-title'},'确认删除这条记忆？'),h('p',null,'将删除这条派生记忆及其来源快照；案件原始记录和原文件保留。增强服务离线时，旧索引需等待服务恢复后清理。'),h('p',{className:'body-text'},deleting.content.slice(0,200)),h('div',{className:'row'},h('button',{ref:cancelDelete,type:'button',disabled:busy,onClick:()=>setDeleting(null)},'取消删除'),h('button',{type:'button',className:'danger',disabled:busy,onClick:remove},'确认删除此记忆'))),
        editing&&h('form',{className:'section',onSubmit:e=>{e.preventDefault();void update();},'aria-label':'修订案件记忆'},h('h3',null,`修订记忆 · 版本 ${editing.revision}`),h('p',{className:'muted'},'这里只修改派生记忆，来源原文保持不变。若记录已被他人修改，将提示刷新。'),h('label',{className:'field'},h('span',null,'修订后的记忆正文'),h('textarea',{value:editContent,onChange:e=>setEditContent(e.target.value),maxLength:16000,required:true,disabled:busy})),h('div',{className:'row'},h('button',{type:'submit',className:'primary',disabled:busy||!editContent.trim()},'保存修订'),h('button',{type:'button',disabled:busy,onClick:()=>setEditing(null)},'取消修订'))),
        shown.length?shown.map(item=>h('article',{key:item.id,'aria-label':'记忆条目'},h('p',{className:'body-text'},item.content),
          h('p',{className:'muted'},`来源：${item.source?.label||'案件记录'} · 版本 ${item.revision} · ${new Date(item.updated_at).toLocaleDateString('zh-CN')}`),
          (item.source_warning||item.source_stale||item.source_changed)&&h('p',{className:'notice error'},`${item.source_warning||'来源记录已被更正，此记忆不再参与检索。'} 请重新选择本案当前记录；修订记忆不会更新来源。`),
          h('details',{onToggle:e=>{if(e.currentTarget.open)void readSource(item);}},h('summary',null,'查看保存时的来源原文'),h('p',{className:'muted'},item.source_note_id?`来自本案选中的${kinds[item.source?.kind]||'记录'}。后续对记忆的修订不会改写这份快照。`:'来自你确认的手工内容。'),h('pre',null,item.source?.snapshot||'来源原文暂不可用，请刷新重试。')),
          h('div',{className:'row'},h('button',{type:'button',disabled:busy,onClick:()=>{setEditing(item);setEditContent(item.content);setDeleting(null);setAdding(false);setError('');}},'修订记忆'),h('button',{type:'button',className:'danger',disabled:busy,onClick:()=>{setDeleting(item);setEditing(null);setAdding(false);setError('');}},'删除记忆'))))
          :h('p',{className:'empty'},loading?'正在读取本案记忆…':results?'没有匹配的本案记忆，请尝试其他关键词。':'本案还没有记忆。可选择一条案件记录，或手工填写有明确来源的内容。'),
        !results&&h('div',{className:'pager'},h('button',{type:'button',disabled:busy||offset===0,onClick:()=>setOffset(Math.max(0,offset-20))},'上一页记忆'),h('button',{type:'button',disabled:busy||catalog.next_offset==null,onClick:()=>setOffset(catalog.next_offset)},'下一页记忆')));
    }
    return function MemoryPanel({onClose,initialCase=null}){
      const dialog=React.useRef(null),alive=React.useRef(true),generation=React.useRef(0),selectedCase=React.useRef(null);
      const [cases,setCases]=React.useState({cases:[],total:0,next_offset:null}),[caseOffset,setCaseOffset]=React.useState(0),[caseQuery,setCaseQuery]=React.useState(''),[caseSearch,setCaseSearch]=React.useState('');
      const [chosen,setChosen]=React.useState(initialCase),[status,setStatus]=React.useState(null),[runtime,setRuntime]=React.useState(null);
      const [busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[notice,setNotice]=React.useState('');
      selectedCase.current=chosen?.id||null;
      React.useEffect(()=>{alive.current=true;const element=dialog.current,previous=document.activeElement;element.showModal();return()=>{alive.current=false;if(element.open)element.close();previous?.focus?.();};},[]);
      React.useEffect(()=>{const controller=new AbortController();void api(`list_cases?offset=${caseOffset}&query=${encodeURIComponent(caseSearch)}`,{signal:controller.signal}).then(setCases).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[caseOffset,caseSearch]);
      const refresh=React.useCallback(async()=>{
        const caseId=chosen?.id||null;
        if(!alive.current||selectedCase.current!==caseId)return;
        const turn=++generation.current;
        const [next,engine]=await Promise.all([api('status'+(chosen?'?case_id='+chosen.id:'')),api('runtime-status')]);
        if(alive.current&&selectedCase.current===caseId&&generation.current===turn){setStatus(next);setRuntime(engine);}
      },[chosen?.id]);
      React.useEffect(()=>{let cancelled=false,timer;setStatus(null);
        const poll=async()=>{try{await refresh();}catch(e){if(!cancelled)setError(e.message);}finally{if(!cancelled)timer=setTimeout(poll,5000);}};void poll();
        return()=>{cancelled=true;++generation.current;clearTimeout(timer);};
      },[refresh]);
      async function act(task){setBusy(true);setError('');try{await task();await refresh();}catch(e){if(alive.current)setError(e.message);}finally{if(alive.current)setBusy(false);}}
      const states={empty:'尚未加入记忆',disabled:'已关闭',unconfigured:'增强服务未配置 · 使用本机记忆',pending:'待同步 · 使用本机记忆',syncing:'正在同步 · 本机记忆可用',ready:'增强记忆已同步',error:'增强服务暂不可用 · 使用本机记忆'};
      const runtimeStates={'not-installed':'增强引擎尚未准备',installing:'正在下载和准备增强引擎',starting:'增强引擎正在启动',ready:'增强引擎已启动',error:'增强引擎准备未完成',stopped:'增强引擎已停止',unavailable:'当前环境未提供一键准备'};
      const preparing=runtime&&['installing','starting'].includes(runtime.phase);
      return h('dialog',{ref:dialog,className:'qx-memory','aria-labelledby':'qx-memory-heading',onCancel:e=>{e.preventDefault();onClose();}},h('style',null,css),
        h('header',null,h('h2',{id:'qx-memory-heading'},'案件记忆'),h('button',{type:'button',onClick:onClose,'aria-label':'关闭案件记忆'},'关闭')),
        h('div',{className:'qx-memory-body'},
          h('p',null,'按案件保存你明确选择的记录。默认开启，可随时关闭；各案分别保存，不自动收录全部聊天。'),
          h('p',{className:'muted'},'记忆是办案提示，不是证据。请核对来源原文；启用增强服务后，选定的记忆片段会发送给当前配置的 DeepSeek 处理。'),
          error&&h('p',{className:'notice error',role:'alert'},error),notice&&h('p',{className:'notice',role:'status'},notice),
          h('div',{className:'row'},h('label',{className:'check'},h('input',{type:'checkbox',checked:status?.global_enabled??false,disabled:busy||!status,onChange:e=>{const enabled=e.target.checked;void act(()=>post('settings',{enabled}));}}),'启用案件记忆（全局）'),
            h('span',{className:'muted',role:'status'},status?(status.global_enabled?'已开启':'已关闭'):'正在读取状态…')),
          h('section',{'aria-label':'增强记忆服务'},h('p',{className:'muted',role:'status'},runtime?runtimeStates[runtime.phase]||'正在读取增强服务状态…':'正在读取增强服务状态…'),
            runtime&&runtime.phase!=='ready'&&runtime.phase!=='unavailable'&&h('button',{type:'button',disabled:busy||preparing,onClick:()=>act(async()=>{await post('prepare',{});setNotice('已开始在后台准备增强引擎，可以继续使用本机记忆。');})},preparing?'正在准备…':'一键准备增强记忆'),
            h('details',{className:'muted'},h('summary',null,'增强服务与本机记录'),h('p',null,'增强引擎首次准备需要下载组件。增强索引可重建，本机保存的选定记录与来源仍为依据；服务不可用时，页面继续提供本机查看与关键词检索。'))),
          h('section',{className:'section','aria-label':'选择案件'},h('form',{className:'row',onSubmit:e=>{e.preventDefault();setCaseOffset(0);setCaseSearch(caseQuery.trim());}},h('input',{type:'search',value:caseQuery,maxLength:300,onChange:e=>setCaseQuery(e.target.value),'aria-label':'查找案件',placeholder:'按案件名称查找'}),h('button',{type:'submit'},'查找案件')),
            h('label',{className:'field'},h('span',null,'当前案件'),h('select',{'aria-label':'当前案件',className:'case-select',value:chosen?.id||'',disabled:busy,onChange:e=>{setStatus(null);setChosen(cases.cases.find(item=>item.id===e.target.value)||null);setNotice('');setError('');}},h('option',{value:''},'请选择案件'),chosen&&!cases.cases.some(item=>item.id===chosen.id)&&h('option',{value:chosen.id},chosen.title),cases.cases.map(item=>h('option',{key:item.id,value:item.id},`${item.title} · ${item.id.slice(0,8)}`)))),
            cases.total>20&&h('div',{className:'pager'},h('button',{type:'button',disabled:caseOffset===0,onClick:()=>setCaseOffset(Math.max(0,caseOffset-20))},'上一页案件'),h('button',{type:'button',disabled:cases.next_offset==null,onClick:()=>setCaseOffset(cases.next_offset)},'下一页案件')),
            !cases.total&&h('p',{className:'muted'},'没有找到案件。请先在办案流程中建立案件，再选择要保存的记录。')),
          chosen&&h(React.Fragment,null,h('div',{className:'row'},h('label',{className:'check'},h('input',{type:'checkbox',checked:status?.case_enabled??false,disabled:busy||!status||!status.global_enabled,onChange:e=>{const enabled=e.target.checked;void act(()=>post('settings',{case_id:chosen.id,enabled}));}}),'本案使用记忆'),
            h('span',{className:'muted',role:'status'},status?states[status.sync_state]||'正在读取本案状态…':'正在读取本案状态…'),
            h('button',{type:'button',disabled:busy||!status?.service_configured,onClick:()=>act(()=>post('sync',{case_id:chosen.id}))},'重试同步')),
            status?.pending_cleanup>0&&h('p',{className:'notice',role:'status'},`有 ${status.pending_cleanup} 份旧增强索引待清理。删除或修订已在本机生效，旧索引清理尚未确认。`),
            status?.last_error&&h('p',{className:'notice error'},status.last_error),
            h(CaseMemories,{key:chosen.id,caseId:chosen.id,enabled:Boolean(status?.enabled),onStatus:refresh})),
          !chosen&&h('p',{className:'empty'},'选择案件后查看该案记忆和可选来源。')));
    };
  }
  const MemoryPanel=createMemoryView(React);
  function WechatPanel({onClose}){
    const dialog=React.useRef(null),alive=React.useRef(true),refreshVersion=React.useRef(0),actionRunning=React.useRef(false);
    const [state,setState]=React.useState(null),[settings,setSettings]=React.useState(null);
    const [selected,setSelected]=React.useState(''),[busy,setBusy]=React.useState(false);
    const [error,setError]=React.useState(''),[notice,setNotice]=React.useState(''),[code,setCode]=React.useState('');
    async function api(path,options={}){
      const response=await fetch('/qx-wechat/'+path,{credentials:'same-origin',...options});
      if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('连接已失效，请从“工作台 → 重新连接”恢复。');
      const value=await response.json();if(!response.ok)throw new Error(value.error||'操作未完成，请重试。');return value;
    }
    const refresh=React.useCallback(async(signal)=>{
      const version=++refreshVersion.current;
      const [next,options]=await Promise.all([api('state',{signal}),api('settings',{signal})]);
      if(alive.current&&version===refreshVersion.current){setState(next);setSettings(options);setSelected(previous=>previous||next.sessionId||'');}
    },[]);
    React.useEffect(()=>{
      alive.current=true;const element=dialog.current,returnFocus=document.activeElement,controller=new AbortController();let timer;
      element.showModal();
      const poll=async()=>{
        try{if(!actionRunning.current)await refresh(controller.signal)}catch(e){if(!controller.signal.aborted)setError(e.message)}
        finally{if(!controller.signal.aborted)timer=setTimeout(poll,2500)}
      };
      void poll();
      return()=>{alive.current=false;controller.abort();clearTimeout(timer);element.close();if(returnFocus?.isConnected)returnFocus.focus();};
    },[refresh]);
    async function run(action,extra={}){
      if(actionRunning.current||!settings)return;actionRunning.current=true;refreshVersion.current++;setBusy(true);setError('');setNotice('');
      try{
        const result=await api('action',{method:'POST',headers:{'content-type':'application/json','x-qx-token':settings.csrf},body:JSON.stringify({action,...extra})});
        if(!alive.current)return;
        if(action==='session'||action==='new-session')setSelected(result.sessionId);
        if(action==='verify')setCode('');
        await refresh();
        if(alive.current)setNotice(action==='new-session'?'已新建会话，微信将使用这个会话。':action==='session'?'已切换会话，之后的微信消息将进入所选会话。':action==='cancel'?'已取消扫码，可恢复原微信连接。':'');
      }catch(e){if(alive.current)setError(e.message)}finally{actionRunning.current=false;if(alive.current)setBusy(false)}
    }
    const scanning=state?.login&&!['confirmed','cancelled','error','give_up'].includes(state.login.status);
    const processing=state?.batching?.active||state?.batching?.pendingMessages>0;
    const sessions=settings?.sessions||[];
    const bound=sessions.find(row=>row.id===state?.sessionId);
    const titles=new Map();for(const row of sessions)titles.set(row.title,(titles.get(row.title)||0)+1);
    const scanText=state?.login?.status==='activating'?'手机已确认，正在连接新微信…':state?.login?.verifyCodeNeeded?'请填写手机显示的验证码。':state?.login?.status==='scaned'?'已扫码，请在手机上确认连接。':'请使用要连接的微信扫描二维码，并在手机确认。';
    const closeIcon=h('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.6,'aria-hidden':true},h('path',{d:'m6 6 12 12M18 6 6 18',strokeLinecap:'round'}));
    return h('dialog',{className:'qx-wx',ref:dialog,'aria-labelledby':'qx-wx-title',onCancel:e=>{e.preventDefault();onClose()},onClick:e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose()}}},
      h('header',{className:'qx-wx-head'},h('h2',{id:'qx-wx-title'},'微信连接'),h('button',{type:'button',className:'qx-wx-close','aria-label':'关闭微信连接',onClick:onClose},closeIcon)),
      h('div',{className:'qx-wx-body'},
        h('div',{className:'qx-wx-status',role:'status'},h('span',{className:'qx-wx-dot'+(state?.connected?' connected':''),'aria-hidden':true}),h('strong',null,!state?'正在读取连接状态…':state.connected?'微信已连接':scanning?'等待扫码确认':state.owner?'微信接收已暂停':'尚未连接微信')),
        h('p',{className:'qx-wx-muted'},'用微信发送文字、图片和文件，在工作台中继续处理。'),
        state?.owner&&h('p',{className:'qx-wx-owner'},'当前微信：',state.owner),
        h('section',{className:'qx-wx-section'},
          h('label',{htmlFor:'qx-wx-session'},'微信使用的会话'),
          h('div',{className:'qx-wx-session-row'},h('select',{id:'qx-wx-session',value:selected,disabled:busy||!settings||scanning||processing,onChange:e=>setSelected(e.target.value)},
            !sessions.some(row=>row.id===selected)&&h('option',{value:selected},!settings?'正在读取会话…':sessions.length?'当前会话暂不可选':'暂无会话，请新建'),
            sessions.map((row,index)=>h('option',{value:row.id,key:row.id},row.title+(titles.get(row.title)>1?' · '+(index+1):'')))),
            h('button',{type:'button',disabled:busy||scanning||processing||!sessions.some(row=>row.id===selected)||selected===state?.sessionId,onClick:()=>run('session',{sessionId:selected})},'切换会话')),
          h('div',{className:'qx-wx-session-foot'},h('span',{className:'qx-wx-muted'},bound?'当前：'+bound.title:'新建后会自动关联微信。'),h('button',{type:'button',className:'qx-wx-text',disabled:busy||!settings||scanning||processing,onClick:()=>run('new-session')},'新建会话')),
          processing&&h('p',{className:'qx-wx-muted'},'微信消息正在收集或处理，完成后即可切换。')),
        scanning?h('section',{className:'qx-wx-scan','aria-label':'微信扫码'},
          state.login.qrImage&&h('img',{src:state.login.qrImage,alt:'微信连接二维码',width:208,height:208}),
          h('p',{role:'status'},scanText),
          state.login.verifyCodeNeeded&&h('form',{className:'qx-wx-verify',onSubmit:e=>{e.preventDefault();void run('verify',{code:code.trim()})}},h('label',{htmlFor:'qx-wx-code'},'手机验证码'),h('input',{id:'qx-wx-code',value:code,inputMode:'numeric',autoComplete:'one-time-code',onChange:e=>setCode(e.target.value)}),h('button',{disabled:busy||!code.trim(),type:'submit'},'提交验证码')),
          h('button',{type:'button',disabled:busy||state.login.status==='activating',onClick:()=>run('cancel')},'取消扫码')):
          h('div',{className:'qx-wx-actions'},
            h('button',{type:'button',className:'qx-wx-primary',disabled:busy||!settings||processing,onClick:()=>run(state?.owner?'switch-account':'login')},busy?'正在处理…':state?.owner?'重新扫码切换微信':'扫码连接微信'),
            state?.owner&&h('button',{type:'button',disabled:busy||!settings,onClick:()=>run(state.connected?'pause':'resume')},state.connected?'暂停接收':'恢复原微信连接')),
        h('p',{className:'qx-wx-muted qx-wx-help'},scanning?'重新扫码期间暂停接收。取消后可恢复原微信。':'只接收当前连接微信的私聊；重新扫码可以更换微信。'),
        notice&&h('p',{className:'qx-wx-notice',role:'status'},notice),
        (error||state?.lastError||state?.login?.error)&&h('div',{className:'qx-wx-error',role:'alert'},h('p',null,error||state?.lastError||state?.login?.error),h('button',{type:'button',disabled:busy,onClick:()=>{setError('');void refresh().catch(e=>setError(e.message))}},'刷新状态'))));
  }
  function FeishuPanel({onClose}){
    const dialog=React.useRef(null),alive=React.useRef(true),running=React.useRef(false),version=React.useRef(0);
    const [state,setState]=React.useState(null),[settings,setSettings]=React.useState(null),[selected,setSelected]=React.useState('');
    const [appId,setAppId]=React.useState(''),[secret,setSecret]=React.useState(''),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[notice,setNotice]=React.useState('');
    async function api(path,options={}){
      const response=await fetch('/qx-feishu/'+path,{credentials:'same-origin',...options});
      if(!response.headers.get('content-type')?.includes('application/json'))throw Error('连接已失效，请重新连接工作台。');
      const value=await response.json();if(!response.ok)throw Error(value.error||'飞书连接未完成，请重试。');return value;
    }
    const refresh=React.useCallback(async(signal)=>{
      const stamp=++version.current,[next,options]=await Promise.all([api('state',{signal}),api('settings',{signal})]);
      if(!alive.current||stamp!==version.current)return;
      setState(next);setSettings(options);setAppId(previous=>previous||next.appId||'');
      setSelected(previous=>next.configured?next.sessionId:previous||next.sessionId||(options.sessions.some(row=>row.id===document.documentElement.dataset.qxSessionId)?document.documentElement.dataset.qxSessionId:options.sessions[0]?.id)||'');
    },[]);
    React.useEffect(()=>{
      alive.current=true;const element=dialog.current,focus=document.activeElement,controller=new AbortController();let timer;
      element.showModal();const poll=async()=>{try{if(!running.current)await refresh(controller.signal)}catch(e){if(!controller.signal.aborted)setError(e.message)}finally{if(!controller.signal.aborted)timer=setTimeout(poll,2500)}};void poll();
      return()=>{alive.current=false;controller.abort();clearTimeout(timer);element.close();if(focus?.isConnected)focus.focus();};
    },[refresh]);
    async function run(action,extra={}){
      if(running.current||!settings)return;running.current=true;version.current++;setBusy(true);setError('');setNotice('');
      try{
        const result=await api('action',{method:'POST',headers:{'content-type':'application/json','x-qx-token':settings.csrf},body:JSON.stringify({action,...extra})});
        if(!alive.current)return;
        if(action==='connect'||action==='clear')setSecret('');
        if(result.sessionId)setSelected(result.sessionId);
        if(action==='clear')setAppId('');
        await refresh();if(alive.current)setNotice(action==='session'?'已切换会话，之后的飞书消息进入所选会话。':action==='clear'?'已清除连接，可重新配置并配对。':'');
      }catch(e){if(alive.current)setError(e.message)}finally{running.current=false;if(alive.current)setBusy(false)}
    }
    const sessions=settings?.sessions||[],processing=state?.batching?.active||state?.batching?.pendingMessages>0;
    return h('dialog',{ref:dialog,className:'qx-wx','aria-labelledby':'qx-feishu-title',onCancel:e=>{e.preventDefault();onClose()}},
      h('header',{className:'qx-wx-head'},h('h2',{id:'qx-feishu-title'},'飞书连接'),h('button',{type:'button',className:'qx-wx-close','aria-label':'关闭飞书连接',onClick:onClose},'×')),
      h('div',{className:'qx-wx-body'},
        h('div',{className:'qx-wx-status',role:'status'},h('span',{className:'qx-wx-dot'+(state?.connected?' connected':'')}),h('strong',null,!state?'正在读取连接状态…':state.connected?'飞书已连接':state.configured?'接收已暂停':'尚未连接飞书')),
        h('p',{className:'qx-wx-muted'},'在飞书发送消息、合同，与程序共用对话。粘贴飞书文档链接也可读取并分析。'),
        h('section',{className:'qx-wx-section'},h('label',{htmlFor:'qx-feishu-session'},'飞书使用的会话'),
          h('select',{id:'qx-feishu-session',value:selected,disabled:busy||!settings||processing,onChange:e=>{const id=e.target.value;if(state?.configured)void run('session',{sessionId:id});else setSelected(id)}},
            !sessions.some(row=>row.id===selected)&&h('option',{value:selected},sessions.length?'请选择会话':'请先开始一个对话'),sessions.map(row=>h('option',{key:row.id,value:row.id},row.title))),
          processing&&h('p',{className:'qx-wx-muted'},'消息正在处理，完成后即可切换会话。')),
        h('form',{className:'qx-feishu-fields',onSubmit:e=>{e.preventDefault();void run('connect',{appId:appId.trim(),...(secret?{appSecret:secret}:{}),sessionId:selected})}},
          h('label',{htmlFor:'qx-feishu-app-id'},'App ID'),h('input',{id:'qx-feishu-app-id',value:appId,disabled:busy||processing,autoComplete:'off',spellCheck:false,onChange:e=>setAppId(e.target.value)}),
          h('label',{htmlFor:'qx-feishu-secret'},'App Secret'),h('input',{id:'qx-feishu-secret',type:'password',value:secret,disabled:busy||processing,autoComplete:'new-password',placeholder:state?.configured?'已安全保存，留空保持原值':'填写飞书应用密钥',onChange:e=>setSecret(e.target.value)}),
          h('div',{className:'qx-wx-actions'},h('button',{type:'submit',className:'qx-wx-primary',disabled:busy||!settings||processing||!appId.trim()||!selected||(!state?.configured&&!secret)},busy?'正在处理…':'保存并连接'),
            state?.configured&&h('button',{type:'button',disabled:busy,onClick:()=>run(state.paused?'resume':'pause')},state.paused?'恢复连接':'暂停接收'))),
        state?.pairing&&h('p',{className:'qx-wx-notice',role:'status'},'请在飞书私聊机器人发送：',h('strong',null,'连接 '+state.pairing.code),'（5 分钟内有效，仅需一次）。'),
        state?.owner?h('p',{className:'qx-wx-muted'},'已绑定本人，仅接收本人的私聊。'):state?.configured&&!state?.pairing&&h('button',{type:'button',disabled:busy,onClick:()=>run('pair')},'生成配对码'),
        h('details',null,h('summary',null,'首次连接说明'),h('p',{className:'qx-wx-muted'},'在飞书开放平台创建企业自建应用，启用机器人，选择长连接并订阅接收消息事件；授予消息、文件与云文档读取权限，发布应用。需要读取的文档须向应用授权。程序需保持运行。')),
        state?.configured&&h('button',{type:'button',className:'qx-wx-text',disabled:busy||processing,onClick:()=>run('clear')},'清除连接并重新配对'),
        notice&&h('p',{className:'qx-wx-notice',role:'status'},notice),
        (error||state?.lastError)&&h('p',{className:'qx-wx-error',role:'alert'},error||state.lastError)));
  }
  class KnowledgeBoundary extends React.Component{
    constructor(props){super(props);this.state={failed:false,message:''};}
    static getDerivedStateFromError(error){return {failed:true,message:String(error?.message||error)};}
    componentDidCatch(error){console.error('群兴知识库界面错误',error);}
    render(){return this.state.failed?h('div',{role:'alert',style:{padding:12,overflowWrap:'anywhere'}},
      h('p',null,'知识库界面未能显示。'),
      h('button',{type:'button',onClick:()=>this.setState({failed:false,message:''})},'重试'),
      h('button',{type:'button',onClick:this.props.onClose},'关闭'),
      h('details',null,h('summary',null,'查看错误信息'),h('pre',{style:{whiteSpace:'pre-wrap'}},this.state.message))):this.props.children;}
  }
  const styles=`
    [data-slot="sidebar"] nav:has([data-slot="sidebar.panellist"]){display:none}
  .qx-wordmark{font-family:inherit;font-size:16px;font-weight:600;letter-spacing:.02em;white-space:nowrap}
  .qx-brand-compact{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:34px}
  .qx-brand-logo{display:block;width:100%;height:100%;object-fit:contain}
  [data-slot="sidebar"] :has(> span > .qx-brand-compact){min-height:var(--qx-ui-control-height)}
  span:has(> span > [data-slot="sidebar.brand.mark"]){min-height:var(--qx-ui-control-height)}
    .qx-feishu-fields{display:grid;gap:var(--qx-ui-space-2);margin-bottom:var(--qx-ui-space-4)}.qx-feishu-fields input{width:100%;min-width:0}.qx-feishu-fields .qx-wx-actions{margin-top:var(--qx-ui-space-2)}
    .qx-sidebar-account{width:100%;min-width:0}
    .qx-balance-heading>span,.qx-balance-values>span{white-space:nowrap}
    /* Short windows keep the business entries and history reachable by scrolling the sidebar. */
    @media(max-height:620px){
      .hHd-Xa_root{overflow-y:auto}
      .hHd-Xa_root:not(.hHd-Xa_collapsed) .hHd-Xa_regionArea{flex:1 0 360px;min-height:360px}
      .hHd-Xa_root.hHd-Xa_collapsed .hHd-Xa_regionArea{flex:1 0 220px;min-height:220px}
    }

    .qx-upgrade{display:flex;align-items:center;gap:10px;width:calc(100% - 8px);min-height:var(--qx-ui-control-height);margin:0 var(--qx-ui-space-1) 6px;padding:var(--qx-ui-space-2) 10px;border:1px solid var(--qx-ui-warning);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-warning-bg);color:var(--qx-ui-warning);font-family:inherit;font-size:14px;font-weight:600;line-height:20px;cursor:pointer}
    .qx-upgrade:hover{background:var(--qx-ui-warning-bg)}.qx-upgrade:focus-visible,.qx-update-panel button:focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:2px}
    .qx-sidebar-account-compact .qx-upgrade{width:36px;margin:0 0 6px;justify-content:center;padding:var(--qx-ui-space-2)}
    .qx-update-panel{position:fixed;inset:auto auto 100px 250px;width:324px;max-width:calc(100vw - 24px);max-height:calc(100vh - 40px);margin:0;padding:18px;border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-bg);color:var(--qx-ui-text);font:14px/1.65 var(--qx-ui-font);overflow:auto}
    .qx-update-panel p{margin:var(--qx-ui-space-3) 0}.qx-update-heading{display:flex;align-items:center;justify-content:space-between;gap:var(--qx-ui-space-3)}.qx-update-heading strong{font-size:17px}.qx-update-muted{color:var(--qx-ui-muted);font-size:12px}.qx-update-notes{white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}.qx-update-panel progress{width:100%;height:8px;accent-color:var(--qx-ui-warning)}.qx-update-error{color:var(--qx-ui-danger)}.qx-update-actions{display:flex;flex-wrap:wrap;gap:var(--qx-ui-space-2);margin-top:18px}.qx-update-panel button{font:inherit;padding:6px 10px;min-height:var(--qx-ui-control-height);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);color:inherit;cursor:pointer}.qx-update-panel button:hover:enabled{background:var(--qx-ui-hover)}.qx-update-panel button:disabled{opacity:.55;cursor:default}.qx-update-heading button{border:0;font-size:12px}
    .qx-other-functions button{box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;min-height:var(--qx-ui-control-height);padding:var(--qx-ui-space-2);border:0;border-radius:var(--qx-ui-radius-sm);background:transparent;color:var(--qx-ui-text);font:14px/20px var(--qx-ui-font);text-align:start;cursor:pointer}
    .qx-other-functions button:hover:enabled,.qx-other-functions button[aria-expanded=true]{background:var(--qx-ui-hover)}
    .qx-other-functions button:disabled{color:var(--qx-ui-muted);cursor:default}
    .qx-other-functions svg{flex:none}
    .qx-other-functions .qx-more-trigger{width:calc(100% - 8px);margin:0 var(--qx-ui-space-1)}
    .qx-more-chevron{margin-left:auto;color:var(--qx-ui-muted)}
    .qx-more-trigger[aria-expanded=true] .qx-more-chevron{transform:rotate(180deg)}
    .qx-more-popover{
      position:fixed;inset:auto;margin:0;position-area:top span-right;position-try-fallbacks:flip-block;position-try-order:most-height;align-self:end;justify-self:start;
      box-sizing:border-box;width:clamp(176px,anchor-size(width),240px);max-width:calc(100vw - 16px);max-height:100%;overflow:auto;padding:var(--qx-ui-space-1);
      border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-surface);box-shadow:var(--qx-ui-shadow);color:var(--qx-ui-text)
    }
    .qx-more-popover button{padding-inline:var(--qx-ui-space-3)}
    .qx-more-popover button:focus-visible{outline-offset:-2px}
    .qx-sidebar-account-compact{width:36px}
    .qx-sidebar-account-compact .qx-more-trigger{width:36px;justify-content:center;margin:0}
    .qx-balance{box-sizing:border-box;width:100%;padding:10px var(--qx-ui-space-3) var(--qx-ui-space-2);color:var(--qx-ui-text);font-family:inherit}
    .qx-balance-heading{display:flex;align-items:center;justify-content:space-between;gap:var(--qx-ui-space-2);color:var(--qx-ui-muted);font-size:12px;line-height:20px}
    .qx-balance-values{display:flex;flex-wrap:wrap;gap:var(--qx-ui-space-1) var(--qx-ui-space-3);margin-top:2px;font-size:15px;line-height:24px;font-weight:500;font-variant-numeric:tabular-nums}
    .qx-balance-notice{margin-top:2px;color:var(--qx-ui-muted);font-size:12px;line-height:18px}
    .qx-balance-refresh{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:var(--qx-ui-radius-sm);background:transparent;color:var(--qx-ui-muted);cursor:pointer;transition:background-color 160ms ease-out}
    .qx-balance-refresh:hover:not(:disabled){background:var(--qx-ui-hover)}
    .qx-balance-refresh:focus-visible{outline:2px solid var(--qx-ui-accent);outline-offset:2px}
    .qx-balance-refresh:disabled{opacity:.45;cursor:wait}
    .qx-balance-compact{width:36px;padding:var(--qx-ui-space-1)}
    @media(prefers-reduced-motion:reduce){.qx-balance-refresh{transition:none}}
    .qx-wx{box-sizing:border-box;width:min(540px,calc(100vw - 32px));max-height:calc(100vh - 48px);padding:0;border:0;border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-bg);color:var(--qx-ui-text);font-family:inherit;font-size:14px;line-height:1.6;box-shadow:var(--qx-ui-shadow);overflow:auto}
    .qx-wx::backdrop{background:var(--qx-ui-backdrop)}.qx-wx *{box-sizing:border-box}.qx-wx p{margin:var(--qx-ui-space-2) 0}.qx-wx h2{font:inherit;font-size:19px;font-weight:600;margin:0}.qx-wx-head{display:flex;align-items:center;justify-content:space-between;padding:22px 26px 14px}.qx-wx-body{padding:0 26px var(--qx-ui-space-5)}.qx-wx button,.qx-wx select,.qx-wx input{font:inherit;color:inherit;min-height:var(--qx-ui-control-height);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);padding:7px var(--qx-ui-space-3)}.qx-wx button{cursor:pointer;white-space:nowrap}.qx-wx button:hover:enabled{background:var(--qx-ui-hover)}.qx-wx button:disabled{opacity:.5;cursor:default}.qx-wx select:disabled{opacity:.65}.qx-wx button:focus-visible,.qx-wx select:focus-visible,.qx-wx input:focus-visible{outline:2px solid var(--qx-ui-accent);outline-offset:2px}.qx-wx .qx-wx-close{display:grid;place-items:center;min-height:32px;width:32px;padding:0;border:0;background:transparent}.qx-wx-status{display:flex;gap:9px;align-items:center}.qx-wx-dot{width:8px;height:8px;border-radius:50%;background:var(--qx-ui-muted)}.qx-wx-dot.connected{background:var(--qx-ui-success)}.qx-wx-muted{color:var(--qx-ui-muted);font-size:13px}.qx-wx-owner{font-size:12px;color:var(--qx-ui-muted);overflow-wrap:anywhere}.qx-wx-section{margin:var(--qx-ui-space-5) 0;padding-top:20px;border-top:1px solid var(--qx-ui-border)}.qx-wx-section label{display:block;font-weight:500;margin-bottom:9px}.qx-wx-session-row{display:flex;gap:var(--qx-ui-space-2)}.qx-wx select{flex:1;min-width:0;width:100%;text-overflow:ellipsis}.qx-wx-session-foot{display:flex;align-items:center;justify-content:space-between;gap:var(--qx-ui-space-3);margin-top:6px}.qx-wx-session-foot span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qx-wx .qx-wx-text{border:0;padding:5px 0;background:transparent;color:var(--qx-ui-accent)}.qx-wx-actions{display:flex;flex-wrap:wrap;gap:10px}.qx-wx p.qx-wx-help{margin-top:var(--qx-ui-space-3)}.qx-wx-scan{text-align:center;padding:var(--qx-ui-space-4) 0;background:var(--qx-ui-hover);border-radius:var(--qx-ui-radius-md)}.qx-wx-scan img{display:block;margin:0 auto;background:#fff;max-width:100%;object-fit:contain}.qx-wx-verify{display:flex;flex-wrap:wrap;gap:var(--qx-ui-space-2);padding:var(--qx-ui-space-2) var(--qx-ui-space-4) var(--qx-ui-space-4);text-align:left}.qx-wx-verify label{width:100%}.qx-wx-verify input{flex:1;min-width:80px;width:150px}.qx-wx-notice{color:var(--qx-ui-muted)}.qx-wx-error{margin-top:var(--qx-ui-space-4);color:var(--qx-ui-danger);overflow-wrap:anywhere}.qx-wx-error p{white-space:pre-wrap}.qx-wx-error button{color:inherit}.qx-wx ::selection{background:var(--qx-ui-selection)}.qx-wx input{caret-color:var(--qx-ui-accent)}
    @media(max-width:500px){.qx-wx-head{padding:18px 18px var(--qx-ui-space-3)}.qx-wx-body{padding:0 18px 20px}.qx-wx-actions{flex-direction:column}.qx-wx{max-height:calc(100dvh - 24px)}}
  `;
  function RefreshIcon(){return h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.6,'aria-hidden':true},h('path',{d:'M19 8a8 8 0 1 0 1 7M19 3v5h-5',strokeLinecap:'round',strokeLinejoin:'round'}));}
  function UpdateEntry({wide}){
    const [state,setState]=React.useState(null),[open,setOpen]=React.useState(false);
    const panel=React.useRef(null),button=React.useRef(null);
    React.useEffect(()=>{
      const bridge=window.__QX_UPDATES__;if(!bridge)return;
      let alive=true;const update=value=>{if(alive)setState(value)};
      const unsubscribe=bridge.subscribe(update);bridge.read().then(update).catch(()=>{});
      const show=()=>setOpen(true);window.addEventListener('qx-open-update',show);
      return()=>{alive=false;unsubscribe();window.removeEventListener('qx-open-update',show)};
    },[]);
    React.useEffect(()=>{
      if(!open||!panel.current)return;
      const element=panel.current,anchor=button.current?.getBoundingClientRect();
      element.style.left=Math.max(12,Math.min(window.innerWidth-348,anchor?anchor.right+10:24))+'px';
      element.showPopover();
      const closed=event=>{if(event.newState==='closed')setOpen(false)};
      element.addEventListener('toggle',closed);
      return()=>{element.removeEventListener('toggle',closed);if(element.matches(':popover-open'))element.hidePopover()};
    },[open]);
    if(!state)return null;
    const busy=['checking','downloading','cancelling','confirming','installing'].includes(state.phase);
    const available=Boolean(state.availableVersion);
    const act=action=>{window.__QX_UPDATES__.act(action).then(value=>{if(value)setState(value)}).catch(()=>setState(previous=>({...previous,error:'操作未完成，请重试。'})))};
    const format=bytes=>(bytes/1024/1024).toFixed(1)+' MB';
    const label=state.phase==='downloading'?'下载中 '+Math.floor(state.progress)+'%':state.ready?'安装升级':'升级';
    return h(React.Fragment,null,
      available&&h('button',{ref:button,type:'button',className:'qx-upgrade','aria-label':label,'aria-expanded':open,title:'有新版本 '+state.availableVersion,onClick:()=>setOpen(!open)},
        h('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,'aria-hidden':true},h('path',{d:'M12 17V4m-5 5 5-5 5 5M5 16v5h14v-5',strokeLinecap:'round',strokeLinejoin:'round'})),wide&&h('span',null,label)),
      open&&h('section',{ref:panel,popover:'auto',className:'qx-update-panel','aria-label':'软件更新'},
        h('div',{className:'qx-update-heading'},h('strong',null,available?'新版本 '+state.availableVersion:'软件更新'),h('button',{type:'button','aria-label':'关闭更新面板',onClick:()=>setOpen(false)},'关闭')),
        h('p',{className:'qx-update-muted'},'当前版本 '+state.version+' · 可继续使用旧版'),
        state.notes&&h('p',{className:'qx-update-notes'},state.notes),
        state.phase==='checking'&&h('p',{role:'status'},'正在检查更新…'),
        state.phase==='idle'&&h('p',{role:'status'},'当前已是最新版本。'),
        state.phase==='available'&&h('p',null,'优先下载变化部分，无法完成时自动下载完整安装包。完成后由你决定何时安装。'),
        ['downloading','cancelling'].includes(state.phase)&&h('div',null,h('progress',{max:100,value:state.progress,'aria-label':'更新下载进度'}),h('p',{role:'status'},state.phase==='cancelling'?'正在取消…':state.downloadMode==='retry'?'连接中断，正在重新尝试增量下载…':state.total?(state.downloadMode==='full'?'已改为完整安装包：':'')+format(state.transferred)+' / '+format(state.total):'正在准备更新…')),
        state.ready&&h('p',null,'更新已下载并校验，可稍后安装。'),
        state.phase==='installing'&&h('p',{role:'status'},'正在关闭后台并启动安装…'),
        state.error&&h('p',{className:'qx-update-error',role:'alert'},state.error),
        h('div',{className:'qx-update-actions'},
          state.phase==='downloading'?h('button',{type:'button',onClick:()=>act('cancel')},'取消下载'):
          state.ready?h('button',{type:'button',disabled:busy,onClick:()=>act('install')},'安装并重启'):
          available?h('button',{type:'button',disabled:busy,onClick:()=>act('download')},state.phase==='error'?'重试下载':'下载更新'):
          h('button',{type:'button',disabled:busy,onClick:()=>act('check')},'重新检查'),
          h('button',{type:'button',onClick:()=>setOpen(false)},'稍后再说'))));
  }
  function createComponentEntry(React){
    const h=React.createElement;
    const labels={idle:'首次使用时下载',cached:'已下载，使用前校验',checking:'正在检查组件…',connecting:'正在连接下载服务…',downloading:'正在下载组件',verifying:'下载完成，正在校验…',installing:'正在安装组件…',cancelling:'正在取消，请稍候…',cancelled:'已取消准备',ready:'组件已就绪',error:'组件准备未完成',unavailable:'组件暂不可用',external:'自定义环境，调用时检查'};
    const css=`.qx-components{position:fixed;inset:0;width:min(440px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;margin:auto;padding:var(--qx-ui-space-5);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-md);background:var(--qx-ui-bg);color:var(--qx-ui-text);font:14px/1.65 var(--qx-ui-font);box-sizing:border-box}.qx-components::backdrop{background:var(--qx-ui-backdrop)}.qx-components h2{font-size:19px;margin:0}.qx-components p{margin:10px 0;overflow-wrap:anywhere}.qx-components header,.qx-component-actions{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}.qx-components button,.qx-component-notice button{font:inherit;min-height:var(--qx-ui-control-height);border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);padding:6px var(--qx-ui-space-3);background:var(--qx-ui-bg);color:inherit;cursor:pointer}.qx-components button:disabled{opacity:.6;cursor:default}.qx-components button:focus-visible,.qx-component-notice button:focus-visible{outline:2px solid var(--qx-ui-accent);outline-offset:2px}.qx-components progress{width:100%;height:12px;accent-color:var(--qx-ui-accent)}.qx-component-muted{color:var(--qx-ui-muted)}.qx-component-error{color:var(--qx-ui-danger)}.qx-component-notice{position:fixed;right:16px;bottom:16px;z-index:1000;width:min(360px,calc(100vw - 32px));padding:14px var(--qx-ui-space-4);box-sizing:border-box;border:1px solid var(--qx-ui-border);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);color:var(--qx-ui-text);box-shadow:var(--qx-ui-shadow);font:14px/1.6 var(--qx-ui-font)}.qx-component-notice p{margin:0 0 10px;overflow-wrap:anywhere}.qx-component-notice button{min-height:32px}.qx-component-block{border-top:1px solid var(--qx-ui-border);margin:var(--qx-ui-space-4) 0;padding-top:var(--qx-ui-space-4)}`;
    const format=bytes=>(bytes/1024/1024).toFixed(1)+' MB';
    function NativeComputerUse({form}){
      const {status,value,writable}=React.useSyncExternalStore(listener=>form.subscribe(listener),()=>form.getSnapshot());
      const [saving,setSaving]=React.useState(false),[error,setError]=React.useState(false);
      if(status==='unavailable')return null;
      async function change(enabled){
        setSaving(true);setError(false);
        try{if(!await form.set('enabled',enabled))setError(true)}
        catch{setError(true)}
        finally{setSaving(false)}
      }
      return h('section',{className:'qx-component-block'},
        h('label',null,h('input',{type:'checkbox',checked:value?.enabled===true,
          disabled:status!=='ready'||!writable||saving,onChange:event=>void change(event.target.checked),
          'aria-describedby':'qx-native-cua-note',style:{accentColor:'var(--qx-ui-accent)'}}),' ',h('strong',null,'原生电脑操作')),
        h('p',{id:'qx-native-cua-note',className:'qx-component-muted'},'普通对话可请求操作应用，首次访问仍需授权。案件会话不开放此工具。关闭此项不影响其他桌面工具。'),
        error&&h('p',{role:'alert',className:'qx-component-error'},'未能保存原生电脑操作设置，请重试。'));
    }
    return function ComponentEntry({open,onOpen,onClose,forms}){
      const [state,setState]=React.useState(null),[problem,setProblem]=React.useState('');
      const [offline,setOffline]=React.useState(!navigator.onLine),[restored,setRestored]=React.useState(false),[acting,setActing]=React.useState(false),[dismissed,setDismissed]=React.useState('');
      const panel=React.useRef(null),refresh=React.useRef(()=>{}),alive=React.useRef(false),serial=React.useRef(0),mutating=React.useRef(false);
      async function request(action,signal){
        const response=await fetch('/api/qx-components/'+action,{method:action==='status'?'GET':'POST',credentials:'same-origin',signal,headers:{'x-qx-components':'1'}});
        if(response.status===401||response.status===403)throw Error('工作台连接已失效，请在“工作台”菜单中重新连接。');
        if(response.status===404)throw Error('当前会话未启用组件服务，请检查功能设置或重新连接工作台。');
        if(!response.ok)throw Error('组件服务暂时无法连接，请重试。');
        return await response.json();
      }
      React.useEffect(()=>{
        alive.current=true;let timer;const controller=new AbortController();
        refresh.current=async()=>{
          if(controller.signal.aborted||mutating.current)return;
          const order=++serial.current;
          try{const next=await request('status',AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]));if(alive.current&&order===serial.current){setState(next);setProblem('')}}
          catch(error){if(alive.current&&order===serial.current&&!controller.signal.aborted)setProblem(error.name==='TimeoutError'?'组件状态读取超时，请重试。':error.message==='Failed to fetch'?'暂时无法读取本机组件状态，请重试。':error.message)}
        };
        const tick=async()=>{if(document.visibilityState!=='hidden')await refresh.current();if(!controller.signal.aborted)timer=setTimeout(tick,1200)};
        const disconnected=()=>{setOffline(true);setRestored(false)};
        const connected=()=>{setOffline(false);setRestored(true);void refresh.current()};
        const visible=()=>{if(document.visibilityState==='visible')void refresh.current()};
        window.addEventListener('offline',disconnected);window.addEventListener('online',connected);document.addEventListener('visibilitychange',visible);void tick();
        return()=>{alive.current=false;controller.abort();clearTimeout(timer);window.removeEventListener('offline',disconnected);window.removeEventListener('online',connected);document.removeEventListener('visibilitychange',visible)};
      },[]);
      React.useEffect(()=>{
        if(!open)return;const element=panel.current;element.showModal();void refresh.current();
        return()=>{if(element.open)element.close()};
      },[open]);
      async function act(action){
        if(mutating.current)return;mutating.current=true;serial.current++;setActing(true);setProblem('');setRestored(false);
        setState(previous=>previous?{...previous,busy:true,phase:action==='cancel'?'cancelling':'checking',error:''}:previous);
        try{const next=await request(action,AbortSignal.timeout(10000));if(alive.current)setState(next)}
        catch(error){if(alive.current)setProblem(error.name==='TimeoutError'?'请求超时，正在核对后台状态。请勿重复点击。':error.message==='Failed to fetch'?'请求未能送达，请检查连接后重试。':error.message)}
        finally{mutating.current=false;if(alive.current){setActing(false);void refresh.current()}}
      }
      const busy=Boolean(state?.busy),retry=['error','cancelled'].includes(state?.phase),ready=state?.phase==='ready',networkFailure=['NETWORK','TIMEOUT','DOWNLOAD_HTTP'].includes(state?.code);
      const noticeKey=state?state.attempt+':'+(['error','ready','cancelled'].includes(state.phase)?state.phase:'working'):'';
      const notice=state&&state.mode==='on-demand'&&state.attempt>0&&noticeKey!==dismissed;
      const status=offline&&!ready?'网络已断开，尚未下载的组件需要联网；本机资料仍可查看。':labels[state?.phase]||'正在读取组件状态…';
      const primary=busy?'取消准备':retry?'重新下载':state?.phase==='cached'?'校验组件':'下载并启用';
      const canPrepare=state?.mode==='on-demand'&&!ready&&state.phase!=='unavailable';
      return h(React.Fragment,null,h('style',null,css),
        notice&&!open&&h('aside',{className:'qx-component-notice','aria-label':'组件准备状态'},h('p',{role:'status'},status),
          h('div',{className:'qx-component-actions'},h('button',{type:'button',onClick:onOpen},busy?'查看进度':retry?'查看并重试':'查看详情'),h('button',{type:'button',onClick:()=>setDismissed(noticeKey)},'收起'))),
        open&&h('dialog',{ref:panel,className:'qx-components','aria-labelledby':'qx-components-title',onCancel:event=>{event.preventDefault();onClose()}},
          h('header',null,h('h2',{id:'qx-components-title'},'功能组件'),h('button',{type:'button',onClick:onClose,'aria-label':'关闭功能组件'},'关闭')),
          h('p',null,'合同审查、客户接待、知识库、文档处理和基础桌面操作随程序提供。'),
          forms&&h(NativeComputerUse,{form:forms.get('ui-cua')}),
          h('section',{className:'qx-component-block','aria-label':'Windows 高级自动化'},h('strong',null,'Windows 高级自动化'),
            h('p',{role:'status'},status),
            state?.mode==='bundled'&&h('p',{className:'qx-component-muted'},'完整安装已包含此组件，无需首次下载。'),
            state?.mode==='external'&&h('p',{className:'qx-component-muted'},'使用当前配置的运行环境。'),
            state?.mode==='unavailable'&&h('p',{className:'qx-component-error'},'安装中缺少组件清单，请使用完整安装或联系维护人员修复。'),
            state?.mode==='on-demand'&&h('p',{className:'qx-component-muted'},ready?'此组件已保存在本机，后续使用无需再次下载。':'首次使用需联网下载'+(state.total?'约 '+format(state.total):'组件')+'。可以继续使用其他功能；准备成功后保存在本机。'),
            busy&&h('div',null,h('progress',{max:state.total||100,...(state.phase==='downloading'?{value:state.transferred}:{}),'aria-label':'组件准备进度'}),h('p',{className:'qx-component-muted'},state.phase==='downloading'?format(state.transferred)+' / '+format(state.total):'请稍候，完成后会显示结果。')),
            state?.error&&h('p',{role:'alert',className:'qx-component-error'},state.error),
            restored&&networkFailure&&h('p',{role:'status'},'网络连接已恢复，可以点击重新下载。'),
            ready&&state.attempt>0&&h('p',null,'组件已准备好。如原任务已结束，请重新发起；重试安装不会自动重发任务。'),
            problem&&h('p',{role:'alert',className:'qx-component-error'},problem),
            h('div',{className:'qx-component-actions'},canPrepare&&h('button',{type:'button',disabled:acting||state.phase==='cancelling'||(!busy&&offline&&state.phase!=='cached')||state.code==='CACHE_INVALID',onClick:()=>act(busy?'cancel':'prepare')},primary),
              h('button',{type:'button',disabled:acting,onClick:()=>void refresh.current()},'刷新状态')))));
    };
  }
  const ComponentEntry=createComponentEntry(React);
  function LawLibraryEntry({open,onClose}) {
    const [query,setQuery]=React.useState(''), [submitted,setSubmitted]=React.useState('');
    const [results,setResults]=React.useState(null), [source,setSource]=React.useState(null);
    const [collection,setCollection]=React.useState('laws');
    const [copiedReceipt,setCopiedReceipt]=React.useState('');
    const [busy,setBusy]=React.useState(false), [error,setError]=React.useState('');
    const panel=React.useRef(null), input=React.useRef(null), active=React.useRef(null);
    const collectionNames={laws:'法律法规',guiding_cases:'指导性案例',gazette_cases:'公报案例'};
    const isCase=collection!=='laws';
    React.useEffect(()=>{
      if(!open)return;
      const dialog=panel.current;setBusy(false);dialog.showModal();input.current.focus();
      return ()=>{active.current?.abort();active.current=null;if(dialog.open)dialog.close()};
    },[open]);
    async function request(action,args,update) {
      active.current?.abort();
      const controller=new AbortController();active.current=controller;setBusy(true);setError('');
      try {
        const response=await fetch('/api/qx-law/'+action,{method:'POST',credentials:'same-origin',signal:controller.signal,
          headers:{'content-type':'application/json','x-qx-law':'1'},body:JSON.stringify(args)});
        if(!response.headers.get('content-type')?.includes('application/json'))throw Error('本地法库服务暂时不可用。');
        const row=await response.json();
        if(!response.ok)throw Error(row.error||'查询未完成。');
        if(!controller.signal.aborted)update(row);
      } catch(e) { if(!controller.signal.aborted)setError(e.message) }
      finally { if(active.current===controller){active.current=null;setBusy(false)} }
    }
    function search(cursor) {
      const term=cursor?submitted:query.trim();
      if(!cursor){setSubmitted(term);setResults(null)}
      setSource(null);
      void request(isCase?'precedents/search':'search',{query:term,limit:8,...(isCase?{collection}:{}),...(cursor?{cursor}:{})},setResults);
    }
    function read(locator,append=false,hit=null) {
      if(!append)setSource(null);
      void request(isCase?'precedents/read':'read',isCase?locator:{...locator,continue_document:true},row=>setSource(prior=>{
        const receipts=isCase?[...(append?prior.receipts:[]),{label:row.citation_label,start:row.coverage.start,end:row.coverage.end}]:null;
        return {row,locator,receipts,hit:append?prior.hit:hit,first:append?prior.first:row,text:(append?prior.text:'')+(isCase?row.text:row.receipt.native_ref.quote)};
      }));
    }
    function switchCollection(value) {
      if(value===collection)return;
      active.current?.abort();active.current=null;
      setCollection(value);setQuery('');setSubmitted('');setResults(null);setSource(null);setBusy(false);setError('');input.current?.focus();
    }
    const result=results?.matches||[], receipt=source?.row.receipt, ref=receipt?.native_ref;
    function governmentUrl(value) {
      try {
        const url=new URL(value);
        return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&/^(?:[a-z0-9-]+\.)+gov\.cn$/.test(url.hostname);
      } catch { return false }
    }
    const edition=source?.row.quality?.official_edition;
    const annexes=(edition?.annex_sources||[]).filter(annex=>governmentUrl(annex.url));
    const upstream=isCase?source?.row:receipt?.provenance;
    const snapshotLink=/^[0-9a-f]{40}$/.test(upstream?.commit||'')&&/^(?:laws|guiding-cases|gazette-cases)\/[a-z0-9-]+\.json$/.test(upstream?.source_path||'')
      ?'https://github.com/lttxzmj/chinese-law-dataset/blob/'+upstream.commit+'/'+upstream.source_path:null;
    function caseUrl(value) {
      if(governmentUrl(value))return true;
      try { const url=new URL(value);return !url.username&&!url.password&&!url.port&&
        ((url.protocol==='https:'&&['github.com','raw.githubusercontent.com'].includes(url.hostname))||
        (url.protocol==='http:'&&/^(?:[a-z0-9-]+\.)*court\.gov\.cn$/.test(url.hostname))) }
      catch{return false}
    }
    function hitButton(hit) {
      const version=hit.version_candidate,format=version?.format;
      return h('button',{type:'button',disabled:busy,'data-law-record':hit.locator.record_id,'data-law-unit':hit.locator.fragment_id||hit.locator.record_id,onClick:()=>read(hit.locator,false,hit)},
        h('strong',null,hit.title),h('span',null,'　',hit.article||''),h('small',null,'　',isCase?[collectionNames[hit.collection],hit.number?'第'+hit.number+'号':null,hit.case_no].filter(Boolean).join(' · '):
          hit.source_label?hit.source_label+(hit.published?' · 公布日期 '+hit.published:''):version?.filename_date_candidate?'文件名日期 '+version.filename_date_candidate:format==='upstream_law_json'?'GitHub 结构化法规'+(version?.reported_promulgation_date?' · 来源公布日期 '+version.reported_promulgation_date:''):'原始文本',
          ['official_docx_paragraphs','official_docx_main_story','official_pdf_text'].includes(format)?' · 国家法律法规数据库 · 官方原件':format?.startsWith('official_html_')?' · 政府公布文本':'',
          hit.instrument_role==='support'?' · 附属资料':hit.role==='contents_candidate'?' · 目录':hit.role==='quoted_candidate'?' · 引述':''),
        hit.source_line&&h('div',null,'同号条文 · 原文第'+hit.source_line+'行　'+hit.opening),hit.source_title_note&&h('div',null,hit.source_title_note));
    }
    return h(React.Fragment,null,
      open&&h('dialog',{className:'qx-components qx-law-dialog',ref:panel,'aria-labelledby':'qx-law-title',onCancel:e=>{e.preventDefault();onClose()}},
        h('style',null,'.qx-law-dialog{width:min(760px,94vw)}.qx-law-dialog form{display:flex;gap:8px;margin:16px 0}.qx-law-dialog input{flex:1;min-width:0;font:inherit;border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);color:inherit;padding:7px 10px}.qx-law-dialog input:focus-visible{outline:2px solid var(--qx-ui-focus)}.qx-law-dialog ul{list-style:none;padding:0}.qx-law-dialog li{margin:7px 0}.qx-law-dialog li button{width:100%;text-align:left;overflow-wrap:anywhere}.qx-law-dialog pre{font:inherit;line-height:1.85;white-space:pre-wrap;overflow-wrap:anywhere}.qx-law-dialog small{color:var(--qx-ui-muted)}'),
        h('header',null,h('h2',{id:'qx-law-title'},'本地法库'),h('button',{type:'button',onClick:onClose},'关闭')),
        h('div',{role:'group','aria-label':'资料类型',style:{display:'flex',gap:6}},Object.entries(collectionNames).map(([key,label])=>h('button',{type:'button',key,'aria-pressed':key===collection,onClick:()=>switchCollection(key),style:{fontWeight:key===collection?700:400,textDecoration:key===collection?'underline':'none',textUnderlineOffset:4}},label))),
        h('form',{onSubmit:e=>{e.preventDefault();search()}},h('input',{ref:input,type:'search','aria-label':isCase?'案例名称、编号或关键词':'法名、条号或关键词',placeholder:isCase?'案例名称、编号或关键词':'法名、条号或关键词',maxLength:200,value:query,onChange:e=>setQuery(e.target.value)}),
          h('button',{type:'submit',disabled:busy||!query.trim()},'查询')),
        busy&&h('p',{role:'status'},'正在读取…'),error&&h('p',{role:'alert'},error),
        results?.state==='not_configured'||results?.state==='not_ready'?h('p',{role:'status'},'当前工作区尚未接入可查询的本地法库。'):null,
        results?.state==='timeout'&&h('p',{role:'status'},'查询超时，请缩小关键词范围。'),
        results?.state==='ready'&&!source&&h('p',{role:'status'},result.length?'':isCase?'没有找到匹配案例。':'没有找到匹配法规。',results.notice||''),
        !source&&!result.length&&results?.numbering_notes?.filter(note=>/^https:\/\/flk\.npc\.gov\.cn\/detail\?id=[a-f0-9]{32}$/.test(note.official_url)).map(note=>h('p',{key:note.official_url+note.article},
          h('a',{href:note.official_url,target:'_blank',rel:'noopener noreferrer'},'核对'+note.article+'的官方版本'),note.published&&'（公布日期 '+note.published+'）')),
        source&&isCase?h('section',{'aria-label':'案例原文','data-source-id':source.locator.record_id},
          h('button',{type:'button',disabled:busy,onClick:()=>setSource(null)},'返回检索结果'),
          h('h3',null,source.row.title),h('p',null,[collectionNames[source.row.collection],source.hit?.number?'第'+source.hit.number+'号':null,source.hit?.case_no].filter(Boolean).join(' · ')),
          h('pre',{'data-case-text':true},source.text),
          h('details',null,h('summary',null,'来源与引用回执'),
            caseUrl(source.row.source_url)&&h('a',{href:source.row.source_url,target:'_blank',rel:'noopener noreferrer'},'打开案例来源'),
            snapshotLink&&h('p',null,h('a',{href:snapshotLink,target:'_blank',rel:'noopener noreferrer'},'查看该版本的案例来源数据')),
            source.receipts.map((r,i)=>h('p',{key:r.label},'已读片段 '+(i+1)+' · 第 '+(r.start+1)+'–'+r.end+' 个字符　',
              h('button',{type:'button',onClick:async()=>{
                try{await navigator.clipboard.writeText(r.label);setCopiedReceipt(r.label)}
                catch{setError('无法将核验编号复制到剪贴板。')}
              }},copiedReceipt===r.label?'已复制核验编号':'复制核验编号')))),
          source.row.coverage.next&&h('button',{type:'button',disabled:busy,onClick:()=>read(source.row.coverage.next,true)},'继续读案例')):
        source?h('section',{'aria-label':'法规原文','data-source-id':ref.record_id},
          h('button',{type:'button',disabled:busy,onClick:()=>setSource(null)},'返回检索结果'),
          h('h3',null,source.row.title),h('small',null,source.row.quality.official_text_source?(edition?.format==='html'?'政府公布文本':'国家法律法规数据库 · 官方原件'):receipt.provenance.filename||ref.title,
            source.row.quality.official_text_source&&edition?.published?' · 公布日期 '+edition.published:'',' · 效力待核'),
          source.hit?.source_label&&h('p',null,source.hit.source_label,source.hit.published?' · 公布日期 '+source.hit.published:''),
          snapshotLink&&h('p',null,h('a',{href:snapshotLink,target:'_blank',rel:'noopener noreferrer'},'查看本版结构化数据'),
            receipt.provenance.reported?.promulgation_date?' · 来源公布日期 '+receipt.provenance.reported.promulgation_date:''),
          source.row.quality.instrument_role==='support'&&h('p',null,'附属资料'),
          source.first.quality.flags?.includes('ambiguous_article')&&h('p',null,'原件内有多处相同条号。此处起于原文第'+source.first.receipt.native_ref.line_start+'行。'),
          (source.row.source_title_note||source.row.quality.source_title_note)&&h('p',null,source.row.source_title_note||source.row.quality.source_title_note),
          source.row.quality.source_number_note&&h('p',null,source.row.quality.source_number_note,
            governmentUrl(source.row.quality.numbering_official_url)&&h('a',{href:source.row.quality.numbering_official_url,target:'_blank',rel:'noopener noreferrer'},' 核对官方编号')),
          source.row.quality.missing_attachment_count>0&&h('p',null,'这份原始资料有缺失或省略的附件。'),
          /^[0-9a-f]{64}$/.test(edition?.sha256||'')&&['doc','docx','pdf','html'].includes(edition.format)&&h('p',null,h('a',{href:'/api/qx-law/original?sha256='+edition.sha256+'&format='+edition.format,download:true},edition.format==='html'?'下载官方网页源码':'下载本机官方原件')),
          governmentUrl(edition?.url)&&h('a',{href:edition.url,target:'_blank',rel:'noopener noreferrer'},'查看该版本官方原件'),
          annexes.map(annex=>h('p',{key:annex.url},h('a',{href:annex.url,title:annex.scope,target:'_blank',rel:'noopener noreferrer'},'查看'+annex.publisher+'的附件'))),
          h('pre',{'data-law-text':true},source.text),
          source.row.coverage.next&&h('button',{type:'button',disabled:busy,onClick:()=>read(source.row.coverage.next,true)},'继续读原文')):
          h(React.Fragment,null,h('ul',{'aria-label':isCase?'案例检索结果':'法规检索结果'},result.map(hit=>h('li',{key:hit.locator.fragment_id||hit.locator.record_id},hitButton(hit),
            hit.equivalent_sources?.length>1&&h('details',null,h('summary',null,'展开 '+hit.equivalent_sources.length+' 个同版出处'),
              h('ul',{'aria-label':'同版出处'},hit.equivalent_sources.map(member=>h('li',{key:member.locator.fragment_id||member.locator.record_id},hitButton(member)))))))),
            results?.next_cursor&&h('button',{type:'button',disabled:busy,onClick:()=>search(results.next_cursor)},'下一页'))));
  }
  const otherFunctions=[
    ['拓客内容','M5 4h14v16H5zM9 8h6m-6 4h6m-6 4h3M2 7h3m-3 5h3m-3 5h3'],
    ['功能组件','M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z'],
    ['本地法库','M3 4c3-1 6-1 9 1 3-2 6-2 9-1v15c-3-1-6-1-9 1-3-2-6-2-9-1zM12 5v15'],
    ['知识库','M4 3h12a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2zM4 16h14M8 7h6M8 11h6'],
    ['微信连接','M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM10 18.5h4'],
    ['飞书连接','m3 4 18 8-18 8 4-8-4-8zm4 8h14'],
  ];
  function sidebarIcon(path,size=18,className){
    return h('svg',{width:size,height:size,className,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.6,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:path}));
  }
  function OtherFunctions({wide,trigger,contentReady,onSelect}){
    const id=React.useId(),panel=React.useRef(null),timer=React.useRef(null),pinned=React.useRef(false);
    const [expanded,setExpanded]=React.useState(false);
    React.useEffect(()=>{
      const element=panel.current;
      const sync=()=>{
        const open=element.matches(':popover-open');
        setExpanded(open);
        if(!open)pinned.current=false;
      };
      element.addEventListener('toggle',sync);
      return()=>{clearTimeout(timer.current);element.removeEventListener('toggle',sync)};
    },[]);
    function show(){
      if(!panel.current.matches(':popover-open'))panel.current.showPopover({source:trigger.current});
    }
    function hide(){
      clearTimeout(timer.current);
      pinned.current=false;
      panel.current.hidePopover();
    }
    function enter(event){
      if(event.pointerType!=='mouse')return;
      clearTimeout(timer.current);
      if(!panel.current.matches(':popover-open'))timer.current=setTimeout(show,150);
    }
    function leave(event){
      if(event.pointerType!=='mouse')return;
      clearTimeout(timer.current);
      if(!pinned.current&&!panel.current.contains(document.activeElement))timer.current=setTimeout(hide,220);
    }
    function toggle(event){
      event.preventDefault();
      clearTimeout(timer.current);
      if(pinned.current&&panel.current.matches(':popover-open'))hide();
      else{pinned.current=true;show()}
    }
    function select(label){
      hide();
      trigger.current.focus();
      onSelect(label);
    }
    return h('div',{className:'qx-other-functions','data-qx-ui':'',onPointerEnter:enter,onPointerLeave:leave,
      onBlur:event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))hide()}},
      h('button',{ref:trigger,type:'button',className:'qx-more-trigger',popoverTarget:id,'aria-label':'其他功能','aria-controls':id,'aria-expanded':expanded,onClick:toggle},
        sidebarIcon('M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-7 2v4'),wide&&h('span',null,'其他功能'),wide&&sidebarIcon('m6 15 6-6 6 6',14,'qx-more-chevron')),
      h('div',{id,ref:panel,className:'qx-more-popover',popover:'auto',role:'group','aria-label':'其他功能'},
        otherFunctions.map(([label,icon])=>{
          const disabled=label==='拓客内容'&&!contentReady;
          return h('button',{key:label,type:'button','aria-label':label,'aria-haspopup':'dialog',disabled,title:disabled?'拓客内容暂未加载，请刷新工作台后重试。':undefined,onClick:()=>select(label)},sidebarIcon(icon),label);
        })));
  }
  function AccountFooter({wide,ctx}){
    const trigger=React.useRef(null),[active,setActive]=React.useState('');
    const [knowledgeScope,setKnowledgeScope]=React.useState(''),[memoryCase,setMemoryCase]=React.useState(null);
    const [wechatOpen,setWechatOpen]=React.useState(false),[ContentPanel,setContentPanel]=React.useState(null);
    React.useEffect(()=>{
      let dispose,stopped=false;
      const script=document.createElement('script');script.src='/api/qx-content-watch/client.js';
      script.onload=()=>{if(!stopped&&typeof window.qxInstallContentWatch==='function')
        dispose=window.qxInstallContentWatch(ctx,React,Panel=>{if(!stopped)setContentPanel(()=>Panel)})};
      script.onerror=()=>console.warn('拓客内容暂未加载，请刷新工作台后重试。');
      document.head.append(script);
      return()=>{stopped=true;dispose?.();script.remove()};
    },[ctx]);
    React.useEffect(()=>{
      const open=()=>{window.__qxOpenWechatRequested=false;setWechatOpen(true)};
      window.addEventListener('qx-open-wechat',open);
      if(window.__qxOpenWechatRequested)open();
      return()=>window.removeEventListener('qx-open-wechat',open);
    },[]);
    function close(){
      setActive('');
      requestAnimationFrame(()=>{
        if(document.activeElement!==document.body)return;
        // The narrow drawer keeps its trigger mounted but inert when closed.
        trigger.current?.focus();
        if(document.activeElement===document.body)document.querySelector('[data-sidebar-opener="true"]')?.focus();
      });
    }
    return h('div',{className:'qx-sidebar-account'+(wide?'':' qx-sidebar-account-compact')},
      h(UpdateEntry,{wide}),
      h(OtherFunctions,{wide,trigger,contentReady:!!ContentPanel,onSelect:label=>label==='微信连接'?setWechatOpen(true):setActive(label)}),
      h(ComponentEntry,{forms:active==='功能组件'&&ctx.get('configForms'),open:active==='功能组件',onOpen:()=>setActive('功能组件'),onClose:close}),
      h(LawLibraryEntry,{open:active==='本地法库',onClose:close}),
      active==='拓客内容'&&ContentPanel&&h(ContentPanel,{onClose:close}),
      active==='知识库'&&h(KnowledgeBoundary,{onClose:close},h(KnowledgePanel,{initialProject:knowledgeScope,onScopeChange:setKnowledgeScope,onClose:()=>{close();setKnowledgeScope('');},onMemory:chosen=>{setMemoryCase(chosen);setActive('案件记忆');}})),
      active==='案件记忆'&&h(MemoryPanel,{initialCase:memoryCase,onClose:()=>setActive('知识库')}),
      wechatOpen&&h(WechatPanel,{onClose:()=>setWechatOpen(false)}),
      active==='飞书连接'&&h(FeishuPanel,{onClose:close}),
      h(Balance,{wide}));
  }
  function Balance({wide}){
    const [state,setState]=React.useState({status:'loading',balances:[]});
    const [busy,setBusy]=React.useState(false);
    const refresh=React.useRef(()=>{});
    React.useEffect(()=>{
      const controller=new AbortController();let running=false;
      refresh.current=async(force=false)=>{
        if(running||controller.signal.aborted)return;
        running=true;setBusy(true);
        try{
          const response=await fetch('/api/qx-account/balance'+(force?'?refresh=1':''),{credentials:'same-origin',signal:controller.signal});
          if(!response.ok)throw new Error('余额暂时无法读取');
          const next=await response.json();
          if(!['ok','unavailable','error'].includes(next.status))throw new Error('余额暂时无法读取');
          const balances=Array.isArray(next.balances)?next.balances.filter(row=>['CNY','USD'].includes(row.currency)&&typeof row.total_balance==='string'&&/^-?\d+(\.\d+)?$/.test(row.total_balance)):[];
          if(next.status==='ok'&&!balances.length)throw new Error('余额暂时无法读取');
          setState(previous=>({...next,balances:next.status==='ok'?balances:next.status==='error'?previous.balances:[]}));
        }catch(error){
          if(error.name!=='AbortError')setState(previous=>({...previous,status:'error',error:'暂时无法读取余额，请刷新重试。'}));
        }finally{running=false;if(!controller.signal.aborted)setBusy(false);}
      };
      const visibleRefresh=()=>{if(document.visibilityState==='visible')void refresh.current();};
      void refresh.current();
      const timer=setInterval(visibleRefresh,60000);
      document.addEventListener('visibilitychange',visibleRefresh);
      window.addEventListener('focus',visibleRefresh);
      return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visibleRefresh);window.removeEventListener('focus',visibleRefresh);};
    },[]);
    const values=state.balances.map(row=>`${row.total_balance} ${row.currency}`);
    const notice=state.status==='loading'?'读取中…':state.status==='unavailable'?'暂未配置 DeepSeek 账户':state.status==='error'?(values.length?'更新失败，显示上次余额':'暂时无法读取，请刷新重试'):'';
    const button=h('button',{type:'button',className:'qx-balance-refresh',disabled:busy,'aria-label':'刷新 DeepSeek 余额',title:['DeepSeek 余额',...values,notice].filter(Boolean).join(' · '),onClick:()=>refresh.current(true)},h(RefreshIcon));
    if(!wide)return h('div',{className:'qx-balance qx-balance-compact','data-qx-balance':state.status},button);
    return h('section',{className:'qx-balance','data-qx-balance':state.status,'aria-label':'DeepSeek 余额'},
      h('div',{className:'qx-balance-heading'},h('span',null,'DeepSeek 余额'),button),
      h('div',{'aria-live':'polite','aria-atomic':true},values.length>0&&h('div',{className:'qx-balance-values'},values.map(value=>h('span',{key:value},value))),notice&&h('div',{className:'qx-balance-notice'},notice)));
  }
  function LegalSearchRow({toolName,block,phase}){
    const [open,setOpen]=React.useState(false);
    const read=toolName==='legal_search_read',title=read?'读取法律检索资料':'法律资料检索';
    let args={},data=null;
    try{args=JSON.parse(block?.call?.argsRaw??block?.argsRaw??'{}');}catch{}
    try{data=JSON.parse((block?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join(''));}catch{}
    if(!args||typeof args!=='object')args={};
    if(!data||typeof data!=='object')data=null;
    const queries=Array.isArray(args.queries)?args.queries.filter(x=>typeof x==='string'):[];
    const rows=Array.isArray(data?.items)?data.items.filter(x=>x&&typeof x.url==='string'):[];
    const outcomes=Array.isArray(data?.queries)?data.queries.filter(x=>x&&typeof x==='object'):[];
    const settled=Boolean(block&&'kind' in block),status=block?.isError?'调用失败':data?.status==='failed'?'渠道暂不可用':data?.status==='partial'?'已保留部分结果':data?.status==='empty'?'未找到结果':data?.status==='cancelled'?'已取消':settled?'已完成':'检索中';
    const detail=read?(!Number.isInteger(args.entry)?'查看已保存的结果目录':`查看第 ${args.entry+1} 条资料`):queries.join('；');
    return h('div',{className:'qx-legal-search-row','data-tool':toolName,'data-state':status},
      h('button',{type:'button',className:'qx-legal-search-toggle','aria-expanded':open,onClick:()=>setOpen(x=>!x)},
        h('span',{'aria-hidden':true},open?'▾':'▸'),h('span',null,title),h('span',{className:'qx-legal-search-detail'},phase==='preparing'?'准备检索':detail),h('span',null,status)),
      open&&h('div',{className:'qx-legal-search-body'},
        Number.isFinite(data?.total)&&h('p',null,`已保存 ${data.total} 条来源；当前显示 ${rows.length} 条。`),
        outcomes.map((q,i)=>h('p',{key:i},`${q.provider==='so360'?'360 备用检索':'现有检索'}：${q.status==='success'?'已找到来源':q.status==='empty'?'未找到结果':'暂未取得结果'}${Array.isArray(q.attempts)&&q.attempts.some(a=>['CAPTCHA','COOLDOWN'].includes(a?.code))?'（备用渠道要求验证，已暂停重试）':''}`)),
        rows.length>0&&h('ol',null,rows.map((item,i)=>h('li',{key:i},/^https?:\/\//i.test(item.url)?h('a',{href:item.url,target:'_blank',rel:'noopener noreferrer'},typeof item.title==='string'?item.title:item.url):h('span',null,'来源链接不可用'),typeof item.snippet==='string'&&h('p',null,item.snippet)))),
        typeof data?.text==='string'&&h('p',{style:{whiteSpace:'pre-wrap'}},data.text),
        typeof data?.note==='string'&&h('p',null,data.note),
        !data&&h('p',null,settled?'未取得可展示结果，可在调用轨迹中查看详情。':'正在检索，已返回的资料会保存在本机。')));
  }
  function installReconnect(ctx){
    const connection=ctx.get('connection');if(!connection)return()=>{};
    let pending,cancel;
    const reconnect=()=>pending??=(new Promise(resolve=>{
      const previous=connection.generation.getSnapshot()?.id;
      let done=false,stopState=()=>{},stopGeneration=()=>{},timer;
      const finish=value=>{if(done)return;done=true;clearTimeout(timer);stopState();stopGeneration();resolve(value);};
      cancel=()=>finish(false);
      const check=()=>{const generation=connection.generation.getSnapshot();if(connection.state.getSnapshot()==='connected'&&generation&&generation.id!==previous)finish(true);};
      stopState=connection.state.subscribe(check);stopGeneration=connection.generation.subscribe(check);
      timer=setTimeout(()=>finish(false),15000);
      try{connection.reconnect();check();}catch{finish(false);}
    })).finally(()=>{pending=null;cancel=null;});
    window.__qxReconnectInPlace=reconnect;
    return()=>{cancel?.();if(window.__qxReconnectInPlace===reconnect)delete window.__qxReconnectInPlace;};
  }
  return {inject:['sessions','uiWorkspace','slots','sidebarRight','sidebarRightTabs'],apply(ctx){
    ctx.effect(()=>{
      const links=['/api/qx-ui/theme.css','/api/qx-ui/evidence.css'].map(href=>{const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.append(link);return link;});
      return()=>links.forEach(link=>link.remove());
    },'qunxing: native UI theme');
    ctx.effect(()=>{
      let dispose,stopped=false;const script=document.createElement('script');script.src='/api/qx-evidence/client.js';
      script.onload=()=>{if(!stopped)dispose=window.qxInstallEvidence(ctx,React);};
      script.onerror=()=>console.warn('引用依据暂未加载，请刷新工作台后重试。');
      document.head.append(script);return()=>{stopped=true;dispose?.();script.remove();};
    },'qunxing: evidence in native right sidebar');
    ctx.effect(()=>{
      let dispose,stopped=false;const script=document.createElement('script');script.src='/api/qx-compare/client.js';
      script.onload=()=>{if(!stopped)dispose=window.qxInstallContractComparison(ctx,React);};
      script.onerror=()=>console.warn('合同对比暂未加载，请刷新工作台后重试。');
      document.head.append(script);return()=>{stopped=true;dispose?.();script.remove();};
    },'qunxing: contract comparison');
    ctx.effect(()=>installReconnect(ctx),'qunxing: reconnect in place');
    ctx.effect(()=>{
      const css=document.createElement('style');css.textContent='.qx-legal-search-row{margin:6px 0;color:var(--dsw-alias-label-secondary,#687282);font-size:13px}.qx-legal-search-toggle{display:flex;align-items:center;gap:8px;width:100%;border:0;padding:6px 0;background:transparent;color:inherit;text-align:left;cursor:pointer;font:inherit}.qx-legal-search-toggle:focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:2px}.qx-legal-search-detail{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.qx-legal-search-body{padding:4px 16px 8px;border-left:1px solid var(--qx-ui-border);overflow-wrap:anywhere}.qx-legal-search-body p{margin:6px 0}.qx-legal-search-body a{color:var(--dsw-alias-link,#3563a5)}';document.head.append(css);return()=>css.remove();
    },'qunxing: legal search cards');
    for(const key of ['legal_search','legal_search_read'])ctx.slots.inject('tool.call.toolview',()=>ctx.slots.register({name:'tool.call.toolview',key},LegalSearchRow));
    ctx.effect(()=>{
      let notice,timer;
      const pending=new Map(),controller=new AbortController();
      const preview={open(sessionId,file){
        if(typeof sessionId!=='string'||!sessionId)return Promise.resolve(false);
        const key=JSON.stringify([sessionId,file]);if(pending.has(key))return pending.get(key);
        const operation=(async()=>{
          try{
            const response=await fetch('/api/qx-preview/attachment-path',{method:'POST',credentials:'same-origin',
              headers:{'content-type':'application/json'},body:JSON.stringify(file),signal:controller.signal});
            if(!response.ok)throw Error('Preview unavailable');
            const result=await response.json();if(typeof result.path!=='string'||!result.path)throw Error('Preview unavailable');
            if(controller.signal.aborted)return false;
            const address='dsh-resource://file/session/'+encodeURIComponent(sessionId)+'/'+result.path.replace(/\\/g,'/').split('/').map(encodeURIComponent).join('/');
            ctx.sidebarRight.openResource(address);return true;
          }catch(error){
            if(error.name==='AbortError')return false;
            if(!notice){notice=document.createElement('div');notice.setAttribute('role','alert');
              Object.assign(notice.style,{position:'fixed',bottom:'24px',left:'50%',transform:'translateX(-50%)',maxWidth:'calc(100vw - 48px)',
                padding:'var(--qx-ui-space-3) var(--qx-ui-space-4)',borderRadius:'var(--qx-ui-radius-sm)',background:'var(--qx-ui-primary)',color:'var(--qx-ui-on-primary)',font:'14px/1.6 var(--qx-ui-font)',zIndex:'10000'});document.body.append(notice);}
            notice.textContent='附件预览未能打开，请确认上传已完成后重试。';
            clearTimeout(timer);timer=setTimeout(()=>{notice?.remove();notice=null},8000);return false;
          }finally{pending.delete(key)}
        })();pending.set(key,operation);return operation;
      }};
      const dispose=ctx.reflect.provide('qxUploadedPreview',preview);
      return()=>{controller.abort();dispose();clearTimeout(timer);notice?.remove();};
    },'qunxing: uploaded file preview');
    ctx.effect(()=>{
      const script=document.createElement('script');script.src='/api/qx-privacy/client.js';script.async=true;
      script.onerror=()=>console.warn('群兴：上传脱敏组件暂未加载，可刷新工作台重试；当前上传保持原流程。');
      document.head.append(script);
      return()=>{window.qxPrivacy?.dispose();script.remove();};
    },'qunxing: optional upload privacy');
    ctx.effect(()=>{
      let dispose,stopped=false;
      const script=document.createElement('script');script.src='/api/qx-privacy/realname-client.js';
      script.onload=()=>{if(!stopped)dispose=window.qxInstallRealnameExport(ctx,React);};
      script.onerror=()=>console.warn('实名副本功能暂未加载，请刷新工作台后重试。');
      document.head.append(script);
      return()=>{stopped=true;dispose?.();script.remove();};
    },'qunxing: real-name Word export');
    ctx.effect(()=>{const style=document.createElement('style');style.dataset.qxChrome='true';style.textContent=styles;document.head.append(style);return()=>style.remove();},'qunxing: concise desktop chrome');
    ctx.slots.inject('sidebar.brand.mark',()=>ctx.slots.register({name:'sidebar.brand.mark',priority:-100},()=>h('span',{className:'qx-brand-compact'},h('img',{className:'qx-brand-logo',src:'/api/qx-brand/logo.png?v=20261103',alt:'群兴律师事务所标识',draggable:false}))));
    ctx.slots.inject('sidebar.brand.name',()=>ctx.slots.register({name:'sidebar.brand.name',priority:-100},()=>h('span',{className:'qx-wordmark'},'庭序 律师 AI')));
    ctx.slots.inject('conversation.hero.brand.mark',()=>ctx.slots.register({name:'conversation.hero.brand.mark',priority:-100},()=>null));
    ctx.effect(()=>{
      let dispose,stopped=false;const script=document.createElement('script');script.src='/api/qx-business/client.js';
      script.onload=()=>{if(!stopped)dispose=window.qxInstallBusiness(ctx,React);};
      script.onerror=()=>console.warn('业务引导暂未加载，请刷新工作台后重试。');
      document.head.append(script);
      return()=>{stopped=true;dispose?.();script.remove();};
    },'qunxing: guided business conversations');
    ctx.effect(()=>{
      let dispose,stopped=false;const script=document.createElement('script');script.src='/api/qx-layered/client.js';
      script.onload=()=>{if(!stopped)dispose=window.qxInstallKnowledge(ctx,React);};
      script.onerror=()=>console.warn('知识关系图暂未加载，请刷新工作台后重试。');
      document.head.append(script);return()=>{stopped=true;dispose?.();script.remove();};
    },'qunxing: layered knowledge');
    ctx.slots.inject('settings.launcher',()=>ctx.slots.register({name:'settings.launcher',priority:-100},()=>null));
    ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register({name:'sidebar.footer.action',id:'qx-balance',order:100},props=>h(AccountFooter,{...props,ctx})));
    // A plugin hot reload must not move a window the user is already working in.
    let opened=Boolean(document.documentElement.dataset.qxSessionId);
    let shared;
    function synchronize(){
      const rows=Object.values(ctx.sessions.list.getSnapshot().byId);
      const selected=rows.find(row=>(row.retainedBy.mainView||0)>0);
      if(document.documentElement.dataset.qxSessionId!==(selected?.id||'')){
        document.documentElement.dataset.qxSessionId=selected?.id||'';
        window.dispatchEvent(new Event('qx-knowledge-binding-changed'));
      }
      if(!opened&&shared&&rows.some(row=>row.id===shared)){
        opened=true;
        ctx.uiWorkspace.openSession(shared);
      }
    }
    ctx.effect(()=>{
      const remove=ctx.sessions.list.subscribe(synchronize);
      const controller=new AbortController();
      synchronize();
      if(!opened){
        fetch('/qx-wechat/state',{credentials:'same-origin',signal:controller.signal})
          .then(response=>{if(!response.ok)throw new Error('Session unavailable');return response.json();})
          .then(state=>{
            if(controller.signal.aborted)return;
            shared=typeof state.sessionId==='string'?state.sessionId:undefined;
            synchronize();
          }).catch(error=>{if(error.name!=='AbortError')console.warn('群兴：暂未读取到手机共用会话，保留当前选择。');});
      }
      return()=>{controller.abort();remove();};
    },'qunxing: shared desktop session');
  }};
}});
