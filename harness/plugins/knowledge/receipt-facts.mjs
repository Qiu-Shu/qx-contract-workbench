import layout from '../../desktop/integration/citation-layout.cjs';

// Compare an explicitly identified recipient, document and time. Receipt of a
// document says nothing about payment, submission, admissibility or authenticity.
const party='(?:本案(?:的)?(?:原告|被告|申请人|被申请人|原告方|被告方)?|本项目|原告方?|被告方?|申请人|被申请人|甲方|乙方|丙方|我方|本所|我所|本院|仲裁庭|[\\p{Script=Han}]{1,12}(?:有限公司|公司|律师事务所))';
const document='(?:[\\p{Script=Han}A-Za-z0-9（）()－-]{0,18}(?:凭证|回单|回执|回证|收据|发票|账单|清单|申请书|通知书|决定书|起诉状|意见书|判决书|报告|鉴定书|证书|证明|合同|协议|材料|文件|附件|原件|复印件|扫描件|验收单|签收单|送货单)|附件[一二三四五六七八九十0-9]+)';
const status='(?:尚未能|仍未能|尚未曾|还没有|尚没有|仍没有|尚未|仍未|还未|暂未|没有|未曾|未|没|已经|现已|确已|已|确实)?';
const action='('+status+'(?:收到|收悉|收讫|接收到|接收|接获)(?:了)?)';
const wholeParty=new RegExp('^'+party+'$','u');
const continuation=new RegExp('^(?:又)?'+action+'('+document+')?$','u');
const funds='(?:款项|货款|尾款|预付款|合同款|服务费|保证金|价款)';
const arrival=new RegExp('^('+party+')?(?:的)?('+funds+')('+status+'(?:到账|到帐)(?:了)?)$','u');
const payment=new RegExp('^('+party+')?('+status+'(?:支付|付款)(?:了)?)('+funds+')?$','u');
const patterns=[
  new RegExp('^('+party+')'+action+'('+document+')$','u'),
  new RegExp('^('+party+')(?:的)?('+document+')'+action+'$','u'),
  new RegExp('^('+document+')(?:已)?由('+party+')'+action+'$','u')
];
const qualifier=/假设|如果|只要|倘若|若是|^若|前提|条件(?:成立|成就)|此前的情况|历史|曾经|他案|另案|其他案件|第三方转述|据称|称[：:]|声称|转述|引述|举例|示例|样例|模板|草案|待证|待核|争议焦点/u;
const timeMarker=/(?:截至|截止至?|于)?(?:\d{4}年\d{1,2}月(?:\d{1,2}日)?|\d{4}-\d{2}-\d{2}|\d{1,2}月\d{1,2}日)(?:为止)?|最初|起初|当时|此前|先前|原先|当初|后来|随后|之后|其后|此后|截至目前|目前|当前|现在|迄今|至今/u;
const datedComma=new RegExp('('+timeMarker.source+')[，,]','gu');
const causal=/^(?:因此|所以|故而|故|由此可知|由此可见|可见)/u;

function statement(literal,previous){
  let phrase=literal.replace(/[。！!；;]$/u,'').replace(/^(?:事实判断|核对结果|结论)[：:]\s*/u,'');
  const inferred=causal.test(phrase);phrase=phrase.replace(causal,'');
  const when=phrase.match(timeMarker);
  if(when){
    const before=phrase.slice(0,when.index),after=phrase.slice(when.index+when[0].length);
    // A date embedded in a document name is not the time of the receipt event.
    if(before&&(!wholeParty.test(before)||!/^(?:已|未|尚|仍|还|没|收|接|付|支|到)/u.test(after)))return;
    phrase=(before+after).trim();
  }
  let match,recipient,object,operation,kind='收件';
  if((match=patterns[0].exec(phrase))){[,recipient,operation,object]=match;}
  else if((match=patterns[1].exec(phrase))){[,recipient,object,operation]=match;}
  else if((match=patterns[2].exec(phrase))){[,object,recipient,operation]=match;}
  else if((match=arrival.exec(phrase))){[,recipient,object,operation]=match;kind='到账';}
  else if((match=payment.exec(phrase))){[,recipient,operation,object]=match;kind='付款';object||='款项';}
  else if(previous?.kind==='收件'&&/^(?:后来|随后|之后|其后|此后)$/u.test(when?.[0])&&(match=continuation.exec(phrase))){
    recipient=previous.recipient;object=match[2]||previous.object;operation=match[1];
  }else return;
  // Only an immediately preceding explicit case statement can supply an omitted case subject.
  recipient||=previous?.recipient==='本案'?'本案':'';
  if(!recipient||qualifier.test(recipient)||qualifier.test(object))return;
  recipient=recipient.replace(/^本案的?(?=原告|被告|申请人|被申请人)/u,'').replace(/^(原告|被告)方$/u,'$1');
  object=object.replace(/^的/u,'').replace(/^支付凭证$/u,'付款凭证');
  const date=(when?.[0]||'').replace(/截止至?/u,'截至').replace(/为止$/u,'')
    .replace(/(\d{4})年(\d{1,2})月(?:(\d{1,2})日)?$/u,(_,y,m,d)=>y+'-'+m.padStart(2,'0')+(d?'-'+d.padStart(2,'0'):''))
    .replace(/^(?:截至目前|目前|当前|现在|迄今|至今)$/u,'当前');
  return {kind,recipient,object,date,received:!/(?:未|没)/u.test(operation),
    ...(inferred&&previous?.kind==='收件'&&kind!=='收件'&&previous.recipient===recipient&&{basis:previous})};
}

export function receiptStatements(text,withSource=false){
  const result=[];
  // Keep original line/column positions as we mask speech and citation markup.
  const prose=layout.visibleText(text).replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|"[^"]*(?:"|$)|‘[^’]*(?:’|$)/gu,
    span=>'◇'+span.slice(1).replace(/[^\r\n]/g,' '))
    .replace(/[，,（(]?[ \t]{0,8}(?:依据|引文|原文|引句|见)?[：:]?[ \t]{0,8}◇[ \t]*KB:[a-f0-9-]{36}:\d+:[a-f0-9]{12}:[a-f0-9]{16}[）)]?[ \t]*$/gmu,
      span=>'。'.padEnd(span.length));
  const originals=withSource?text.split(/\r?\n/u):[];
  let context='',previous;
  for(const [i,line] of prose.split(/\r?\n/u).entries()){
    const displayed=line.trim().replace(/\*\*|__/gu,'');
    if(!displayed){previous=undefined;continue;}
    if(/^#{1,6}\s/u.test(displayed)||/[：:]$/u.test(displayed)||
        qualifier.test(displayed)&&/[，,]$|如下[。.]?$/.test(displayed)){
      context=displayed;previous=undefined;continue;
    }
    if(/^>|^[`~]|^\|/u.test(displayed)||(qualifier.test(context)||timeMarker.test(context))){previous=undefined;continue;}
    let nextSentence=line.indexOf(displayed);
    for(const sentence of displayed.split(/(?<=[。！？!?；;])/u)){
      const sentenceAt=nextSentence;
      nextSentence+=sentence.length;
      if(/[？?]|◇/u.test(sentence)||qualifier.test(sentence)){previous=undefined;continue;}
      // A comma after a date belongs to the statement. Keep it in the exact citation.
      const dateCommas=new Set(Array.from(sentence.matchAll(datedComma),m=>m.index+m[0].length-1));
      const ends=Array.from(sentence.matchAll(/[，,]/gu),m=>m.index).filter(at=>!dateCommas.has(at));
      let from=0;
      for(const end of [...ends,sentence.length]){
        const part=sentence.slice(from,end),partAt=sentenceAt+from;
        from=end+1;
        const literal=part.trim().replace(/^(?:[-+*]\s+|\d+[.、)]\s*)/u,'');
        previous=statement(literal.replace(datedComma,'$1'),previous);
        if(!previous)break; // An unparsed lead-in can attribute or qualify the whole sentence.
        const column=partAt+part.indexOf(literal);
        if(withSource&&line.trim()===displayed&&originals[i]?.slice(column,column+literal.length)===literal)
          previous.quote=literal;
        result.push(previous);
      }
    }
  }
  return result;
}
const key=item=>[item.kind,item.recipient,item.object].join('\u0000');

export function receiptFactIssues(claims,materials){
  const groups=new Map();
  for(const [reference,source] of materials){
    for(const item of receiptStatements(source,true)){
      const id=key(item),items=groups.get(id)||[];
      items.push({...item,reference});
      groups.set(id,items);
    }
  }
  for(const claim of claims){
    const items=groups.get(key(claim))||[],same=items.filter(item=>item.date===claim.date);
    const relevant=claim.date?same:items;
    if(relevant.some(item=>item.received)&&relevant.some(item=>!item.received))
      return [{code:'receipt_fact_unsettled',sources:relevant,reason:'已读材料记录了不同的'+claim.kind+'状态。请分别核对来源、主体、对象和日期，原句保留，相关事实仍待澄清。'}];
    const opposite=same.filter(item=>item.received!==claim.received);
    if(opposite.length)return [{code:'receipt_fact_conflict',sources:opposite,
      reason:'正文对'+claim.kind+'状态的判断与本轮已核回的案件材料相反，已撤回该断言。请核对材料来源、当事人及日期。'}];
    if(claim.basis&&!same.some(item=>item.received===claim.received)){
      const basis=groups.get(key(claim.basis))?.filter(item=>item.date===claim.basis.date&&item.received===claim.basis.received);
      if(basis?.length)return [{code:'receipt_fact_inference',sources:basis,reason:'凭证的收件记录无法确定款项是否支付或到账，已撤回这项推论。请另核交易流水、收付主体和时间。'}];
    }
  }
  return [];
}
