import {guardStream,isAgentLoopRequest} from './core.mjs';
import {createObligationReviewer} from './contract-obligation-review.mjs';
import {reviewMaterialReads} from './read-mode.mjs';
import {lawHistoryMessages,consultationDraftMessages} from './knowledge-summary.mjs';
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
 function dispatch(options,next,draftTurn){
  if(options.provider!=='deepseek-official')return next();
  const messages=draftTurn&&options.reasoningEffort==='low'
   ?consultationDraftMessages(options.messages,draftTurn):lawHistoryMessages(options.messages);
  // Only an actual loop request carries the Harness identity. This derived call
  // passes through the normal provider once, inside the original delivery guard.
  return messages===options.messages?next():ctx.llm.stream({...options,messages});
 }
 ctx.on('llm/stream',(options,next)=>isAgentLoopRequest(options)?guardStream(options,
  draftTurn=>review(options,()=>reviewMaterialReads(options,()=>dispatch(options,next,draftTurn),binding),config.workspace,binding),config.workspace,
  sessionId=>ctx.serial('qx/knowledge/resolve-session',sessionId),
  request=>ctx.serial('qx/knowledge/recheck-read',request),
  request=>ctx.serial('qx/knowledge/check-final-access',request),
  sessionId=>ctx.serial('qx/knowledge/current-turn-audit',sessionId),
  note=>ctx.llm.stream({...options,messages:[...lawHistoryMessages(options.messages),note]})):next());
}
