import assert from 'node:assert/strict';
import {test} from 'node:test';
import {correctPdfSelectionRows} from './contract-pdf-selection.mjs';

const fields={quote:'quote',claim:'value',location:'location'};
const lines=['(a) * 不適用／使用者有權退回設備 —','應提前十五日書面告知。'];
const text=lines.join('\r\n'), path='设备协议.pdf';
const spans=[{start:0,end:[...lines[0]].length,quote:lines[0]},
 {start:[...lines[0]].length+2,end:[...text].length,quote:lines[1]}];
const mark={kind:'struck_alternative',chunk:4,page:3,read_id:'r',lines:spans,anchor:0,dropped:'不適用',search_text:'不适用',retained:'使用者有權退回設備 —',retained_continuation:lines[1]};
const read={path,sha256:'1'.repeat(64),case_id:'case',material_version:2,readArgs:{contract_review:true},chunks:[
 {ordinal:4,page:3,read_id:'r',text,location:'page:3:native:chars:0-'+[...text].length}],pdf_selection_review:{marks:[mark]}};
function fix(value,reads=[read],location='P003-L001'){
 const rows=[{location,value,quote:lines[0]}];
 return correctPdfSelectionRows({rows,render:()=>rows[0].value},fields,reads);
}
test('native exclusive alternative corrects a positive choice of the crossed branch or explicit bare denial',()=>{
 for(const value of ['原文未显示已删除“不适用”。','本项未勾选。','此条款不适用。','合同选择了“不适用”。']){
  const result=fix(value);
  assert.match(result.draft,/使用者有權退回設備.*十五日書面告知/u);
  assert.deepEqual(result.citations.map(c=>c.quote),lines);
  assert.equal(fix(result.draft),null);
 }
 assert.equal(fix('原件已划去「不適用」，使用者有權退回設備。'),null);
 assert.equal(fix('未选“不适用”。'),null);
 assert.equal(fix('独立附约未选，另一条款不适用。'),null);
});
test('requires a single current material, issued native chunk and matching raw span',()=>{
 const claim='本项未勾选。';
 for(const bad of [{...read,historical_snapshot:true},{...read,path:'paper.txt'},{...read,readArgs:{}},
  {...read,pdf_selection_review:{marks:[{...mark,read_id:'other'}]}},
  {...read,pdf_selection_review:{marks:[{...mark,lines:[{...spans[0],start:1}]}]}}]){
  assert.equal(fix(claim,[bad]),null);
 }
 assert.equal(fix(claim,[read,{...read,material_version:1}]),null);
 assert.equal(fix(claim,[read],'P003-L002'),null);
 const repeated={...read,chunks:[{...read.chunks[0],text:text+'\r\n'+lines[0]}]};
 assert.equal(fix(claim,[repeated]),null);
});

function markedForm(texts, selection, value, quote, location='P003-L001') {
 const raw=texts.join('\r\n');
 let offset=0;
 const lines=texts.map(quote=>{
  const start=offset, end=start+[...quote].length;
  offset=end+2;
  return {start,end,quote};
 });
 const source={...read,chunks:[{...read.chunks[0],text:raw,location:'page:3:native:chars:0-'+[...raw].length}],
  pdf_selection_review:{marks:[{...mark,...selection,lines}]}};
 const rows=[{location,value,quote}];
 return correctPdfSelectionRows({rows,render:()=>rows[0].value},fields,[source]);
}

test('resolves the quoted choice and its own uncertainty only for verified adjacent physical lines',()=>{
 const quote=lines[0]+'\n[P003-L002] '+lines[1];
 const value='另一项权利按附约办理；原文为“* 不适用／使用者有权退回设备 — 应提前十五日书面告知”，删除标记未处理，是否适用待核；运费是否适用待核。';
 const selection={retained_search:'使用者有权退回设备 —'};
 const result=markedForm(lines,selection,value,quote);
 assert.match(result?.draft??'',/^另一项权利按附约办理；原件划去「不適用」，保留「使用者有權退回設備 — 應提前十五日書面告知」；运费是否适用待核。$/u);
 assert.deepEqual(result.citations.map(c=>c.quote),lines);
 assert.equal(markedForm(lines,selection,result.draft,quote),null);
 const uncertain='原文未见删除“不适用”的标记，故该项权利是否已选定待核。';
 assert.doesNotMatch(markedForm(lines,selection,uncertain,quote)?.draft??uncertain,/待核|未见/u);
 for(const other of [quote.replace('L002','L003'),quote.replace('P003-L002','P001-L002'),
  quote.replace('十五','十六'),quote.replace('應提前','後續條款：應提前')]){
  assert.equal(markedForm(lines,selection,value,other),null);
 }
 assert.equal(markedForm(lines,selection,'设备可以退回。另一份附约是否适用待核。',quote),null);
 assert.equal(markedForm(lines,{...selection,retained_continuation:undefined},value,quote),null);
 const reverse=['(a) * 使用者有權退回設備／不適用'];
 const reversed=markedForm(reverse,{dropped:'使用者有權退回設備',search_text:'使用者有权退回设备',retained:'不適用',
  retained_search:'不适用'},'原文为“* 使用者有权退回设备／不适用”，删除标记未处理，是否适用待核。',reverse[0]);
 assert.match(reversed?.draft??'',/划去「使用者有權退回設備」，保留「不適用」/u);
});

test('native deletion overrides a denial about the quoted pair without changing other fields',()=>{
 const scope={retained_search:'使用者有权退回设备 —'};
 const phrase='第七条原文以「*」标示「不适用／使用者有权退回设备 — 应提前十五日书面告知」';
 for(const denial of ['未删除任一选项','两项均未划去']){
  const result=markedForm(lines,scope,'另一条款保留；'+phrase+'，'+denial+'，是否适用待核；运费仍待核。',lines[0]);
  assert.match(result?.draft??'',/另一条款保留；第七条原件划去「不適用」，保留「使用者有權退回設備 — 應提前十五日書面告知」；运费仍待核。/u);
  assert.deepEqual(result.citations.map(c=>c.quote),lines);
  assert.equal(markedForm(lines,scope,result.draft,lines[0]),null);
 }
 for(const text of [phrase.replace('使用者有权退回设备','押金应当退还')+'，未删除任一选项，是否适用待核。',
  phrase+'，另一条款未删除任一选项，是否适用待核。']){
  assert.equal(markedForm(lines,scope,text,lines[0]),null);
 }
 assert.equal(fix(phrase+'，未删除任一选项，是否适用待核。',[{...read,pdf_selection_review:{marks:[]}}]),null);
 for(const claim of ['两项都没划掉，暂无法确定。',phrase+'，两项都没划掉，暂无法确定；另一附约尚待确认。']){
  const result=markedForm(lines,scope,claim,lines[0]);
  assert.match(result?.draft??'',/原件划去「不適用」，保留「使用者有權退回設備 — 應提前十五日書面告知」/u);
  assert.doesNotMatch(result.draft,/没划掉|暂无法确定/u);
  if(claim.includes('另一附约'))assert.match(result.draft,/另一附约尚待确认/u);
 }
});

test('a confirmed intact field and cancelled following list have independent scopes',()=>{
 const text=['保修期：由2025年8月1日開始至2025年8月14日屆滿，*','使用者須於保修期內支付以下項目 —','[ ] # 運費','[ ] # 材料費'];
 const selection={kind:'struck_unchecked_list',anchor:1,dropped:text[1],search_text:'使用者须于保修期内支付以下项目 —',
  retained_lead:text[0],lead_search:'保修期：由2025年8月1日开始至2025年8月14日届满，*'};
 const value='保修期由2025年8月1日开始，2025年8月14日届满；保修期内支付的项目清单全部未勾选，且原文有“*”删除标记，保修期是否适用待核；另一个费用安排待签。';
 const result=markedForm(text,selection,value,text[0]);
 assert.ok(result);
 assert.doesNotMatch(result.draft,/适用待核|删除标记/u);
 assert.match(result.draft,/2025年8月1日.*2025年8月14日/u);
 assert.match(result.draft,/划去.*未勾选/u);
 assert.match(result.draft,/另一个费用安排待签/u);
 assert.deepEqual(result.citations.map(c=>c.quote),[text[0],text[1],text.slice(2).join('\r\n')]);
 assert.equal(markedForm(text,selection,result.draft,text[0]),null);
 assert.equal(markedForm(text,{...selection,retained_lead:undefined},value,text[0]),null);
 assert.equal(markedForm(text,selection,'其他制式附约是否适用待核。',text[0]),null);
 const wrong='保修期由2025年8月1日开始，2025年9月10日届满，逾期运输另收运费；另有保管责任，保修期是否适用 待核。';
 const corrected=markedForm(text,selection,wrong,text[0])?.draft??wrong;
 assert.doesNotMatch(corrected,/9月10日|待核/u);
 assert.equal(corrected.split('8月1日').length,2);
 assert.match(corrected,/8月14日/u);
 assert.match(corrected,/逾期运输另收运费/u);
 assert.match(corrected,/另有保管责任/u);
 const unchecked='保修期由2025年8月1日开始及在2025年8月14日届满；保修期内使用者须支付的项目（运费、材料费）均未勾选；运输附加费由委托方承担。';
 const resolved=markedForm(text,selection,unchecked,text[0]);
 assert.match(resolved?.draft??'',/原件填写.*划去.*未约定支付这些费用.*运输附加费由委托方承担/u);
 assert.deepEqual(resolved.citations.map(c=>c.quote),[text[0],text[1],text.slice(2).join('\r\n')]);
 assert.equal(markedForm(text,selection,resolved.draft,text[0]),null);
 assert.equal(markedForm(text,selection,'保修期内另行约定的项目均未勾选。',text[0]),null);
 const sameSentence=wrong.replace('；另有保管责任，','，');
 const fixedSentence=markedForm(text,selection,sameSentence,text[0])?.draft??sameSentence;
 assert.doesNotMatch(fixedSentence,/9月10日|待核/u);
 assert.equal(fixedSentence.split('8月1日').length,2);
 assert.match(fixedSentence,/逾期运输另收运费/u);
 const blank=text.map((line,i)=>i===0?line.replace('8月14日','＿月＿日'):line);
 assert.equal(markedForm(blank,{...selection,retained_lead:blank[0]},value,blank[0]),null);
});

