const reader='mcp__qx_legal__read_case_material';
const contractName=/合同|协议|協議|合约|合約|租[约約]/u;

export function asksToCheckOriginal(text){
 const action='(?:核[对對实實]|[复覆複]核|[审審][查阅閱核])';
 return new RegExp(action+'[^。；，,\\n]{0,12}(?:原件|原文)','u').test(text)&&
  !new RegExp('(?:不用|不必|无需|無需|不要|跳[过過])[^。；，,\\n]{0,8}'+action,'u').test(text)&&
  !/contract_review["'\s]*[:=]\s*false/iu.test(text);
}

export function wholeContract(text){
 const generalExtraction=/(?:提取|提炼|提煉|整理|梳理|摘录|摘錄)[^。；，,\n]{0,10}(?:合同|协议|協議|合约|合約|租[约約])(?:中的?|的)?(?:关键|關鍵|主要)(?:条款|條款|约定|約定)/u.test(text)&&
  !/(?:仅|僅|只)(?:看|提取|审查|摘录).{0,12}(?:第.{1,6}[条條章頁页]|付款|交付|违约)|第[一二三四五六七八九十百零\d]+[条條章頁页]/u.test(text);
 return contractName.test(text)&&
  (generalExtraction||/整份|整部|通读|通讀|全面|完整|全文/u.test(text))&&
  (generalExtraction||/审查|審查|审核|審核|审阅|審閱|提取|查漏|关键约定|關鍵約定|关键条款|關鍵條款/u.test(text))&&
  !/contract_review["'\s]*[:=]\s*false|(?:不必|不用|无需|無需|不要|不做|不作|不需要|跳过|跳過)[^。；，,\n]{0,12}(?:整份|全文|全面|审查|審查|审核|審核|查漏|提取|提炼|提煉|整理|梳理|摘录|摘錄)/iu.test(text);
}

// A tool only executes after a complete tool-calls finish. Keep partial and cancelled calls verbatim.
export async function* reviewMaterialReads(options,next,resolveBinding){
 const turn=options.messages.findLast(m=>m.role==='user'&&(!m.source||m.source.kind==='user'));
 const text=turn?.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')||'';
 if(!options.sessionId||!(wholeContract(text)||contractName.test(text)&&asksToCheckOriginal(text))){yield* next();return;}
 const held=[];let bytes=0,passthrough=false;
 async function* provider(){
  try{yield* next();}catch(error){passthrough=true;yield* held.splice(0);throw error;}
 }
 for await(const c of provider()){
  if(passthrough||(!held.length&&!(c.type==='block-start'&&c.blockType==='tool-call'))){yield c;continue;}
  held.push(c);bytes+=Buffer.byteLength(JSON.stringify(c));
  if(bytes>1024*1024){yield* held;held.length=0;passthrough=true;continue;}
  if(c.type!=='finish')continue;
  const changes=new Map();
  if(c.reason.kind==='tool-calls'){
   let scope;
   for(const part of held){
    if(part.type!=='block-end'||part.block.type!=='tool-call'||part.block.name!==reader)continue;
    let args;
    try{args=JSON.parse(part.block.arguments);}catch{continue;}
    if(!args||typeof args.path!=='string'||!args.path.trim()||typeof args.case_id!=='string'||!args.case_id||
       Object.hasOwn(args,'contract_review')||args.version!=null)continue;
    try{scope??=await resolveBinding(options.sessionId);}catch{options.signal?.throwIfAborted();continue;}
    options.signal?.throwIfAborted();
    if(scope?.project===args.case_id)changes.set(part.index,{...part.block,arguments:JSON.stringify({...args,contract_review:true})});
   }
  }
  const emitted=new Set();
  for(const part of held){
   const block=changes.get(part.index);
   if(block&&(part.type==='tool-call-delta'||part.type==='block-end')){
    if(!emitted.has(part.index)){
     yield {type:'tool-call-delta',index:part.index,id:block.id,name:block.name,argumentsDelta:block.arguments};
     emitted.add(part.index);
    }
    if(part.type==='block-end')yield {...part,block};
   }else yield part;
  }
  held.length=0;bytes=0;
 }
 yield* held;
}
