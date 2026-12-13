// Local-only reviewer. Only the confirmed File is handed back to the uploader.
(()=>{
  if(window.qxPrivacyReview)return;
  const queues=new WeakMap(),activeCancels=new Set();
  let disposed=false;
  const style=document.createElement('style');
  style.textContent=`
  .qx-review{position:fixed;z-index:9000;inset:56px 0 0 auto;width:min(1180px,100vw);display:flex;flex-direction:column;background:var(--qx-ui-bg);color:var(--qx-ui-text);border-left:1px solid var(--qx-ui-border);font:14px/1.65 var(--qx-ui-font);box-sizing:border-box}
  .qx-review *{box-sizing:border-box}.qx-review header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 24px 14px;border-bottom:1px solid var(--qx-ui-border)}
  .qx-review header button{flex:none;white-space:nowrap}
  .qx-review h2{font-size:20px;line-height:1.4;margin:0 0 4px}.qx-review p{margin:6px 0;overflow-wrap:anywhere}.qx-review small{font-size:12px;color:var(--qx-ui-muted);overflow-wrap:anywhere}
  .qx-review-body{overflow:auto;flex:1;padding:16px 24px;min-height:0}.qx-review label{display:block}.qx-review label:has(input){display:flex;align-items:center;gap:8px;margin:10px 0}
  .qx-review-comparison{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;margin-top:14px}.qx-review-pane{min-width:0}.qx-review-pane>label{font-weight:600;margin-bottom:8px}
  .qx-review-editor{position:relative;height:clamp(220px,47vh,520px);isolation:isolate}
  /* The visible pre and the textarea hit-test layer must wrap mixed CJK/Latin text identically. */
  .qx-review-editor .qx-review-text{text-autospace:no-autospace}
  .qx-review .qx-review-text{display:block;width:100%;height:clamp(220px,47vh,520px);margin:0;padding:12px;font:14px/1.8 var(--qx-ui-font);letter-spacing:normal;white-space:pre-wrap;overflow-wrap:break-word;tab-size:8;overflow:auto;scrollbar-gutter:stable;border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);background:var(--qx-ui-bg);color:inherit}
  .qx-review-editor .qx-review-highlight{position:absolute;inset:0;height:100%;pointer-events:none;scrollbar-color:transparent transparent;border-color:transparent}
  .qx-review-editor textarea.qx-review-text{position:relative;height:100%;resize:none;background:transparent;color:transparent;caret-color:var(--qx-ui-text)}
  .qx-review-editor textarea::selection{background:var(--qx-ui-selection);color:transparent}.qx-review [data-original]{background:var(--qx-ui-subtle)}
  .qx-review-actions{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}.qx-review button{font:inherit;line-height:1.4;min-height:36px;padding:7px 12px;border:1px solid var(--qx-ui-border-strong);border-radius:var(--qx-ui-radius-sm);color:inherit;background:var(--qx-ui-bg);cursor:pointer}
  .qx-review button:hover{background:var(--qx-ui-hover)}.qx-review button:disabled{opacity:.55;cursor:default}.qx-review :focus-visible{outline:2px solid var(--qx-ui-focus);outline-offset:3px}
  .qx-review mark{background:var(--qx-ui-highlight);color:var(--qx-ui-text)}.qx-review [role=status]{min-height:24px;color:var(--qx-ui-muted)}.qx-review [data-error=true]{color:var(--qx-ui-danger)}
  .qx-review footer{padding:12px 24px 18px;border-top:1px solid var(--qx-ui-border);background:var(--qx-ui-bg)}.qx-review footer .qx-review-actions{margin:0}.qx-review footer button{flex:1 1 auto}.qx-review footer [data-confirm]{background:var(--qx-ui-primary);color:var(--qx-ui-on-primary);border-color:var(--qx-ui-primary)}.qx-review footer [data-confirm]:hover{background:var(--qx-ui-primary-hover)}
  .qx-review ::selection{background:var(--qx-ui-selection);color:var(--qx-ui-text)}.qx-review input{accent-color:var(--qx-ui-accent)}.qx-review footer small{display:block;margin-bottom:10px}
  @media(max-width:760px){.qx-review{inset:0;width:100vw}.qx-review header,.qx-review-body,.qx-review footer{padding-left:16px;padding-right:16px}.qx-review-comparison{grid-template-columns:minmax(0,1fr)}.qx-review .qx-review-text,.qx-review-editor{height:240px}.qx-review-editor .qx-review-text{height:100%}}
  @media(forced-colors:active){.qx-review-highlight{display:none!important}.qx-review-editor textarea.qx-review-text{color:CanvasText;background:Canvas}.qx-review-editor textarea::selection{background:Highlight;color:HighlightText}}
  `;
  document.head.append(style);
  const node=(tag,text,attrs={})=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;for(const [k,v]of Object.entries(attrs))el.setAttribute(k,v);return el;};
  const tokens=text=>[...text.matchAll(/【脱敏-[^\n】]+】/g)];
  function present(preview,{signal,isCurrent,reviewHost,library,label,position}){
    return new Promise((resolve,reject)=>{
      if(disposed||signal.aborted||!isCurrent())return reject(Error('页面或会话已切换，附件未发送。'));
      const panel=node('aside',undefined,{class:'qx-review',role:'dialog','aria-label':'脱敏复核',tabindex:'-1'});
      const header=node('header'),heading=node('div');heading.append(node('h2','脱敏复核'),node('small',`${position} · ${label}`));
      const cancel=node('button','取消本批',{type:'button'});header.append(heading,cancel);
      const body=node('div',undefined,{class:'qx-review-body'});
      body.append(node('p',library?'全部确认后，复核文字将存入资料库，可供检索和问答引用。原件保留在本机。':'请检查每份文字。确认后才加入待发送附件，原件保留在本机。'));
      body.append(node('small',`${preview.privacy_mode==='deep'?'深度':'标准'}脱敏 · 自动替换 ${preview.replacement_count} 处。此处为提取文字，不保留原文件版式。`));
      const comparison=node('div',undefined,{class:'qx-review-comparison'}),sourcePane=node('section',undefined,{class:'qx-review-pane'}),reviewPane=node('section',undefined,{class:'qx-review-pane'});
      const originalText=node('pre',preview.original_text,{'data-original':'',class:'qx-review-text',tabindex:'0',role:'region','aria-label':'原文对照（仅本机）'});
      sourcePane.append(node('label','原文对照（仅本机）'),originalText);
      const editorId='qx-reviewed-'+preview.document_id;
      const target=library?'最终入库文字':'最终发送文字';
      const title=node('label',target+' · 高亮可直接编辑',{'for':editorId}),editor=node('textarea',undefined,{id:editorId,class:'qx-review-text','aria-label':target,spellcheck:'false',wrap:'soft'});
      const editorBox=node('div',undefined,{class:'qx-review-editor'}),markedText=node('pre',undefined,{class:'qx-review-highlight qx-review-text','aria-hidden':'true'});
      editor.value=preview.safe_text;editorBox.append(markedText,editor);reviewPane.append(title,editorBox);comparison.append(sourcePane,reviewPane);body.append(comparison);
      body.append(node('small','原文只在本机显示。高亮文字为已脱敏内容。滚动任一文本框可同步对照。'));
      const actions=node('div',undefined,{class:'qx-review-actions'}),mask=node('button','脱敏选中文字',{type:'button'}),restore=node('button','恢复所选原文',{type:'button'}),undo=node('button','撤销上一步',{type:'button'});
      actions.append(mask,restore,undo);body.append(actions);
      const allLabel=node('label'),all=node('input',undefined,{type:'checkbox'});allLabel.append(all,document.createTextNode('同时处理全部相同文字'));body.append(allLabel);
      const status=node('p','可直接编辑文字，也可选中文字后点击脱敏。',{role:'status','aria-live':'polite'});
      const footer=node('footer'),fileActions=node('div',undefined,{class:'qx-review-actions'});
      const confirm=node('button','确认使用此版本',{type:'button','data-confirm':''});
      const exportFormat=preview.export_format,formatLabel=exportFormat==='docx'?'Word':exportFormat==='pdf'?'PDF':'';
      const download=formatLabel?node('button','导出脱敏 '+formatLabel,{type:'button'}):null;
      if(download)fileActions.append(download);
      fileActions.append(confirm);
      footer.append(status,node('small','以当前文字为准。恢复原文或手动编辑可能重新带入身份信息，请核对后确认。'),fileActions);
      // A native modal makes siblings outside it inert, including a body-level review panel.
      panel.append(header,body,footer);(reviewHost||document.body).append(panel);
      const focusBefore=document.activeElement;panel.focus();
      let manual=[],history=[],closed=false,saving=false,lastText=editor.value;
      const expectedScroll=new WeakMap();
      const syncScroll=source=>{
        markedText.scrollTop=editor.scrollTop;markedText.scrollLeft=editor.scrollLeft;
        const expected=expectedScroll.get(source);expectedScroll.delete(source);
        if(expected!==undefined&&Math.abs(source.scrollTop-expected)<1)return;
        const target=source===editor?originalText:editor,range=source.scrollHeight-source.clientHeight;
        const top=range>0?source.scrollTop/range*(target.scrollHeight-target.clientHeight):0;
        if(Math.abs(target.scrollTop-top)>.5){expectedScroll.set(target,top);target.scrollTop=top;}
        markedText.scrollTop=editor.scrollTop;markedText.scrollLeft=editor.scrollLeft;
      };
      editor.addEventListener('scroll',()=>syncScroll(editor),{passive:true});
      originalText.addEventListener('scroll',()=>syncScroll(originalText),{passive:true});
      const resizeObserver=new ResizeObserver(()=>syncScroll(editor));resizeObserver.observe(editor);resizeObserver.observe(originalText);
      const requestController=new AbortController();
      const notify=(message,error=false)=>{status.textContent=message;status.dataset.error=String(error);};
      const paint=()=>{
        const fragments=document.createDocumentFragment();let end=0;
        for(const match of tokens(editor.value)){fragments.append(document.createTextNode(editor.value.slice(end,match.index)),node('mark',match[0]));end=match.index+match[0].length;}
        fragments.append(document.createTextNode(editor.value.slice(end)+'\n'));markedText.replaceChildren(fragments);syncScroll(editor);
        undo.disabled=!history.length||saving;lastText=editor.value;
      };
      const checkpoint=()=>{history.push({text:lastText,manual:manual.slice()});if(history.length>30)history.shift();};
      const finish=(error,value)=>{
        if(closed)return;closed=true;requestController.abort();observer.disconnect();resizeObserver.disconnect();signal.removeEventListener('abort',abort);
        if(error)window.dispatchEvent(new Event('qx-attachment-drag-reset'));
        panel.remove();activeCancels.delete(abort);if(focusBefore?.isConnected)focusBefore.focus();
        error?reject(error):resolve(value);
      };
      const abort=()=>finish(Error('本批复核已取消，附件未发送。'));
      activeCancels.add(abort);signal.addEventListener('abort',abort,{once:true});
      const observer=new MutationObserver(()=>{if(!isCurrent())finish(Error('页面或会话已切换，附件未发送。'));});
      observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-qx-session-id']});
      cancel.onclick=abort;
      panel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();abort();}});
      for(const type of ['dragenter','dragover'])panel.addEventListener(type,event=>{
        const transfer=event.dataTransfer;
        if(!transfer?.types.some(t=>t==='Files'||t==='application/x-dsh-file'))return;
        event.preventDefault();event.stopPropagation();transfer.dropEffect='none';
        if(type==='dragenter')window.dispatchEvent(new Event('qx-attachment-drag-reset'));
      });
      for(const type of ['drop','paste'])panel.addEventListener(type,event=>{
        const transfer=event.dataTransfer||event.clipboardData;
        if(transfer?.files?.length||Array.from(transfer?.items||[]).some(item=>item.kind==='file')){
          event.preventDefault();event.stopPropagation();notify('请先完成或取消本批复核，再添加文件。',true);
        }
      });
      editor.addEventListener('input',()=>{checkpoint();paint();});
      function change(replacement,selection,global){
        checkpoint();
        if(global){
          // Split at existing tokens: a plain-text match cannot alter token IDs.
          const pieces=editor.value.split(/(【脱敏-[^\n】]+】)/g);
          editor.value=pieces.map((part,index)=>selection.startsWith('【脱敏-')?(part===selection?replacement:part):index%2?part:part.split(selection).join(replacement)).join('');
        }else editor.setRangeText(replacement,editor.selectionStart,editor.selectionEnd,'select');
        paint();editor.focus();
      }
      mask.onclick=()=>{
        const start=editor.selectionStart,end=editor.selectionEnd,selection=editor.value.slice(start,end);
        if(!selection.trim())return notify('请先在最终发送文字中选择需要脱敏的内容。',true);
        if(tokens(editor.value).some(m=>start<m.index+m[0].length&&end>m.index))return notify('选择范围包含脱敏标记，请只选择尚未脱敏的文字。',true);
        const existing=manual.find(item=>item.original===selection)||preview.replacements.find(item=>item.original===selection);
        const token=existing?.token||`【脱敏-${preview.document_id.replaceAll('-','').slice(0,12)}-人工-${manual.length+1}】`;
        change(token,selection,all.checked);
        if(!existing)manual.push({original:selection,token});
        notify(all.checked?'已脱敏全部相同文字。':'已脱敏所选文字。');
      };
      restore.onclick=()=>{
        const selection=editor.value.slice(editor.selectionStart,editor.selectionEnd);
        const item=[...preview.replacements,...manual].find(item=>item.token===selection);
        if(!item)return notify('请完整选中一个脱敏标记，再恢复原文。',true);
        change(item.original,selection,all.checked);notify('已恢复原文，请核对是否允许发送这些信息。');
      };
      undo.onclick=()=>{const previous=history.pop();if(!previous)return;editor.value=previous.text;manual=previous.manual;paint();notify('已撤销上一步。');};
      async function save(format){
        if(saving||closed)return;
        if(!isCurrent())return finish(Error('页面或会话已切换，附件未发送。'));
        if(!editor.value.trim())return notify('最终文字不能为空。',true);
        const finalText=editor.value;saving=true;editor.readOnly=true;mask.disabled=restore.disabled=undo.disabled=confirm.disabled=true;
        if(download)download.disabled=true;
        notify(format?'正在生成脱敏 '+formatLabel+'…':'正在保存复核版本…');
        try{
          const response=await fetch('/api/qx-privacy/confirm',{method:'POST',credentials:'same-origin',signal:requestController.signal,
            headers:{'content-type':'application/json','x-qx-privacy':'1'},body:JSON.stringify({document_id:preview.document_id,review_token:preview.review_token,text:finalText,manual_replacements:manual,export_format:format})});
          if(!response.ok||!response.headers.get('x-qx-reviewed')||!response.headers.get('x-qx-safe-name'))throw Error('确认失败');
          const filename=decodeURIComponent(response.headers.get('x-qx-safe-name'));
          const mime=format==='docx'?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':format==='pdf'?'application/pdf':'text/plain';
          if(response.headers.get('content-type')?.split(';')[0]!==mime||!filename.endsWith('.'+(format||'txt')))throw Error('复核格式不一致');
          const layout=response.headers.get('x-qx-export-layout');
          if(format&&!['layout','reflow'].includes(layout))throw Error('缺少导出版式');
          const content=format?await response.blob():await response.text();
          if(closed)return;
          if(!isCurrent())return finish(Error('页面或会话已切换，附件未发送。'));
          if(format){
            const url=URL.createObjectURL(content),link=node('a',undefined,{href:url,download:filename});
            try{document.body.append(link);link.click();}
            finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
            notify('已开始下载脱敏 '+formatLabel+'。'+(layout==='reflow'?'文件已按复核文字重新排版。':''));
          }else{
            if(content!==finalText)throw Error('复核版本不一致');
            finish(null,new File([content],filename,{type:mime}));
          }
        }catch{if(!closed)notify(format?'脱敏文件导出失败，修改仍在此处，请重试。':'复核版本未能保存，附件未发送。修改仍在此处，请重试。',true);}
        finally{saving=false;if(!closed){editor.readOnly=false;mask.disabled=restore.disabled=confirm.disabled=false;if(download)download.disabled=false;paint();}}
      }
      confirm.onclick=()=>save();
      if(download)download.onclick=()=>save(exportFormat);
      paint();
    });
  }
  window.qxPrivacyReview={open(preview,options){
    // A modal library cannot wait for a chat review hidden behind that modal.
    const host=options.reviewHost||document.body;
    const pending=(queues.get(host)||Promise.resolve()).then(()=>present(preview,options));
    queues.set(host,pending.then(()=>{},()=>{}));return pending;
  },dispose(){disposed=true;for(const cancel of activeCancels)cancel();style.remove();delete window.qxPrivacyReview;}};
})();
