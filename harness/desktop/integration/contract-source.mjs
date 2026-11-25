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
        const identity = JSON.stringify([receipt.path, receipt.sha256, receipt.case_id, chunk.ordinal, chunk.text]);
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

// A case ledger is a tool result, independent of the surrounding assistant prose.
export async function locateDossierSource(ctx, scope, materialWorkspace, {callId, row}) {
  if (typeof callId !== 'string' || !callId || callId.length > 256 || !Number.isSafeInteger(row) || row < 0) {
    throw comparisonError('请选择提纲中的一项材料依据。');
  }
  const {events} = await ctx.sessionQuery.readSurface(scope.sessionId);
  const calls = new Set(), dossiers = [];
  for (const event of events) {
    const message = event.data?.message;
    if (event.type === 'assistant/message') {
      for (const block of message?.content || []) {
        if (block.type === 'tool-call' && block.id === callId && block.name === 'mcp__qx_legal__generate_judge_dossier') {
          calls.add(event.data.turn + ':' + callId);
        }
      }
    } else if (event.type === 'tool/result' && message) {
      if (message.toolCallId === callId && calls.has(event.data.turn + ':' + callId)) dossiers.push(unpackKnowledgeResult(message));
    }
  }
  if (dossiers.length !== 1 || dossiers[0]?.status !== 'draft') throw comparisonError('未找到这份提纲的生成记录。', 409);
  const [dossier] = dossiers;
  if (!dossier.case_id || dossier.case_id !== scope.binding.project) throw comparisonError('请在该提纲所属案件中核对原文。', 403);
  const item = dossier.source_ledger?.[row];
  if (item?.status !== 'material' || !item.read_id || !item.quote?.trim() || !Number.isSafeInteger(item.version) ||
      !Number.isSafeInteger(item.chunk) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw comparisonError('该项尚无已读取的材料原文。', 409);
  // The material may have been read in another conversation for this case. Use the
  // same durable receipt as the Word generator; an assistant's claim cannot create one.
  const root = await realpath(materialWorkspace || scope.root);
  let db, chunk;
  try {
    const index = await confinedPath(root, '.qx-materials/index.sqlite', {internal:true});
    db = new DatabaseSync(index.path, {readOnly:true});
    chunk = db.prepare(`SELECT c.ordinal, c.page, c.location, c.text FROM legal_read_receipts r
      JOIN legal_material_links l USING(link_id) JOIN legal_material_chunks c USING(link_id,ordinal)
      WHERE r.read_id=? AND l.case_id=? AND l.path=? AND l.sha256=? AND l.version=? AND c.ordinal=? AND c.location=?`)
      .get(item.read_id, dossier.case_id, item.path, item.sha256, item.version, item.chunk, item.location);
  } catch (error) {
    if (error.status) throw error;
    throw comparisonError('无法读取该案的材料回执，请重新读取原件后核对。', 409);
  } finally { db?.close(); }
  if (!chunk || !chunk.text.includes(item.quote) || (item.page ?? null) !== chunk.page) {
    throw comparisonError('台账与本案材料的读取记录不符，请重新核对原件。', 409);
  }
  const source = await openReadChunk(scope, root, {case_id:dossier.case_id,path:item.path,sha256:item.sha256,chunks:[chunk]}, chunk, item.version);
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
  const context = receipt.chunks.filter(row => Math.abs(row.ordinal - chunk.ordinal) <= 1)
    .map(row => ({text:row.text, paragraph:row.ordinal + 1, selected:row.ordinal === chunk.ordinal}));
  return {
    absolutePath:file.path, text:chunk.text, context,
    reference:{path:file.key, sha256:hash, paragraph:chunk.ordinal + 1, location:chunk.location, page:chunk.page || null},
    warnings:receipt.warnings || []
  };
}
