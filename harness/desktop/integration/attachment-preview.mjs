export {compareContracts,resolveContractReference} from './contract-compare.mjs';
export {installContractComparison} from './contract-compare-api.mjs';
// Resolve only an opaque upload reference; actual file access remains with workspaceFiles.
export function attachmentPreviewPath(attachments,input){
  if(!input||typeof input!=='object'||Object.keys(input).some(key=>!['attachmentId','name','bytes'].includes(key))||
    typeof input.attachmentId!=='string'||!/^sha256:[a-f0-9]{64}$/.test(input.attachmentId)||
    typeof input.name!=='string'||!input.name||input.name.length>255||input.name==='.'||input.name==='..'||
    /[\\/:*?"<>|\x00-\x1f\x7f]/.test(input.name)||/[. ]$/.test(input.name)||
    !Number.isSafeInteger(input.bytes)||input.bytes<0)throw Error('Invalid attachment');
  const path=attachments?.fileHostPath?.({attachmentId:input.attachmentId,name:input.name,bytes:input.bytes});
  if(typeof path!=='string'||!path)throw Error('Attachment preview unavailable');
  return path;
}
import {realpath} from 'node:fs/promises';
import {relative,resolve} from 'node:path';
import {draftLocation} from '../../plugins/present/paths.mjs';
import {flatDraftReceipt} from './realname-scope.mjs';
import {fileHash} from './contract-compare.mjs';

export async function caseDraftReadGuard(ctx, workspace, sessionId, file){
  const root=resolve(workspace),declared=draftLocation(root,file);
  let target,actual;
  try{target=await realpath(file);actual=draftLocation(root,target);}catch(error){if(declared||error.code!=='ENOENT')throw error;}
  if(!actual&&!declared)return true;
  const denied=()=>Object.assign(Error('文稿归属或版本无法核对，请回到生成它的会话。'),{status:403});
  if(!sessionId||!actual||declared&&relative(file,target)!=='')throw denied();
  const binding=()=>ctx.serial('qx/knowledge/current-binding',sessionId);
  const before=await binding();
  if(!before?.project||!Number.isSafeInteger(before.revision)||actual.caseId&&actual.caseId!==before.project)throw denied();
  const receipt=actual.caseId?null:await flatDraftReceipt(ctx,root,{sessionId,path:target,binding:before});
  const recheck=async()=>{
    if(!actual.caseId&&(!receipt?.sha256||await fileHash(target)!==receipt.sha256))throw denied();
    const after=await binding();
    if(after?.project!==before.project||after.revision!==before.revision)throw denied();
  };
  if(!actual.caseId)await recheck();
  return recheck;
}
