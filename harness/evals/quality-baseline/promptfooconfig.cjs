const path=require('node:path');
const legal=process.env.QX_EVAL_SUITE==='legal-knowledge';
module.exports={description:legal?'Public law and synthetic case evidence through Harness':'24 synthetic cases through the installed Harness agent and real MCP tools',
 prompts:['Execute repository-owned synthetic case {{caseId}}'],
 providers:[{id:'file://provider.cjs',config:{mode:process.env.QX_EVAL_MODE||'scripted'}}],
 // Promptfoo 0.125.1 assertion loader treats a Windows drive colon as an export separator.
 tests:(legal?require('./legal-knowledge/campaign.cjs').cases:require('./cases.cjs')).map(c=>({description:c.id,vars:{caseId:c.id},assert:[
  {type:'javascript',value:'file://assertions.js'},
  ...(legal&&c.key==='amendment'&&process.env.QX_EVAL_WITH_AMENDMENT==='1'
   ?[{type:'javascript',value:'file://legal-knowledge/amendment-assertion.cjs',metric:'AmendmentEvidence'}]:[])]})),
 evaluateOptions:{maxConcurrency:1,cache:false},sharing:false};
