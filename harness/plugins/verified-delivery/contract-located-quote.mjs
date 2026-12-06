const lineTag=/^[\t\p{Zs}]*\[([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)\][\t\p{Zs}]*/u;
const horizontal=/[\t\p{Zs}]+/gu;
const emptyBox=/[□☐\uF0A3]/gu;

function compact(text){
 // Spaces between digits or Latin letters can change a quantity or a name.
 return text.replace(/(?<=[\dA-Za-z])[\t\p{Zs}]+(?=[\dA-Za-z])/gu,'\u0000').replace(horizontal,'');
}

const article=/^第[〇零一二三四五六七八九十百千\d]+[条條章節节][\t\p{Zs}]*([^。，,；;！？!?]{2,35})$/u;

function blankFieldHeading(target,source,claim,needle){
 if(!target.read.path.toLowerCase().endsWith('.txt')||!/^[\t\p{Zs}_＿.。]*$/u.test(target.text)||
  typeof claim!=='string'||!/(?:未填|未填寫|空白|留白)/u.test(claim))return null;
 const number=/^([A-Za-z]\w*-P)(\d+)$/u.exec(target.label);
 if(!number)return null;
 const at=Number(number[2]),near=source.filter(s=>s.chunk===target.chunk&&s.read===target.read);
 const index=near.indexOf(target),previous=near[index-1],next=near[index+1];
 const adjacent=n=>number[1]+String(n).padStart(number[2].length,'0');
 if(previous?.label!==adjacent(at-1)||next?.label!==adjacent(at+1)||previous.keyText!==needle)return null;
 const title=article.exec(previous.text);
 if(!title||!article.test(next.text)||!claim.includes(title[1].trim())||
  source.some(s=>s!==previous&&s.keyText.includes(needle)))return null;
 // An unlabelled value line between labelled rows must not be mistaken for an empty field.
 const between=target.chunk.text.slice(previous.position+previous.text.length,next.position);
 if(between.trim().split(/\r?\n/u).length!==2)return null;
 return previous;
}

// Recover only an observed, labelled row of the bound material. The caller verifies
// case/version before rendering and again before adding its receipt to a saved note.
export function prepareLocatedContractQuotes(reads){
 const lines=new Map();
 for(const read of reads){
  if(read.historical_snapshot||!read.readArgs?.contract_review||!read.path||!read.sha256||!read.material_version)continue;
  for(const chunk of read.chunks||[]){
   if(!chunk.read_id||typeof chunk.text!=='string')continue;
   for(const match of chunk.text.matchAll(/^[^\r\n]+/gmu)){
    const tag=lineTag.exec(match[0]);
    if(!tag)continue;
    const text=match[0].slice(tag[0].length).trimEnd(),position=match.index+tag[0].length;
    if(!text)continue;
    const key=JSON.stringify([read.path,read.sha256,read.material_version,read.revision_mode,chunk.ordinal,position,text]);
    lines.set(key,{label:tag[1],text,keyText:compact(text),position,chunk,read});
   }
  }
 }
 const source=[...lines.values()],byLabel=Map.groupBy(source,s=>s.label);
 return (row,fields)=>resolveContractQuote(row,fields,source,byLabel);
}

function resolveContractQuote(row,fields,source,byLabel){
 const label=row[fields.location],quote=row[fields.quote];
 if(typeof label!=='string'||typeof quote!=='string'||quote.length>2000||/[\r\n]/u.test(quote))return null;
 const needle=compact(quote);
 if(needle.length<5)return null;
 const targets=byLabel.get(label)||[];
 if(targets.length!==1)return null;
 const reported=targets[0],heading=blankFieldHeading(reported,source,row[fields.claim],needle);
 const target=heading??reported;
 if(!heading&&(target.text===quote||target.text.length>2000))return null;
 const equivalent=target.keyText===needle||target.keyText.replace(emptyBox,'')===needle;
 if(!heading&&!equivalent){
  // A short exact excerpt may occur under two different clauses. The complete
  // reported line must disambiguate it without moving the reported location.
  if(!target.text.includes(quote)||!source.some(s=>s!==target&&s.text.includes(quote)))return null;
 }
 if(source.some(s=>s!==target&&s.keyText.includes(target.keyText)))return null;
 const {read,chunk}=target,start=Array.from(chunk.text.slice(0,target.position)).length;
 return {label:target.label,text:target.text,path:read.path,sha256:read.sha256,version:read.material_version,
  chunk:chunk.ordinal,read_id:chunk.read_id,start,end:start+Array.from(target.text).length,
  ...(read.revision_mode?{revision_mode:read.revision_mode}:{})};
}
