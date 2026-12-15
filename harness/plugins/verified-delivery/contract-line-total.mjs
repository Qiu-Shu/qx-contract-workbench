// Correct the basis of a total only when the numbered goods, quantities, units and
// unit prices in the claim reconcile to the same labelled table in the current read.
const summary=/^合同总价为(\d{1,12}(?:\.\d{1,2})?)元(?:（大写：[零〇壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整正]+）)?，由([1-9]\d?)项商品成交单价合计构成：(.+)。$/u;
const claimItem=/^第([1-9]\d?)项(.+?)([1-9]\d{0,6})([\p{Script=Han}]{1,3})(\d{1,12}(?:\.\d{1,2})?)元$/u;
const amountLine=/^([1-9]\d{0,6})\s+([\p{Script=Han}]{1,3})\s+(\d{1,12}(?:\.\d{1,2})?)$/u;
const labelLine=/^\[(P\d+-L)(\d+)\]\s*(.*)$/u;
const totalLine=/^合同总价[（(]元[）)]\s*(\d{1,12}(?:\.\d{1,2})?)$/u;
export function cents(amount){
 const [yuan,fraction='']=amount.split('.');
 return BigInt(yuan)*100n+BigInt(fraction.padEnd(2,'0'));
}
function containsDescription(source,description){
 // Printed tables can separate model, colour and size with other column values.
 const tidy=s=>s.normalize('NFKC').replace(/\s/gu,'');
 const chars=tidy(source);let offset=0;
 for(const c of tidy(description)){
  offset=chars.indexOf(c,offset);
  if(offset<0)return false;
  offset+=c.length;
 }
 return true;
}
function matchesTable(lines,items){
 let next=0,description='';
 for(const line of lines){
  const amounts=amountLine.exec(line);
  if(amounts){
   const item=items[next];
   if(!description||!item||!containsDescription(description,item[2])||
     item[3]!==amounts[1]||item[4]!==amounts[2]||cents(item[5])!==cents(amounts[3]))return false;
   next++;description='';continue;
  }
  const numbered=/^([1-9]\d?)\s+(.+)$/u.exec(line);
  if(numbered){
   if(description||Number(numbered[1])!==next+1||next>=items.length)return false;
   description=numbered[2];
  }else if(description)description+=line;
  else return false;
 }
 return !description&&next===items.length;
}

export function verifiedLineTotal(row,fields,reads){
 const claim=row[fields.claim],quote=row[fields.quote],label=row[fields.location];
 if(typeof claim!=='string'||!claim.includes('成交单价合计'))return null;
 const stated=summary.exec(claim),total=totalLine.exec(quote);
 if(!stated||!total||cents(stated[1])!==cents(total[1]))return null;
 const items=stated[3].split('；').map(s=>claimItem.exec(s));
 if(items.length!==Number(stated[2])||items.some((item,i)=>!item||Number(item[1])!==i+1))return null;
 const weighted=items.reduce((sum,item)=>sum+BigInt(item[3])*cents(item[5]),0n);
 const unweighted=items.reduce((sum,item)=>sum+cents(item[5]),0n);
 if(weighted!==cents(total[1])||weighted===unweighted)return null;
 const identity=r=>JSON.stringify([r.case_id,r.path,r.sha256,r.material_version,r.revision_mode??null]);
 if(!reads.length||reads.some(r=>r.historical_snapshot||!r.readArgs?.contract_review||!r.case_id||
    !r.path||!r.sha256||!r.material_version||identity(r)!==identity(reads[0])))return null;
 const seen=new Map();let evidence;
 for(const read of reads)for(const chunk of read.chunks||[]){
  if(!chunk.read_id||!Number.isSafeInteger(chunk.ordinal)||typeof chunk.text!=='string')continue;
  if(seen.has(chunk.ordinal)){
   if(seen.get(chunk.ordinal)!==chunk.text)return null;
   continue;
  }
  seen.set(chunk.ordinal,chunk.text);
  if(!chunk.text.includes('['+label+']'))continue;
  const lines=Array.from(chunk.text.matchAll(/^[^\r\n]+/gmu),match=>({line:labelLine.exec(match[0]),position:match.index}));
  const at=lines.findIndex(({line})=>line&&line[1]+line[2]===label);
  if(at<0)continue;
  if(evidence||lines.slice(at+1).some(({line})=>line&&line[1]+line[2]===label))return null;
  const target=lines[at].line;
  if(target[3]!==quote)return null;
  let head=at-1;
  while(head>=0&&lines[head].line&& !/^单位\s+成交单价$/u.test(lines[head].line[3]))head--;
  if(head<1||!lines[head].line)return null;
  // The quantity label can wrap across preceding lines. Require both headings.
  const heading=lines.slice(Math.max(0,head-2),head).map(l=>l.line?.[3]||'').join('').replace(/\s/gu,'');
  if(!heading.endsWith('数量'))return null;
  const table=lines.slice(head,at+1).map(l=>l.line);
  if(table.some((line,i)=>!line||line[1]!==target[1]||Number(line[2])!==Number(target[2])-table.length+1+i)||
    !matchesTable(table.slice(1,-1).map(line=>line[3]),items))return null;
  const position=lines[at].position+target[0].length-target[3].length;
  const start=Array.from(chunk.text.slice(0,position)).length;
  evidence={path:read.path,sha256:read.sha256,version:read.material_version,chunk:chunk.ordinal,
   read_id:chunk.read_id,label,text:quote,start,end:start+Array.from(quote).length,
   ...(read.revision_mode?{revision_mode:read.revision_mode}:{})};
 }
 return evidence?{claim:claim.replace('成交单价合计','按数量与成交单价计算的各项金额合计'),source:evidence}:null;
}
