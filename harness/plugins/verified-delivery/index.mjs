import {guardStream,isAgentLoopRequest} from './core.mjs';
import {createObligationReviewer} from './contract-obligation-review.mjs';
import {reviewMaterialReads} from './read-mode.mjs';
export const name='qx-verified-delivery';
export const inject=['llm'];
export function apply(ctx,config={}){
 if(!config.workspace)throw Error('受约束交付需要当前工作区。');
 const review=createObligationReviewer(async(options,prompt,usage)=>{
  const request={...options,tools:[],maxTokens:Math.min(options.maxTokens||1200,1200),
   messages:[{id:crypto.randomUUID(),role:'user',content:[{type:'text',text:prompt}]}]};
  let text='',ok=false;
  for await(const chunk of ctx.llm.stream(request)){
   options.signal?.throwIfAborted();
   if(chunk.type==='block-end'&&chunk.block.type==='text')text+=chunk.block.text;
   if(text.length>16000)return '';
   if(chunk.type==='usage')usage.push(chunk);
   if(chunk.type==='finish')ok=chunk.reason.kind==='stop';
  }
  return ok?text:'';
 });
 const binding=sessionId=>ctx.serial('qx/knowledge/resolve-session',sessionId);
 ctx.on('llm/stream',(options,next)=>isAgentLoopRequest(options)?guardStream(options,
  ()=>review(options,()=>reviewMaterialReads(options,next,binding),config.workspace,binding),config.workspace,
  sessionId=>ctx.serial('qx/knowledge/resolve-session',sessionId),
  request=>ctx.serial('qx/knowledge/recheck-read',request),
  request=>ctx.serial('qx/knowledge/check-final-access',request),
  sessionId=>ctx.serial('qx/knowledge/current-turn-audit',sessionId)):next());
}
