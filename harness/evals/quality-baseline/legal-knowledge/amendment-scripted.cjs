// Offline provider control for the fixed public amendment fixture. Live models never receive this script.
const materialTool='mcp__qx_legal__read_case_material';
const searchTool='mcp__qx_knowledge__search_law';
const readTool='mcp__qx_knowledge__read_law';

function isoDate(year,month,day){
  return [year,month.padStart(2,'0'),day.padStart(2,'0')].join('-');
}

function cite(row,text){
  const ref=row?.receipt?.native_ref;
  if(row?.state!=='read'||!text||!ref?.quote.includes(text)||row.citation_label!=='LAW:'+ref.citation_id)
    throw Error('本轮未取得对应的固定引文。');
  return '「'+text+'」 '+row.citation_label;
}

function* workflow(spec,caseId){
  const material=yield [materialTool,{case_id:caseId,path:'合成材料.txt'}];
  const fact=material.chunks?.map(chunk=>chunk.text).join('\n')||'';
  const dates=/分别以(\d{4})年(\d{1,2})月(\d{1,2})日和(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日为行为日/u.exec(fact);
  if(material.case_id!==caseId||!dates)throw Error('本轮没有从本案合成原件读到两个行为日。');
  const days=[isoDate(dates[1],dates[2],dates[3]),isoDate(dates[4]||dates[1],dates[5],dates[6])];
  const originals=[];
  for(const date of days){
    const search=yield [searchTool,{query:spec.query,limit:1,conduct_date:date}];
    const locator=search.matches?.[0]?.locator;
    if(locator?.conduct_date!==date)throw Error('本轮缺少该行为日的候选定位。');
    const row=yield [readTool,locator];
    if(row.receipt?.quality?.context?.conduct_date!==date)throw Error('读回收据与所查行为日不符。');
    originals.push(row);
  }
  const lines=[];
  let effective;
  const related=originals[1].related_reads||[];
  for(const position of ['第一项','第八项']){
    const locator=related.find(link=>link.position===position)?.locator;
    if(!locator)throw Error('本轮缺少修正案'+position+'的独立原件定位。');
    const row=yield [readTool,locator];
    const text=row.receipt?.native_ref?.quote;
    if(!text)throw Error('本轮未读到修正案原文。');
    if(position==='第八项'){
      const commencement=/自(\d{4})年(\d{1,2})月(\d{1,2})日起施行/u.exec(text);
      if(!commencement)throw Error('第八项中缺少可核对的施行日期。');
      effective=isoDate(...commencement.slice(1));
    }
    // The item's two published paragraphs include the revised rule and its added second paragraph.
    for(const paragraph of text.split(/\r?\n/u).filter(line=>line.trim())){
      const quote=paragraph.replace(/^.*?将该条修改为：[“"]/u,'').replace(/^[“"]|[”"]$/gu,'');
      lines.push('修正案（十二）'+position+'规定'+cite(row,quote)+'。');
    }
  }
  lines.unshift(...originals.map((row,i)=>{
    const when=days[i]<effective?'早于':days[i]===effective?'正值':'晚于';
    return days[i]+' 的行为日'+when+'修正案施行日。该日查询读回的旧第 165 条载明'+cite(row,row.receipt.native_ref.quote)+'。';
  }));
  lines.push('三月案还须结合修正后的条文。两案的主体、行为、获利或损失及过渡规则仍需逐案核对，法律适用待律师复核。');
  return lines.join('\n\n');
}

module.exports=function amendmentScripted(spec,ready){
  const steps=workflow(spec,ready.case_id);
  let step=0,pending;
  return async options=>{
    let row;
    if(pending){
      const result=options.messages.findLast(m=>m.role==='tool'&&m.toolCallId===pending);
      if(!result||result.isError||result.content.length!==1||result.content[0].type!=='text')
        throw Error('本轮未收到所请求工具的成功结果。');
      row=JSON.parse(result.content[0].text);
    }
    const next=steps.next(row);
    if(next.done)return {blocks:[{type:'text',text:next.value}]};
    const [name,args]=next.value;
    pending='amendment-'+(++step);
    return {blocks:[{type:'tool-call',id:pending,name,arguments:JSON.stringify(args)}]};
  };
};
