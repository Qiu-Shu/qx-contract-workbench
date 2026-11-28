import {realpath} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {comparisonError, confinedPath, contractMaterialPolicy, fileHash} from './contract-compare.mjs';
import {unpackKnowledgeResult} from './knowledge-memory.mjs';
import {eventText} from './knowledge-runtime.mjs';

const readers = new Set(['mcp__qx_materials__read_material', 'mcp__qx_legal__read_case_material']);

// The contract workflow writes one citation per list item: filename：quotation `locator`.
function namedCitation(line, location) {
  const text = line?.trim().replace(/^(?:>\s*)+/, '').replace(/^(?:[-+*]|\d+[.)])\s+/, '');
  const name = text?.match(/^(?:\*\*|`|《)?(.+?\.(?:docx|pdf))(?:\*\*|`|》)?\s*[:：]/iu);
  if (!name) return null;
  const excerpt = text.slice(name[0].length).split(location, 1)[0].trim().replace(/`$/, '').trim();
  const plain = excerpt.replace(/^\*\*(.+)\*\*$/, '$1').replace(/^“(.+)”$/, '$1');
  return {label:name[1].replaceAll('\\', '/'), excerpt, plain};
}

// A short excerpt may begin mid-sentence, but 40% is not an occurrence of a quoted rate in 140%.
function containsExcerpt(text, excerpt) {
  if (!excerpt) return false;
  for (let start = text.indexOf(excerpt); start >= 0; start = text.indexOf(excerpt, start + 1)) {
    const end = start + excerpt.length;
    const cutsStart = /^\p{Nd}/u.test(excerpt) && /(?:\p{Nd}[.,，．]?|[正负+＋−－-]\s*)$/u.test(text.slice(0, start));
    const cutsEnd = /\p{Nd}$/u.test(excerpt) && /^(?:[.,，．]?\p{Nd}|\s*[%％‰‱])/u.test(text.slice(end));
    if (!cutsStart && !cutsEnd) return true;
  }
  return false;
}

// A follow-up may refer to an earlier read. Reuse it only when the reply quotes the exact source beside its locator.
function readReceipt(events, messageSeq, location, citationContext) {
  const answer = events.find(event => event.seq === messageSeq && event.type === 'assistant/message');
  const lines = answer ? eventText(answer).split('\n').filter(line => line.includes(location)) : [];
  if (!lines.length) throw comparisonError('这处标注不属于当前回答。', 409);
  const cited = lines.map(line => line.replaceAll(location, ''));
  const calls = new Set(), sameTurn = new Map(), quoted = new Map();
  for (const event of events) {
    if (event.seq >= messageSeq) continue;
    const message = event.data.message;
    if (event.type === 'assistant/message') {
      for (const block of message?.content || []) {
        if (block.type === 'tool-call' && readers.has(block.name)) calls.add(event.data.turn + ':' + block.id);
      }
    } else if (event.type === 'tool/result' && calls.has(event.data.turn + ':' + message?.toolCallId)) {
      const receipt = unpackKnowledgeResult(message);
      if (!receipt || !Array.isArray(receipt.chunks) || typeof receipt.path !== 'string' ||
          !/^[a-f0-9]{64}$/.test(receipt.sha256)) continue;
      for (const chunk of receipt.chunks) {
        if (chunk.location !== location || typeof chunk.text !== 'string' || !Number.isSafeInteger(chunk.ordinal)) continue;
        const identity = JSON.stringify([receipt.path, receipt.sha256, receipt.case_id, receipt.material_version,
          wordView(receipt), chunk.ordinal, chunk.text]);
        const candidate = {receipt, chunk}, text = chunk.text.trim();
        if (event.data.turn === answer.data.turn) sameTurn.set(identity, candidate);
        if (text && cited.some(line => line.includes(text))) quoted.set(identity, candidate);
      }
    }
  }
  // Only narrow candidates already corroborated by both the saved answer and a tool receipt.
  let matches;
  const clicked = namedCitation(citationContext, location);
  if (clicked) {
    const namedLines = lines.flatMap(line => {
      const cells = line.split(/(?<!\\)\|/);
      return cells.flatMap((cell, index) => {
        if (!cell.includes(location)) return [];
        // In a locator-only table column the preceding cell holds the cited text.
        const bare = cell.trim().replace(/^`(.*)`$/, '$1');
        return [bare === location && index > 0 ? cells[index - 1] : cell];
      });
    }).map(line => namedCitation(line, location)).filter(citation => citation?.label === clicked.label);
    matches = [];
    for (const [identity, candidate] of new Map([...sameTurn, ...quoted])) {
      const {receipt, chunk} = candidate;
      const path = receipt.path.replaceAll('\\', '/');
      const expected = clicked.label.includes('/') ? path : path.split('/').pop();
      if (expected !== clicked.label) continue;
      const text = chunk.text.trim();
      const fullQuote = containsExcerpt(clicked.excerpt, text) && namedLines.some(line => containsExcerpt(line.excerpt, text));
      const shortQuote = sameTurn.has(identity) && containsExcerpt(text, clicked.plain)
        && namedLines.some(line => line.plain === clicked.plain);
      if (fullQuote || shortQuote) matches.push(candidate);
    }
  } else {
    matches = Array.from((quoted.size ? quoted : sameTurn).values());
    if (citationContext !== undefined && quoted.size) {
      matches = matches.filter(({chunk}) => citationContext.includes(chunk.text.trim()));
    }
  }
  if (!matches.length) throw comparisonError('这条回复没有与此标注相符的材料读取记录。请核对引文和原件。', 409);
  if (matches.length > 1) throw comparisonError('有多份材料或版本使用同一位置，无法确定这处引文的原件。', 409);
  return matches[0];
}

export async function locateMessageSource(ctx, scope, materialWorkspace, {messageSeq, location, citationContext}) {
  if (!Number.isSafeInteger(messageSeq) || messageSeq < 0 || typeof location !== 'string' ||
      !location || location.length > 6000 || (citationContext !== undefined &&
      (typeof citationContext !== 'string' || citationContext.length > 16000))) throw comparisonError('原文标注无效。');
  const {events} = await ctx.sessionQuery.readSurface(scope.sessionId);
  const {receipt, chunk} = readReceipt(events, messageSeq, location, citationContext);
  return openReadChunk(scope, materialWorkspace, receipt, chunk);
}

// Use the tool result from this session, independent of any surrounding assistant prose.
async function sourceToolResult(ctx, scope, {callId}, names) {
  if (typeof callId !== 'string' || !callId || callId.length > 256) {
    throw comparisonError('请选择一项材料依据。');
  }
  const {events} = await ctx.sessionQuery.readSurface(scope.sessionId);
  const calls = new Set(), results = [];
  for (const event of events) {
    const message = event.data?.message;
    if (event.type === 'assistant/message') {
      for (const block of message?.content || []) {
        if (block.type === 'tool-call' && block.id === callId && names.includes(block.name)) {
          calls.add(event.data.turn + ':' + callId);
        }
      }
    } else if (event.type === 'tool/result' && message) {
      if (message.toolCallId === callId && calls.has(event.data.turn + ':' + callId)) results.push(unpackKnowledgeResult(message));
    }
  }
  if (results.length !== 1 || !results[0]) throw comparisonError('未找到这项操作的材料回执。', 409);
  return results[0];
}

function wordView(receipt) {
  const mode=receipt.revision_mode ?? receipt.warnings?.find(w=>/^DOCX 修订视图：(original|accepted_view)$/.test(w))?.split('：')[1];
  return mode==='original'||mode==='accepted_view'?mode:null;
}

function excerpt(receipt, chunk, chunks, version, mode) {
  return {text:chunk.text,context:chunks.filter(row=>Math.abs(row.ordinal-chunk.ordinal)<=1)
    .map(row=>({text:row.text,paragraph:row.ordinal+1,selected:row.ordinal===chunk.ordinal})),
    reference:{path:receipt.path,sha256:receipt.sha256,paragraph:chunk.ordinal+1,location:chunk.location,
      page:chunk.page||null,...(version&&{version}),...(mode&&{revision_mode:mode})},warnings:receipt.warnings||[]};
}

export async function savedReviewFromSession(ctx, scope, args) {
  let note;
  if (args.noteId===undefined) {
    note=await sourceToolResult(ctx,scope,args,['mcp__qx_legal__record_case_note','mcp__qx_legal__read_case_note']);
  } else {
    if(typeof args.noteId!=='string'||!args.noteId||args.noteId.length>128)throw comparisonError('请选择案件中的一份意见。');
    const result=await sourceToolResult(ctx,scope,args,['mcp__qx_legal__get_case']);
    if(!result.case?.id||result.case.id!==scope.binding.project)throw comparisonError('请在该意见所属案件中核对原文。',403);
    const matches=Array.isArray(result.notes)?result.notes.filter(item=>item?.id===args.noteId):[];
    if(matches.length!==1)throw comparisonError('未在该次案件记录中找到这份意见。',409);
    [note]=matches;
  }
  if (!note.case_id || note.case_id!==scope.binding.project) throw comparisonError('请在该意见所属案件中核对原文。',403);
  if (!['contract_review','review'].includes(note.kind)||typeof note.id!=='string') throw comparisonError('未找到这份合同审查意见。',409);
  return note;
}

function readSourceTable(db) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE name='legal_read_sources' AND type='view'").get()?'legal_read_sources':
    '(SELECT r.link_id,r.read_id,c.ordinal,c.page,c.location,c.text,NULL AS revision_mode,NULL AS warnings FROM legal_read_receipts r JOIN legal_material_chunks c USING(link_id,ordinal))';
}

export async function locateNoteSource(ctx, scope, materialWorkspace, args) {
  if (!Number.isSafeInteger(args.row) || args.row < 0) throw comparisonError('请选择一项材料依据。');
  const note=await savedReviewFromSession(ctx,scope,args);
  const submitted=note.citations?.[args.row];
  let db;
  try {
    const root=await realpath(materialWorkspace||scope.root);
    const index=await confinedPath(root,'.qx-materials/index.sqlite',{internal:true});
    db=new DatabaseSync(index.path,{readOnly:true});
    const record=db.prepare('SELECT citations FROM legal_notes WHERE id=? AND case_id=? AND kind=?').get(note.id,note.case_id,note.kind);
    const saved=record&&JSON.parse(record.citations)[args.row];
    if(!saved||saved.status!=='matched'||!submitted||
      ['status','case_id','path','sha256','link_id','version','revision_mode','read_id','chunk','page','location','quote','exact_quote','start','end']
        .some(key=>submitted[key]!==saved[key])) throw comparisonError('历史意见的引文与保存记录不符，请重新读取意见。',409);
    const mode=saved.revision_mode, quote=saved.quote??saved.exact_quote;
    if(typeof saved.path!=='string'||!saved.path.trim()||typeof saved.link_id!=='string'||!saved.link_id.trim()||
      !Number.isSafeInteger(saved.version)||saved.version<1||!/^[a-f0-9]{64}$/.test(saved.sha256)||
      !Number.isSafeInteger(saved.chunk)||saved.chunk<0||typeof quote!=='string'||!quote.trim()||
      (saved.case_id!==undefined&&saved.case_id!==note.case_id))
      throw comparisonError('该项缺少可核对的归档材料位置。',409);
    if(mode!=null && (!/\.docx$/i.test(saved.path) || (mode!=='original' && mode!=='accepted_view')))
      throw comparisonError('记录的修订视图与材料类型不符。',409);
    const table=mode?'legal_word_revision_chunks':'legal_material_chunks';
    const chunks=db.prepare(`SELECT c.ordinal,c.location,c.text,c.page FROM ${table} c
      JOIN legal_material_links l USING(link_id) WHERE l.link_id=? AND l.case_id=? AND l.path=? AND l.version=? AND l.sha256=?
      ${mode?'AND c.revision_mode=?':''} AND c.ordinal BETWEEN ? AND ? ORDER BY c.ordinal`)
      .all(saved.link_id,note.case_id,saved.path,saved.version,saved.sha256,...(mode?[mode]:[]),saved.chunk-1,saved.chunk+1);
    const chunk=chunks.find(c=>c.ordinal===saved.chunk && (saved.location===undefined||c.location===saved.location) &&
      (saved.page===undefined||c.page===saved.page));
    if(chunk && saved.read_id!==undefined && (typeof saved.read_id!=='string'||
        !db.prepare(`SELECT 1 FROM ${readSourceTable(db)} WHERE read_id=? AND link_id=? AND ordinal=?
          AND revision_mode IS ? AND page IS ? AND location=? AND text=?`)
          .get(saved.read_id,saved.link_id,chunk.ordinal,mode??null,chunk.page,chunk.location,chunk.text)))
      throw comparisonError('该读取回执与保存的材料片段不符。',409);
    // Older notes pinned just the ordinal. Any supplied character offsets use Python's Unicode code points.
    const codePoints=chunk && (saved.start!==undefined||saved.end!==undefined)?Array.from(chunk.text):null;
    if (!chunk || !chunk.text.includes(quote) || (codePoints &&
        (!Number.isSafeInteger(saved.start)||!Number.isSafeInteger(saved.end)||saved.start<0||saved.end<=saved.start||
          saved.end>codePoints.length||codePoints.slice(saved.start,saved.end).join('')!==quote))) {
      throw comparisonError('该意见对应的修订视图或原文片段无法核对。',409);
    }
    // Printed-page citations must not show the previous page as part of the selected source.
    const context=chunk.page==null?chunks:chunks.filter(row=>row.page===chunk.page);
    const value=excerpt(saved,chunk,context,saved.version,mode);
    return {...value,reference:{...value.reference,link_id:saved.link_id,chunk:chunk.ordinal},archived:true,quote};
  } catch(error) {
    if (error.status) throw error;
    throw comparisonError('无法读取该意见保存时的原文片段。',409);
  } finally {db?.close();}
}

export async function locateDossierSource(ctx, scope, materialWorkspace, args) {
  if (!Number.isSafeInteger(args.row) || args.row < 0) throw comparisonError('请选择一项材料依据。');
  const dossier=await sourceToolResult(ctx,scope,args,['mcp__qx_legal__generate_judge_dossier']);
  if (dossier.status!=='draft') throw comparisonError('未找到这份提纲的生成记录。',409);
  if (!dossier.case_id || dossier.case_id !== scope.binding.project) throw comparisonError('请在该提纲所属案件中核对原文。', 403);
  const item = dossier.source_ledger?.[args.row];
  if (item?.status !== 'material' || !item.read_id || !item.quote?.trim() || !Number.isSafeInteger(item.version) ||
      !Number.isSafeInteger(item.chunk) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw comparisonError('该项尚无已读取的材料原文。', 409);
  // The material may have been read in another conversation for this case. Use the
  // same durable receipt as the Word generator; an assistant's claim cannot create one.
  const root = await realpath(materialWorkspace || scope.root);
  let db, chunk;
  try {
    const index = await confinedPath(root, '.qx-materials/index.sqlite', {internal:true});
    db = new DatabaseSync(index.path, {readOnly:true});
    const sources=readSourceTable(db);
    chunk = db.prepare(`SELECT r.ordinal,r.page,r.location,r.text,r.revision_mode,r.warnings FROM ${sources} r JOIN legal_material_links l USING(link_id)
      WHERE r.read_id=? AND l.case_id=? AND l.path=? AND l.sha256=? AND l.version=? AND r.ordinal=? AND r.location=?`)
      .get(item.read_id, dossier.case_id, item.path, item.sha256, item.version, item.chunk, item.location);
    if (chunk && !chunk.warnings && /\.docx$/i.test(item.path) &&
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='legal_material_snapshots'").get()){
      chunk.warnings=db.prepare(`SELECT s.warnings FROM legal_material_snapshots s JOIN legal_material_links l USING(link_id)
        WHERE l.case_id=? AND l.path=? AND l.version=? AND l.sha256=?`).get(dossier.case_id,item.path,item.version,item.sha256)?.warnings;
    }
  } catch (error) {
    if (error.status) throw error;
    throw comparisonError('无法读取该案的材料回执，请重新读取原件后核对。', 409);
  } finally { db?.close(); }
  if (!chunk || !chunk.text.includes(item.quote) || (item.page ?? null) !== chunk.page ||
      (item.revision_mode!=null && item.revision_mode!==chunk.revision_mode)) {
    throw comparisonError('台账与本案材料的读取记录不符，请重新核对原件。', 409);
  }
  const source = await openReadChunk(scope, root, {case_id:dossier.case_id,path:item.path,sha256:item.sha256,
    revision_mode:chunk.revision_mode,warnings:JSON.parse(chunk.warnings||'[]'),chunks:[chunk]}, chunk, item.version);
  return {...source, quote:item.quote};
}

async function openReadChunk(scope, materialWorkspace, receipt, chunk, version) {
  if (receipt.case_id && receipt.case_id !== scope.binding.project) throw comparisonError('该引文属于其他案件。', 403);
  const root = await realpath(materialWorkspace || scope.root);
  let file;
  try { file = await confinedPath(root, receipt.path); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw comparisonError('原件已移动或删除，无法核对这处引文。', 404);
    throw error;
  }
  const rel = relative(scope.root, file.path);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    // Uploaded files can live in the app's material store outside the native chat cwd.
    const attached = scope.binding.paths.some(path => relative(resolve(path), file.path) === '');
    if (!attached && !receipt.case_id) throw comparisonError('该原件不在当前对话的工作区或附件中。', 403);
  } else {
    await scope.authorize(file.path);
  }
  const hash = await fileHash(file.path);
  const policy = await contractMaterialPolicy(root, scope.binding);
  if (!policy.allows(file.path, hash, version)) throw comparisonError('当前案件无法访问这个材料版本。', 403);
  if (hash !== receipt.sha256) throw comparisonError('原件已变化，旧引文无法定位到当前版本。', 409);
  const mode=wordView(receipt), warnings=receipt.warnings||[];
  // Older parsers collapsed the tracked-revision marker into the generic unsupported-parts warning.
  const tracked=warnings.includes('DOCX 包含修订记录') ||
    (!warnings.includes('DOCX 无修订记录') && warnings.includes('部分嵌入对象或版式未提取；必要时对照原件。'));
  const viewOnly=mode && (tracked || mode==='accepted_view' || receipt.historical_snapshot);
  const source=excerpt({...receipt,path:file.key},chunk,receipt.chunks,version||receipt.material_version,viewOnly?mode:null);
  return viewOnly?source:{...source,absolutePath:file.path};
}
