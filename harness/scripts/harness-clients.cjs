// The 0.3 web packages ship minified, single-line components. Match each edited
// fragment exactly once and verify the complete input and output before writing.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const hash=source=>crypto.createHash('sha256').update(source).digest('hex');
const lawAnswer=require('../desktop/integration/citation-layout.cjs').lawAnswer.toString().replace(/\r\n/g,'\n');
const previousCopy='return start>=0&&end>start?text.slice(start+"【可发送回复】".length,end).trim():text;';
const copyBody='const visible=start>=0&&end>start?text.slice(start+"【可发送回复】".length,end).trim():text;\n          return ('+lawAnswer+')(visible).body;';
const preview='file=>ctx.get("qxUploadedPreview")?.open(sessionId,file)';
const limits=`function imageSizeText(bytes) {
  for(const [unit,suffix] of [[1024**4,"TB"],[1024**3,"GB"],[1024**2,"MB"],[1024,"KB"]]){
    if(bytes>=unit && bytes%(unit/4)===0)return bytes/unit+suffix;
  }
  return bytes+"B";
}
function imageDropLimits(t,limits) {
  if(!limits)return;
  const noByteLimit=Math.floor(Number.MAX_SAFE_INTEGER/2);
  const count=limits.maxImagesPerMessage,size=limits.maxImageBytes;
  let description;
  if(count!==Number.MAX_SAFE_INTEGER&&size!==noByteLimit)description=t("attachment.dropDesc",{count,size:imageSizeText(size)});
  else if(count!==Number.MAX_SAFE_INTEGER)description=t("image.tooMany",{count});
  else if(size!==noByteLimit)description=t("image.fileTooLarge",{size:imageSizeText(size)});
  else description=t("attachment.dropNoFixedLimit");
  if(limits.maxMessageImageBytes!==noByteLimit)description+=" · "+t("attachment.dropTotalSize",{size:imageSizeText(limits.maxMessageImageBytes)});
  return {description};
}`;
function transform(name,source){
  const replace=(before,after)=>{
    if(source.split(before).length!==2)throw Error('Unexpected Harness '+name+' fragment: '+String(before).slice(0,72));
    source=source.replace(before,()=>after);
  };
  switch(name){
    case 'workspace':
      replace('summary.blank&&summary.cwd===workspace.path','summary.blank&&this.canReuseBlank?.(id)!==false&&summary.cwd===workspace.path');
      replace('name:`sidebar.workspaces`,children:{','name:`sidebar.workspaces`,children:{"sidebar.workspaces.business":{kind:"list",scope:"root"},');
      replace('},WorkspaceBrowser))',`},props=>react.createElement("div",{style:{display:"flex",flexDirection:"column",height:"100%",minHeight:0}},
        props.renderSlot("sidebar.workspaces.business",{wide:props.wide}),
        react.createElement("div",{style:{display:"flex",flexDirection:"column",flex:1,minHeight:0,overflow:"hidden"}},react.createElement(WorkspaceBrowser,props)))))`);
      break;
    case 'chat':
      replace('function assistantText(blocks){return blocks.flatMap(block=>block.kind===`text`?[block.text]:[]).join(``)}',
        `function assistantText(blocks){
          const text=blocks.flatMap(block=>block.kind==="text"?[block.text]:[]).join("");
          const start=text.indexOf("【可发送回复】"),end=text.indexOf("【律师参考】",start+7);
          ${copyBody}
        }`);
      replace('key:`assistant-step`,locale:NS,children:{','key:`assistant-step`,locale:NS,children:{"conversation.chat.assistant.business":{kind:"chain",scope:"session"},');
      replace('},AssistantNodeView))',`},props=>props.renderSlotChain("conversation.chat.assistant.business",{
        ...props,renderOriginal:changes=>react.createElement(AssistantNodeView,{...props,...changes})
      },{fallback:react.createElement(AssistantNodeView,props)})))`);
      replace('renderFactorySlot,t}){const{text,attachments,','renderFactorySlot,t,openUploadedFile}){const{text,attachments,');
      replace('(`span`,{className:MessageItem_module_css_default.fileCard,title:attachment.file.name,',
        `(openUploadedFile?"button":"span",{className:MessageItem_module_css_default.fileCard,title:attachment.file.name,
          ...(openUploadedFile?{type:"button","aria-label":"预览 "+attachment.file.name,onClick:()=>openUploadedFile(attachment.file),
          style:{font:"inherit",color:"inherit",cursor:"pointer",textAlign:"left"}}:{}),`);
      replace('name:`conversation.chat.user.content`,scope:`session`,','name:`conversation.chat.user.content`,scope:`session`,inject:sessionId=>({openUploadedFile:'+preview+'}),');
      break;
    case 'attachment':
      replace('function FileCard({name,bytes,state,progress,labels,onRemove,onRetry}){',
        'function FileCard({name,bytes,state,progress,labels,onRemove,onRetry,onOpen}){const ready=state==="ready"&&onOpen;');
      replace('(`span`,{className:FileCard_module_css_default.body,"aria-label":labels.label,',
        `(ready?"button":"span",{className:FileCard_module_css_default.body+(ready?" "+FileCard_module_css_default.retry:""),
        "aria-label":ready?"预览 "+name:labels.label,...(ready?{type:"button",title:"点击在右侧预览",onClick:onOpen}:{}),`);
      replace('desc:limits===void 0?void 0:t(`attachment.dropDesc`,limits)','desc:limits?.description??(limits===void 0?void 0:t(`attachment.dropDesc`,limits))');
      replace('if(document.querySelector(`[role="dialog"][aria-modal="true"]`)===null)return false;',
        `if(!event.target.closest?.('dialog,[role="dialog"]')&&!document.querySelector('dialog:modal,[role="dialog"][aria-modal="true"]'))return false;
        if(event.target.matches?.('input[type="file"]:enabled')){reset();return true;}`);
      for(const op of ['add','remove']){
        const listen='window.'+op+'EventListener';
        replace(listen+'(`dragend`,reset)',listen+'("drop",reset,true);'+listen+'("qx-attachment-drag-reset",reset);'+listen+'(`dragend`,reset)');
      }
      replace('onRetry,onOpenPreview})','onRetry,onOpenPreview,openUploadedFile})');
      replace('onRemove:remove,onRetry:retry})','onRemove:remove,onRetry:retry,onOpen:upload?.status==="ready"&&upload.file&&openUploadedFile?()=>openUploadedFile(upload.file):void 0})');
      replace('dropLimits,t,readFileDrag,useDocumentPortal})','dropLimits,t,readFileDrag,useDocumentPortal,openUploadedFile})');
      replace('onOpenPreview:setPreview}),[onRemoveAttachment','onOpenPreview:setPreview,openUploadedFile}),[openUploadedFile,onRemoveAttachment');
      replace('inject:()=>({readFileDrag:ctx.fileDrag.read})','inject:sessionId=>({readFileDrag:ctx.fileDrag.read,openUploadedFile:'+preview+'})');
      break;
    case 'conversation': {
      replace('"placeholder.hero":`描述你想要构建的内容, / 调用指令, @ 文件或对话`','"placeholder.hero":"描述您的法律需求，或添加合同、证据等资料"');
      replace('"hero.headline":`探索未至之境`,"hero.preview":`预览版`','"hero.headline":"庭序 律师 AI","hero.preview":"法律助手"');
      const translations=[
        ['图片张数和单张大小不设固定上限','每条消息的图片合计不超过 {size}'],
        ['No fixed limit on image count or individual image size','Up to {size} of images per message'],
        ['画像の枚数と1枚あたりのサイズに固定の上限はありません','1メッセージの画像は合計{size}まで'],
        ['Sin límite fijo de cantidad ni de tamaño por imagen','Hasta {size} de imágenes por mensaje'],
        ['Aucune limite fixe de nombre ou de taille par image','Jusqu’à {size} d’images par message'],
        ['Keine feste Höchstzahl oder feste Größenbegrenzung pro Bild','Insgesamt bis zu {size} an Bildern pro Nachricht'],
        ['Нет фиксированного ограничения на число или размер отдельных изображений','До {size} изображений в одном сообщении'],
        ['Sem limite fixo de quantidade ou de tamanho por imagem','Até {size} de imagens por mensagem']
      ];
      let count=0;
      source=source.replaceAll('"attachment.dropDesc":',key=>{
        const [unlimited,total]=translations[count++];
        return '"attachment.dropNoFixedLimit":'+JSON.stringify(unlimited)+',"attachment.dropTotalSize":'+JSON.stringify(total)+','+key;
      });
      if(count!==translations.length)throw Error('Attachment locales changed');
      replace(/function imageSizeText\(bytes\)\{.*?\}(?=function attachmentErrorText)/,limits);
      replace('dropLimits:imageLimits===void 0?void 0:{count:imageLimits.maxImagesPerMessage,size:imageSizeText(imageLimits.maxImageBytes)}','dropLimits:imageDropLimits(t,imageLimits)');
      // The composer and its draft rebinding callbacks share the same controller.
      replace(/function concreteConversation\(ctx\)\{.*?return conversation\}/,'');
      replace('const composerBlocks=new ComposerBlockRegistry;','const composerBlocks=new ComposerBlockRegistry;const conversation=new ConversationController(ctx,{input:inputHub,blocks:composerBlocks,maxConcurrentFileUploads:fileUploadLimit});');
      replace('concreteConversation(ctx).rebindDraftFiles','conversation.rebindDraftFiles');
      replace('const conversation=concreteConversation(ctx);','');
      replace('ctx.plugin(ConversationController,{input:inputHub,blocks:composerBlocks,maxConcurrentFileUploads:fileUploadLimit});','');
      break;
    }
    case 'settings-models':
      replace(/welcomeTitle:`预览版说明`,welcomeBody:`[^`]*`,welcomeContinue:`继续`/,
        'welcomeTitle:"欢迎使用庭序 律师 AI",welcomeBody:'+JSON.stringify(
          '把需求和资料交给工作台，集中完成日常法律工作。\n\n客户接待｜生成可直接发给当事人的回复，内部分析单独保存。\n\n合同审查｜读取合同、梳理风险，导出批注版合同及 Word 意见书。\n\n办案整理｜持续整理时间线、证据缺口和待办，更正保留原记录。\n\n模拟法庭｜按五阶段演练，逐条保存发言，支持回读续接。\n\n在输入框描述需求，拖入或粘贴文档、图片，上传时可选择脱敏。\n\n左下角可打开律所知识库、连接本人微信。手机继续工作时，请保持电脑开机并联网。')+',welcomeContinue:"开始使用"');
      break;
    case 'skill': {
      const labels=require('../config/skill-labels.zh-CN.json').labels;
      replace('function SkillRow(props){','const qxSkillLabels = '+JSON.stringify(labels,null,2)+';const qxSkillLabel = name=>Object.hasOwn(qxSkillLabels,name)?qxSkillLabels[name]:name;function SkillRow(props){');
      replace('const summary=model.state===`stopped`?t(`row.stopped`):model.errorSummary??model.name;',
        'const summary=qxSkillLabel(model.name)+(model.state==="stopped"?" · "+t("row.stopped"):model.errorSummary?"："+model.errorSummary:"");');
      replace('className:SkillRow_module_css_default.card,"data-inspect-scope":true,','className:SkillRow_module_css_default.card,"data-skill-id":model.name,"data-inspect-scope":true,');
      replace('label:`/${node.data.name}`','label:"/"+qxSkillLabel(node.data.name)');
      for(const text of ['正在加载 skill','skill 加载失败','skill 加载已中止'])replace(text,text.replace(/ ?skill ?/,'技能'));
      replace('new TextSearchIndex(skills,skill=>({fuzzy:[skill.name]})).search(query).map(skill=>({name:skill.name,',
        'new TextSearchIndex(skills,skill=>({fuzzy:[skill.name,qxSkillLabel(skill.name)]})).search(query).map(skill=>({name:skill.name,label:qxSkillLabel(skill.name),');
      break;
    }
    case 'tool':
      return require('./tool-labels.cjs').transform(source,require('../config/tool-labels.zh-CN.json').labels);
    default:throw Error('Unknown Harness client '+name);
  }
  return source;
}
function prepare(modules){
  const manifest=require('../packaging/runtime-manifest.json');
  const version=require('../package.json').dependencies['@deepseek-ai/dsh'];
  const writes=[];
  for(const [name,[before,after]] of Object.entries(manifest.clients)){
    const dir=path.join(modules,'@deepseek-ai/dsh-client-ui-'+name),file=path.join(dir,'lib/client.js');
    if(JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8')).version!==version)throw Error('Unexpected Harness client version: '+name);
    const source=fs.readFileSync(file,'utf8'),digest=hash(source);
    if(digest===after)continue;
    const previous=name==='chat'&&digest==='14debfd8336ba82b5ab653d75650ed28a2a522e8eaa0a560a052acf370daf7f9';
    if(digest!==before&&!previous)throw Error('Unexpected Harness client input: '+name);
    const output=previous?source.replace(previousCopy,()=>copyBody):transform(name,source);
    if(hash(output)!==after)throw Error('Unexpected Harness client output: '+name);
    new vm.Script(output,{filename:file});
    writes.push({file,output});
  }
  for(const {file,output} of writes)fs.writeFileSync(file,output);
}
async function main(){
  const modules=path.join(root,'node_modules');
  if(process.platform==='win32'&&process.arch==='x64'){
    const {ensureWindowsOffice,checkWindowsModules}=require('../packaging/stage-harness.cjs');
    await ensureWindowsOffice(modules,path.resolve(process.env.QX_RELEASE_CACHE||path.join(root,'.local','downloads')),require('../packaging/stage.cjs').download);
    checkWindowsModules(modules);
  }
  require('../packaging/verify-runtime-manifest.cjs').verifyPatchInputs(require('../packaging/runtime-manifest.json').patches,modules);
  prepare(modules);
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1});
module.exports={prepare,transform};
