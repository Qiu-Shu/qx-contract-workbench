import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {citedAmendments,restoredLawLines} from './law-print-layout.mjs';

test('a joined print quotation can supply original paragraphs only for the registered, re-read span',()=>{
  const registry=JSON.parse(readFileSync(new URL('../../bridge/law_verified_sources.json',import.meta.url)));
  const rule=registry.relations.find(row=>row.target==='中华人民共和国刑法第一百六十五条');
  const span=rule.local_source.ranges.find(row=>row.position==='第一项');
  const lines=['一、在刑法第一百六十五条中增加一款作为第二款，将该条修改为："国有公司、企业的董事、监事、高级管理人员，利用职务便利，自己经营或者为他人经营与其所任职公司、企业同类的营业，获取非法利益，数额巨大的，处三年以下有期徒刑或者拘役，并处或者单处罚金；数额特别巨大的，处三年以上七年以下有期徒刑，并处罚金。',
    '"其他公司、企业的董事、监事、高级管理人员违反法律、行政法规规定，实施前款行为，致使公司、企业利益遭受重大损失的，依照前款的规定处罚。"'];
  const source={kind:'law',text:lines.join('\r\n\r\n'),provenance:{file_sha256:rule.local_source.file_sha256},
    native_ref:{start:span.start,end:span.end,quote_sha256:span.text_sha256},
    quality:{official_comparison:{comparison:span.comparison,official_snapshot_sha256:rule.official_snapshot_sha256}}};
  const joined=lines[0].replace('"','“')+lines[1].slice(1,-1)+'”';
  assert.deepEqual(restoredLawLines(source,joined),lines);
  for(const edited of [joined.replace('重大损失','损失'),joined.replace('或者','以及'),joined.replace('三年','七年'),
    joined.replace('公司、企业','公司企业'),joined.replace('职务便利','“职务便利”'),lines[1],joined+'。']){
    assert.deepEqual(restoredLawLines(source,edited),[]);
  }
  for(const changed of [{kind:'kb'},{native_ref:{...source.native_ref,start:span.start+1}},{text:lines.join('\n')},
    {provenance:{}},{quality:{official_comparison:{...source.quality.official_comparison,comparison:'exact'}}}]){
    assert.deepEqual(restoredLawLines({...source,...changed},joined),[]);
  }

  const scope={project:'case-a',revision:3};
  const first={...source,reference:'LAW:'+'a'.repeat(64),scope},effective=rule.local_source.ranges.find(row=>row.position==='第八项');
  const last={...first,text:'八、本修正案自2024年3月1日起施行。',reference:'LAW:'+'b'.repeat(64),
    quality:{official_comparison:{...source.quality.official_comparison,comparison:effective.comparison}},
    native_ref:{start:effective.start,end:effective.end,quote_sha256:effective.text_sha256}};
  const sources=new Map([first,last].map(s=>[s.reference,s]));
  const item=(s,quote)=>({reference:s.reference,quote,range:{start:s.text.indexOf(quote),end:s.text.indexOf(quote)+quote.length}});
  const cited={matched:[item(last,last.text)],restored:lines.map(line=>item(first,line))};
  const results=(citations,checked=sources)=>citedAmendments([...citations.matched,...citations.restored],checked);
  const [group]=results(cited);
  assert.equal(group.description,rule.verified_scope);
  assert.deepEqual(group.provisions.map(p=>[p.position,p.quotes.map(q=>q.quote)]),[['第一项',lines],['第八项',[last.text]]]);
  assert.deepEqual(results({...cited,restored:cited.restored.slice(1)}),[]);
  assert.deepEqual(results({...cited,matched:[item(last,'2024年3月1日')]}),[]);
  assert.deepEqual(results(cited,new Map([[first.reference,first]])),[]);

  // The host already excluded a separate ellipsis and an ID without a quotation.
  // The response also quoted both operative paragraphs, each at its exact position.
  const clauses=[lines[0].slice(lines[0].indexOf('"')+1),lines[1].slice(1,-1)];
  const valid={matched:[...clauses.map(q=>item(first,q)),item(last,last.text)],restored:[]};
  const provisions=results(valid);
  assert.deepEqual(provisions.map(g=>g.provisions.map(p=>p.quotes.map(q=>q.quote))),[[clauses,[last.text]]]);
  for(const edited of [[clauses[0].slice(1),clauses[1]],[clauses[0],clauses[1].slice(0,-1)],
    [clauses[0],clauses[1].replace('重大损失','损失')],[clauses[0].slice(0,14),clauses[1].slice(0,12)],
    [clauses[0].slice(0,8),clauses[0].slice(8),clauses[1]],[clauses[1]]]){
    assert.deepEqual(results({matched:[...edited.map(q=>item(first,q)),item(last,last.text)],restored:[]}),[]);
  }
  assert.deepEqual(results({...valid,matched:valid.matched.slice(0,-1)}),[]);
  assert.deepEqual(results(valid,new Map([[first.reference,{...first,text:first.text.replace('重大损失','极大损失')}],[last.reference,last]])),[]);
  const different={...first,reference:'LAW:'+'c'.repeat(64)};
  assert.deepEqual(results({matched:[item(first,clauses[0]),item(different,clauses[1]),item(last,last.text)],restored:[]},
    new Map([...sources,[different.reference,different]])),[]);

});
