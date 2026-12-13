import {basename, resolve, relative} from 'node:path';
import {createHash} from 'node:crypto';
import {isCaseId,unpackKnowledgeResult} from './knowledge-memory.mjs';
import {attachmentReference} from './knowledge-materials.mjs';
import {draftLocation} from '../../plugins/present/paths.mjs';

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
        for (const file of [value?.word||value,value?.html]) if (typeof file?.path==='string'&&sha.test(file.sha256))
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
  const location=draftLocation(workspace,path);
  if (!location||!/\.docx$/i.test(location.key)) fail('仅支持工作台生成的 Word 成果。');
  const binding = await ctx.serial('qx/knowledge/compare-scope',sessionId);
  return draftReceipt(ctx,workspace,sessionId,location,binding,true);
}

export async function flatDraftReceipt(ctx,workspace,{sessionId,path,binding}) {
  const location=draftLocation(workspace,path);
  if (!location||location.caseId||!sessionId) fail('请回到原会话核对这份文稿。');
  return draftReceipt(ctx,workspace,sessionId,location,binding,false);
}

async function draftReceipt(ctx,workspace,sessionId,{key,caseId:folder},binding,includeReview) {
  if (!binding||typeof binding.project!=='string'||!Number.isInteger(binding.revision))
    fail('当前会话的案件归属尚未就绪。');
  if (folder&&folder!==binding.project) fail('当前会话与文稿所属案件不符，请回到原案件核对。');
  const {events} = await ctx.sessionQuery.readSurface(sessionId);
  const calls = new Map(), attachments = [], matches = [];
  for (const event of events) {
    const {message,turn} = event.data||{};
    if (includeReview&&event.type==='user/message'&&event.data.source?.kind==='user') {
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
    if (documents.has(call.name)) {
      if (value.delivery) {
        if (value.delivery.version!==1||value.delivery.case_id!==value.case_id) continue;
        files=value.delivery.documents||[];
        notes=value.delivery.notes||[]; sources=value.delivery.sources||[];
      } else {
        files=[value.word||value,value.html];
        notes=value.note_versions||[];
      }
      caseId=value.case_id||null;
    }
    else if (call.name===legal+'generate_judge_dossier'&&value.status==='draft') {
      // The host supplies a missing case in the executed spec. Session history keeps the original arguments.
      const spec=call.args.spec;
      if (!spec||typeof spec!=='object'||Array.isArray(spec)||
          (call.args.case_id!=null&&call.args.case_id!==value.case_id)||
          (spec.case_id&&spec.case_id!==value.case_id)||
          (value.case_id&&!spec.case_id&&folder!==value.case_id)) continue;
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
    if (value.status==='saved_review')
      sources=value.citations.filter(row=>row.status==='matched')
        .map(({path,sha256,link_id,version})=>({path,sha256,link_id,version}));
    if (includeReview&&call.name==='mcp__qx_materials__write_word_draft'&&!value.sha256&&value.status==='draft'&&
        typeof call.args.title==='string'&&typeof call.args.content==='string')
      legacy={title:call.args.title,content:call.args.content};
    if ((folder&&folder!==caseId)||(caseId&&caseId!==binding.project)) continue;
    for (const f of files) if (typeof f?.path==='string'&&relative(resolve(workspace,f.path),resolve(workspace,key))===''&&(sha.test(f.sha256)||legacy)) {
      const receipt=file=>ctx.serial('qx/privacy/generation-binding',{sessionId,path:file.path,sha256:file.sha256});
      // Old opinion tools stamped the Word part of the paired HTML + Word result only.
      const recorded=await receipt(f) || (f===value.html&&value.word&&await receipt(value.word));
      const same=recorded ? recorded.stable&&recorded.project===binding.project&&
        (recorded.revision===binding.revision||isCaseId(binding.project)) :
        caseId || (binding.revision===0&&binding.project==='task-'+hash(sessionId).slice(0,32));
      if (!same) fail('文稿生成时的案件归属无法与当前会话核对，请回到原案件核对。');
      if (!caseId&&isCaseId(binding.project)) caseId=binding.project;
      matches.push({path:key,sha256:f.sha256||null,legacy,case_id:caseId,notes,sources,attachments:[...attachments]});
    }
  }
  if (matches.length!==1) fail('无法核对文稿的生成记录、案件或原始版本。请回到生成文稿的会话核对。');
  return {...matches[0],session:sessionId,project:binding.project,revision:binding.revision,filename:basename(key)};
}
