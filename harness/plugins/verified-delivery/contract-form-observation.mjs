// A blank acceptance confirmation is evidence about this form, not the status of performance.
const emptyAcceptance=/^[□☐\uF0A3]\s*(?:已(?:经|經)?(?:完成)?[验驗]收|[验驗]收(?:合格|完毕|完畢|完成))$/u;
const blankSignature=/^(?:[验驗]收(?:人|方|人员|人員)?\s*)?(?:[签簽](?:字|名|章)(?:[确確][认認])?|[确確][认認]人[签簽][名字])\s*[:：][\s_＿]*$/u;
const blankObservation=/(?:未(?:被)?(?:[勾选選签簽]|打[勾钩鈎]|[填簽签][写寫署字名])|[无無](?:勾[选選]|[签簽][名字章])|(?:[栏欄框]|[签簽]字).*(?:留空|空白))/u;
const inferred=/([，,；;。])\s*(?:(?:因此|因而|故(?:而)?|所以|[据據]此|由此可[见見]|[这這][说說]明)\s*(?:[认認]定)?)?(?:本次|本[项項])?(?:[验驗]收(?:工作|程序|手续|手續)?(?:尚|仍)?未(?:完成|[进進]行)|(?:尚|仍)?未(?:实际|實際)?(?:完成|[进進]行)?[验驗]收)[。.]?$/u;
const numbered=/^\[([\w-]+)\]\s*(.*)$/u;
const address=/^(.+?)(\d+)$/u;
const fieldStart=/(?:日期|地址|[时時][间間]|方式|[费費]用|地点|地點|要求|[标標]准|[标標]準|[备備][注註]|金[额額]|数量|數量|条款|條款|[:：])$/u;

export const hasBlankAcceptance=read=>read.chunks?.some(c=>typeof c.text==='string'&&/[□☐\uF0A3]\s*(?:已(?:经|經)?(?:完成)?[验驗]收|[验驗]收(?:合格|完毕|完畢|完成))/u.test(c.text));

export function qualifyBlankAcceptance(row,fields,reads){
 const claim=row[fields.claim],quote=row[fields.quote],label=row[fields.location];
 const ending=typeof claim==='string'&&inferred.exec(claim);
 if(!emptyAcceptance.test(quote)||!ending||!blankObservation.test(claim.slice(0,ending.index).split(/[，,；;。\n]/u).at(-1)))return;
 const hits=new Map();
 for(const read of reads){
  if(!read.readArgs?.contract_review||read.historical_snapshot||!read.path||!read.sha256||!read.material_version)continue;
  for(const chunk of read.chunks||[]){
   if(!chunk.read_id||typeof chunk.text!=='string')continue;
   const parts=[];
   const add=(sourceLabel,text,at)=>{
    const start=Array.from(chunk.text.slice(0,at)).length;
    parts.push({path:read.path,sha256:read.sha256,version:read.material_version,read_id:chunk.read_id,chunk:chunk.ordinal,
     label:sourceLabel,raw:text,start,end:start+Array.from(text).length,...(read.revision_mode&&{revision_mode:read.revision_mode})});
   };
   if(label===chunk.location){
    // A Word grid row is one receipt with tab-delimited cells. Both observations must be in the same cell.
    const cells=chunk.text.split('\t'),matched=cells.filter(c=>c.split(/\r?\n/u)[0]===quote);
    if(matched.length!==1)continue;
    const lines=matched[0].split(/\r?\n/u);
    if(lines.length!==2||!blankSignature.test(lines[1]))continue;
    const at=cells.slice(0,cells.indexOf(matched[0])).reduce((n,c)=>n+c.length+1,0);
    add(label,quote,at);add(label,lines[1],at+matched[0].length-lines[1].length);
   }else{
    const lines=[...chunk.text.matchAll(/^[^\r\n]+/gmu)];
    const at=lines.findIndex(m=>numbered.exec(m[0])?.[1]===label);
    if(at<0)continue;
    const a=numbered.exec(lines[at][0]),b=numbered.exec(lines[at+1]?.[0]||'');
    const left=address.exec(label),right=b&&address.exec(b[1]);
    if(a[2]!==quote||!left||!right||left[1]!==right[1]||Number(right[2])!==Number(left[2])+1||!blankSignature.test(b[2]))return;
    if(lines.slice(at+1).some(m=>numbered.exec(m[0])?.[1]===label))return;
    // Without a following field boundary, a name/date on the next line might fill the signature.
    const next=numbered.exec(lines[at+2]?.[0]||'');
    if(!next||!fieldStart.test(next[2])||lines[at+2].index-lines[at+1].index-lines[at+1][0].length>2)return;
    add(label,quote,lines[at].index+lines[at][0].length-quote.length);
    add(b[1],b[2],lines[at+1].index+lines[at+1][0].length-b[2].length);
   }
   hits.set(JSON.stringify([read.path,read.sha256,read.material_version,read.revision_mode,chunk.ordinal,parts[0].start]),parts);
  }
 }
 if(hits.size!==1)return;
 return {claim:claim.replace(inferred,'$1仅凭此栏不能确定实际验收状态。'),sources:hits.values().next().value};
}
