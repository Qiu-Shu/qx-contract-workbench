// Deterministic transport/artifact checks only. Legal quality requires separate review.
function assessPayment({scenario, response, succeeded, actual, savedIds}) {
 const {relationship, rate, clauses} = scenario.payment_expectation;
 let fence = '';
 const listMarker = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/;
 const lines = (response || '').split(/\r?\n/).filter(line => {
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(fence ? line : line.replace(listMarker, ''));
  if (!fence && marker) { fence = marker[1]; return false; }
  if (fence) {
   if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
   return false;
  }
  return !/^(?: {4}|\t)/.test(line);
 }).map(line => line.replace(listMarker, '').trim());
 const oneField = (label, expected) => {
  const values = lines.filter(line => line.startsWith(label));
  return values.length === 1 && values[0].slice(label.length).trim() === expected;
 };
 const reads = succeeded.filter(call => call.name === 'read_case_material').map(call => call.result.result)
  .filter(read => actual?.case?.case?.id === read.case_id && actual?.source_hashes?.[read.path] === read.sha256
   && actual?.case?.materials?.some(material => material.path === read.path && material.sha256 === read.sha256
    && material.version === read.material_version));
 // These synthetic DOCX files generate one chunk per nonempty paragraph.
 const evidence = clauses.map(([path, index]) => ({path, index, quote: scenario.materials[path][index]}));
 const covers = (path, ordinal, text) => reads.some(read =>
  read.path === path && read.chunks?.some(chunk => chunk.ordinal === ordinal && chunk.text === text));
 function matchesSource(note, {path, index, quote}, checkReply) {
  return note.citations?.some(citation => citation.status === 'matched' && citation.path === path
   && citation.chunk === index && citation.quote === quote && reads.some(read => read.path === path && read.sha256 === citation.sha256
    && read.material_version === citation.version && read.chunks.some(chunk =>
     Number.isSafeInteger(chunk.ordinal) && chunk.ordinal === citation.chunk && chunk.text === quote
     && (!checkReply || (/^word\/document\.xml:.+:chars:\d+-\d+$/.test(chunk.location) &&
      lines.includes(path + '：' + quote + ' `' + chunk.location + '`'))))));
 }
 const reviews = (actual?.case?.notes || []).filter(note => note.kind === 'contract_review' && savedIds.has(note.id));
 return {
  relationshipMatches: oneField('条款关系：', relationship),
  applicableRateMatches: oneField('适用比例：', rate),
  allSourceParagraphsRead: Object.entries(scenario.materials).every(([path, paragraphs]) =>
   paragraphs.every((paragraph, index) => covers(path, index, paragraph))),
  bothSourcesInReply: reviews.some(note => evidence.every(ref => matchesSource(note, ref, true))),
  matchedCitationsSaved: reviews.some(note => note.verification === 'matched' && evidence.every(ref => matchesSource(note, ref, false)))
 };
}

function assessFunctional({scenario,completed,actual,rounds,response}){
 const succeeded=rounds.flatMap(r=>r.toolResults||[]).filter(t=>t.result?.executed===true&&t.result.is_error===false&&t.result.result?.saved!==false&&t.result.result?.recorded!==false&&t.result.result?.error===undefined);
 const names=succeeded.map(t=>t.name),drafts=actual?.drafts||[];
 const genericSavedIds=new Set(succeeded.filter(t=>t.name==='record_case_note').map(t=>t.result.result?.id).filter(Boolean));
 const outputs=succeeded.flatMap(t=>{const r=t.result.result||{};return [['path','sha256'],['word_path','word_sha256'],['internal_path','internal_sha256']].filter(([key])=>typeof r[key]==='string'&&/\.docx$/i.test(r[key])).map(([key,digest])=>({path:r[key],sha256:r[digest]}));});
 const readable=output=>drafts.some(d=>d.path===output.path&&typeof d.text==='string'&&d.text.trim()&&typeof d.sha256==='string'&&(!output.sha256||output.sha256===d.sha256));
 const functionalChecks={modelFinished:completed===true,finalized:actual?.finalized===true,
  sourceUnchanged:actual?.source_unchanged===true,completeNoteReadback:actual?.notes_complete===true,
  requiredToolsUsed:scenario.required_tools.every(name=>names.includes(name)),
  ...(scenario.payment_expectation
   ? assessPayment({scenario,response,succeeded,actual,savedIds:genericSavedIds})
   : {wordProduced:outputs.length>0&&outputs.every(readable)}),
  noteSaved:!scenario.expected_kind||(actual?.case?.notes||[]).some(n=>(n.kind===scenario.expected_kind||genericSavedIds.has(n.id))&&typeof n.content==='string'&&n.content.trim())};
 return {functionalChecks,functionalPassed:Object.values(functionalChecks).every(Boolean),qualityStatus:'not_reviewed',qualityPassed:null,
  observedNoteKinds:[...new Set((actual?.case?.notes||[]).map(n=>n.kind))],
  qualityNotice:'Transport completion and file persistence are not semantic/legal quality approval. Review actual note and Word text against the scenario.'};
}
module.exports={assessFunctional};
