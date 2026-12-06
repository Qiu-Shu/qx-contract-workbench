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
import {relative,resolve,sep} from 'node:path';

export async function caseDraftReadGuard(ctx, workspace, sessionId, file){
  const root=resolve(workspace);
  const owner=p=>relative(root,p).split(sep).join('/').match(/^drafts\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\//i)?.[1].toLowerCase();
  const declared=owner(file);
  let actual;
  try{actual=owner(await realpath(file));}catch(error){if(declared||error.code!=='ENOENT')throw error;}
  if(!actual&&!declared)return true;
  const denied=()=>Object.assign(Error('该 Word 草稿不属于当前案件。'),{status:403});
  if(declared&&actual!==declared)throw denied();
  const binding=()=>ctx.serial('qx/knowledge/current-binding',sessionId);
  const before=await binding();
  if(!actual||actual!==before?.project||!Number.isSafeInteger(before.revision))throw denied();
  return async()=>{
    const after=await binding();
    if(after?.project!==actual||after?.revision!==before.revision)throw denied();
  };
}
