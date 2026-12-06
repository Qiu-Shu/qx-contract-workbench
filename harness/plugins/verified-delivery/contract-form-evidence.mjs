import {contractCategory} from './contract-priority.mjs';

// A read nominates labels. Only the archive can inspect the linked table cells or the printed PDF grid.
export function formCandidates(byLocation,visible,fields,source){
 const result=[],seen=new Set(),methods=[],headers=[];
 const groups=[...new Set(visible.map(r=>r[fields.group].split(/[_./-]/u)[0]))];
 const add=(group,kind,parts)=>{
  const keys=groups.filter(k=>contractCategory(k)===group);
  if(keys.length!==1)return;
  const first=parts[0],id=JSON.stringify([kind,first.location,first.quote]);
  if(seen.has(id))return;
  seen.add(id);
  result.push({key:keys[0],kind,value:first.quote,paragraph_id:first.location,quote:first.quote,source,source_quotes:parts});
 };
 for(const [location,hits] of byLocation)for(const {line} of hits){
  if(location!==line.location||line.optional)continue;
  const quote=line.quote.trim(),part={location,quote,role:'clause'};
  if(/^(?:合同|工程|项目|項目).{0,8}[总總][价價].{0,8}(?:[详詳]?[见見]|[载載]于)《[^》]{2,45}》[（(]附件[^）)]{1,8}[）)]。$/u.test(quote)&&
     !visible.some(r=>r[fields.claim].includes(quote.replace(/。$/u,''))))add('price','clause',[part]);
  const labels=quote.split('\t').filter(t=>/^(?:[訂定订][货貨購购]|下[单單]|[发發送交][货貨]|交付|出[貨货])日期$/u.test(t.trim()));
  if(/^(?:D-P\d+|word\/document\.xml:)/u.test(location))for(const raw of labels){
   const label=raw.trim();
   if(!visible.some(r=>r[fields.claim].includes(label)&&/未填|空白|留空/u.test(r[fields.claim])))
    add('delivery','word_date_field',[{...part,quote:label}]);
  }
  if(/^(?:P\d+-L\d+|page:\d+:native:)/u.test(location)){
   if(/第[\s_＿]+[种種].{0,12}(?:支付|缴付|繳付).{0,24}[：:]$/u.test(quote))methods.push(part);
   if(/付[款費费]比例\s+付[款費费]金[额額]/u.test(quote))headers.push(part);
  }
 }
 if(methods.length===1&&headers.length===1)add('payment','pdf_payment_grid',[...methods,...headers]);
 return result;
}
