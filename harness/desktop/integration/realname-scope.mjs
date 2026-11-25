import {basename, resolve, relative} from 'node:path';
import {createHash} from 'node:crypto';
import {isCaseId,unpackKnowledgeResult} from './knowledge-memory.mjs';
import {attachmentReference} from './knowledge-materials.mjs';

const legal = 'mcp__qx_legal__';
const documents = new Set(['write_word_draft','write_review_word','write_contract_opinion',
  'generate_document_from_template','render_custom_word_template'].map(n=>'mcp__qx_materials__'+n));
const caseWriters = new Set(['export_case','generate_judge_dossier','build_source_bound_litigation',
  'generate_litigation_document','save_source_bound_register','assess_employment_termination',
  'assess_employment_terms','save_employment_review'].map(n=>legal+n));
const reviewed = /^已复核脱敏文字-[a-f0-9]{16}\.txt$/;
const sha = /^[a-f0-9]{64}$/;
const fail = message => { throw Error(message); };
const hash = value=>createHash('sha256').update(value).digest('hex');
const receiptKey=(sessionId,path,sha256)=>'private-word-scope:'+hash(JSON.stringify([sessionId,path,sha256]));

export function installRealnameReceipts(ctx,store,ensureScope) {
  ctx.on?.('qx/privacy/generation-binding',({sessionId,path,sha256})=>store.setting(receiptKey(sessionId,path,sha256)));
  ctx.on?.('tools/execute',async(exec,next)=>{
    if (!documents.has(exec.name)&&exec.name!==legal+'generate_judge_dossier') return next();
    const session=exec.agent?.session?.id;
    let before;
    try {await ensureScope(session);before=store.bindingInfo(session);} catch {/* Preserve the ordinary draft tool. */}
    const result=await next();
    if (before) {
      try {
        const after=store.bindingInfo(session);
        const value=unpackKnowledgeResult(result)||(!result.isError&&unpackKnowledgeResult({content:result.content}));
        const file=value?.word||value;
        if (typeof file?.path==='string'&&sha.test(file.sha256))
          store.setting(receiptKey(session,file.path,file.sha256),{project:before.project,revision:before.revision,
            stable:before.project===after.project&&before.revision===after.revision});
      } catch {/* Missing receipts cannot authorize a rebound session. */}
    }
    return result;
  });
}

export async function realnameScope(ctx, workspace, {sessionId,path}) {
  if (typeof sessionId!=='string'||!sessionId||sessionId.length>200||typeof path!=='string'||path.length>4096)
    fail('请选择当前会话的 Word 成果。');
  const key = relative(workspace,resolve(workspace,path)).replaceAll('\\','/');
  if (!/^drafts\/[^/]+\.docx$/i.test(key)) fail('仅支持工作台生成的 Word 成果。');
  const binding = await ctx.serial('qx/knowledge/compare-scope',sessionId);
  if (!binding||typeof binding.project!=='string'||!Number.isInteger(binding.revision))
    fail('当前会话的案件归属尚未就绪。');
  const {events} = await ctx.sessionQuery.readSurface(sessionId);
  const calls = new Map(), attachments = [], matches = [];
  for (const event of events) {
    const {message,turn} = event.data||{};
    if (event.type==='user/message'&&event.data.source?.kind==='user') {
      for (const b of event.data.content||[]) {
        const a = b.type==='file'&&attachmentReference(b.attachment);
        if (!a||!reviewed.test(a.name)) continue;
        const file = ctx.attachments.fileHostPath(a);
        if (file&&(binding.paths||[]).some(p=>relative(file,p)===''))
          attachments.push({path:file,name:a.name,sha256:a.attachmentId.slice(7)});
      }
    }
    if (event.type==='assistant/message') for (const block of message?.content||[]) {
      if (block.type!=='tool-call'||!(documents.has(block.name)||caseWriters.has(block.name))) continue;
      let args;
      try {args=JSON.parse(block.arguments);} catch {continue;}
      if (!args||Array.isArray(args)||typeof args!=='object') continue;
      calls.set(turn+':'+block.id,{name:block.name,args});
    }
    if (event.type!=='tool/result'||!message) continue;
    const call=calls.get(turn+':'+message.toolCallId), value=call&&unpackKnowledgeResult(message);
    if (!value||value.saved===false||value.recorded===false) continue;
    let files=[], notes=[], sources=[], caseId=null, legacy=null;
    if (documents.has(call.name)) files=[value.word||value];
    else if (call.name===legal+'generate_judge_dossier'&&value.status==='draft') {
      if (value.case_id&&(value.case_id!==binding.project||value.case_id!==call.args.spec?.case_id)) continue;
      caseId=value.case_id||null;
      sources=(value.source_ledger||[]).filter(row=>row.status==='material').map(({path,sha256})=>({path,sha256}));
      files=[value];
    }
    else if (call.args.case_id===binding.project) {
      caseId=binding.project;
      if (call.name===legal+'export_case'&&value.case_id===caseId&&Array.isArray(value.note_versions)) {
        files=[value]; notes=value.note_versions;
      } else if (value.delivery?.version===1&&value.delivery.case_id===caseId) {
        files=value.delivery.documents||[]; notes=value.delivery.notes||[]; sources=value.delivery.sources||[];
      }
    }
    if (call.name==='mcp__qx_materials__write_word_draft'&&!value.sha256&&value.status==='draft'&&
        typeof call.args.title==='string'&&typeof call.args.content==='string')
      legacy={title:call.args.title,content:call.args.content};
    for (const f of files) if (typeof f?.path==='string'&&relative(resolve(workspace,f.path),resolve(workspace,key))===''&&(sha.test(f.sha256)||legacy)) {
      if (!caseId) {
        const recorded=await ctx.serial('qx/privacy/generation-binding',{sessionId,path:f.path,sha256:f.sha256});
        const same=recorded ? recorded.stable&&recorded.project===binding.project&&recorded.revision===binding.revision :
          binding.revision===0&&binding.project==='task-'+hash(sessionId).slice(0,32);
        if (!same) fail('文稿生成时的案件归属无法与当前会话核对，请在当前案件重新生成。');
        if (isCaseId(binding.project)) caseId=binding.project;
      }
      matches.push({path:key,sha256:f.sha256||null,legacy,case_id:caseId,notes,sources,attachments:[...attachments]});
    }
  }
  if (matches.length!==1) fail('无法核对这份 Word 的生成记录、案件或原始版本。请在生成它的会话重新打开或生成文稿。');
  return {...matches[0],session:sessionId,project:binding.project,revision:binding.revision,filename:basename(key)};
}
