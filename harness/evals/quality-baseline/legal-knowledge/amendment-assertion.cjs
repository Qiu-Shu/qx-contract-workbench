// Report evidence coverage separately from the campaign's frozen original score.
module.exports=output=>{
 let audit;
 try{audit=JSON.parse(output).amendmentAudit;}catch{}
 const pass=audit?.passed===true;
 return {pass,score:pass?1:0,reason:pass?'同一回答的行为日、旧条文与修正案依据均已核对。法律适用仍待复核。':
  '刑法题依据覆盖未通过。'+(audit?.missing?.join('、')||audit?.reason||'缺少核验结果。')};
};
