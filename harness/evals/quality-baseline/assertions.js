const {evaluate}=require('./checks.cjs');
module.exports=(output,context)=>{
 const campaign=process.env.QX_EVAL_SUITE==='legal-knowledge'?require('./legal-knowledge/campaign.cjs'):null;
 const spec=(campaign?.cases||require('./cases.cjs')).find(c=>c.id===context.vars.caseId);
 try{return (campaign?.evaluate||evaluate)(JSON.parse(output),spec);}catch(error){return {pass:false,score:0,reason:error.message};}
};
