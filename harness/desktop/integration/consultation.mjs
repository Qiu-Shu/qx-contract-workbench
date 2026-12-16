import layout from './citation-layout.cjs';

// Retrieval targets only. A title or an article number never substitutes for a receipt.
const family='最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释';
const titles=new Map([
  ['民法典',['中华人民共和国民法典','民法典']],
  ['解释一',[family+'（一）','婚姻家庭编解释（一）','民法典婚姻家庭编解释（一）']],
  ['解释二',[family+'（二）','婚姻家庭编解释（二）','民法典婚姻家庭编解释（二）']],
  ['劳动合同法',['中华人民共和国劳动合同法','劳动合同法']],
  ['征信业管理条例',['征信业管理条例']],
  ['民间借贷规定',['最高人民法院关于审理民间借贷案件适用法律若干问题的规定']],
]);
const keys=new Map();
for(const [name,numbers] of [
  ['民法典',[585,586,587,588,679,680,681,685,686,687,688,692,1053,1062,1063,1064,1065,1127,1128,1130,1134,1135,1136]],
  ['解释一',[33,78]],['解释二',[5,8]],['劳动合同法',[10,19,20,25,82]],['征信业管理条例',[18]],['民间借贷规定',[25]],
]){
  for(const n of numbers)for(const title of titles.get(name)){
    keys.set(title+'第'+layout.chineseNumber(String(n))+'条',name+n);
  }
}
export function provisionKey(title,article){
  if(typeof title!=='string'||typeof article!=='string'||!/^第[一二三四五六七八九十百千〇零0-9０-９]+条$/u.test(article))return;
  const name=title.replace(/[〈﹤]/gu,'《').replace(/[〉﹥]/gu,'》').replace(/\(/g,'（').replace(/\)/g,'）');
  return keys.get(name+article.normalize('NFKC').replace(/〇/g,'零').replace(/\d+/g,layout.chineseNumber));
}
export const marriageTopic=/婚前|结婚|领证|夫妻|婚后|配偶|婚姻|房产加名/u;
export const complexFamily=q=>marriageTopic.test(q)&&
  [/父母.{0,6}(?:出资|首付|买房|购房|赠与)/u,/共同还贷|一起还贷|婚后.{0,5}还贷/u,/加名|过户|变更登记/u,/借款还是赠与|赠与还是借款/u].filter(re=>re.test(q)).length>=2;

export function consultationNeeds(question,claims=''){
  const needs=new Map(),q=question+'\n'+claims;
  function add(book,...articles){
    for(const n of articles){
      const key=book+n,title=titles.get(book)[0];
      needs.set(key,{key,label:(book==='民法典'?'民法典':title)+'第'+n+'条'});
    }
  }
  const civil=(...ns)=>add('民法典',...ns);
  if(marriageTopic.test(q)){
    const overview=/(?:婚前|结婚|领证)/u.test(question)&&/(?:法律.{0,12}(?:注意|风险|准备)|注意事项.{0,10}法律|结婚(?:之|以)?前.{0,8}(?:注意|准备)|领证前.{0,8}注意)/u.test(question)&&
      !/只(?:想|问|看|列)|不用讨论|不涉及|不考虑|仅(?:问|需|限)/u.test(question);
    if(overview||/婚前.{0,6}(?:财产|资产|公证)|个人财产/u.test(q))civil(1063);
    if(overview||/夫妻共同财产|婚后.{0,10}(?:工资|收入|财产|所得)/u.test(q))civil(1062);
    if(overview||/夫妻.{0,8}债|共同债务|对外负债|债权人|相对人.{0,10}(?:知道|知情)|配偶.{0,8}还债/u.test(q))civil(1064);
    if(overview||/婚前协议|财产.{0,4}(?:协议|约定)|分别财产|约定.{0,8}(?:财产|归各自)|相对人.{0,10}约定/u.test(q))civil(1065);
    if(overview||/婚前.{0,6}(?:负债|欠款|欠债|借款|债务)|婚前借的/u.test(q))add('解释一',33);
    if(/共同还贷|婚后.{0,6}还[房贷款]|共同收入还贷/u.test(q))add('解释一',78);
    if(/加名|加上.{0,6}名字|房产赠与/u.test(q))add('解释二',5);
    if(/父母.{0,8}(?:出资|首付|买房|购房)/u.test(q)&&/房|首付/u.test(q))add('解释二',8);
    if(/重大疾病|病史告知/u.test(q))civil(1053);
  }
  if(/征信/u.test(q)&&/互查|查询|查.{0,6}征信|调取/u.test(q))add('征信业管理条例',18);
  if(/违约金/u.test(q)){
    if(/劳动合同|劳动者|用人单位/u.test(q))add('劳动合同法',25);
    else if(/合同|违约金.{0,8}(?:约定|太高|过高|过低|调整|减少|计算|怎么|如何)/u.test(q))civil(585);
  }
  if(/定金/u.test(q)){
    civil(586);
    if(/违约|不履行|不交货|返还|退|双倍/u.test(q))civil(587);
    if(/违约金/u.test(q))civil(588);
  }
  if(/试用期/u.test(q)){
    add('劳动合同法',19);
    if(/工资|薪酬|薪资|报酬/u.test(q))add('劳动合同法',20);
  }
  if(/劳动合同/u.test(q)&&/签|订立|书面/u.test(q)){
    add('劳动合同法',10);
    if(/未签|不签|没签|未订立|二倍|双倍/u.test(q))add('劳动合同法',82);
  }
  if(/借款|借贷|借钱|借条/u.test(q)){
    if(/自然人|个人借款/u.test(q)&&/成立/u.test(q))civil(679);
    if(/利息|利率/u.test(q))civil(680);
    if(/民间借贷/u.test(q)&&/利率|利息/u.test(q))add('民间借贷规定',25);
  }
  if(/(?:什么是|何为|如何理解)保证合同|保证合同(?:是什么(?=呢|[？?，,。；、\s]|$)|是?什么意思|的?(?:定义|含义|概念))/u.test(q))civil(681);
  if(/保证合同|保证人|一般保证|连带责任保证/u.test(q)&&/签署|签字|签名|签约|签订|签合同|签保证|盖章/u.test(q))civil(685,687);
  if(/一般保证/u.test(q))civil(687);
  if(/连带责任保证/u.test(q))civil(688);
  if(/保证方式/u.test(q))civil(686);
  if(/保证期间/u.test(q))civil(692);
  if(/继承/u.test(q)&&/顺序|法定继承/u.test(q))civil(1127);
  if(/代位继承/u.test(q))civil(1128);
  if(/继承/u.test(q)&&/份额|分配|均分/u.test(q))civil(1130);
  if(/自书遗嘱/u.test(q))civil(1134);
  if(/代书遗嘱/u.test(q))civil(1135);
  if(/打印遗嘱/u.test(q))civil(1136);
  return [...needs.values()];
}

// Only examine prose. Leave quotes, questions, counterexamples and the original record intact.
export function reviewConsultation(question,answer,covered){
  const claims=layout.visibleText(answer).replace(/“[^”]*”|「[^」]*」|"[^"\n]*"|^ *>.*/gmu,' ').replace(/\*/gu,'')
    .split(/[。；;！!\n]/u).filter(s=>s.trim()&&!/[？?]|不能说|不宜说|并非|不是|并不|误区|错误|不代表|不意味着|不一定|不必然|不能据此/u.test(s)).join('\n');
  if(!claims)return '';
  const needs=consultationNeeds(question,claims);
  const gaps=needs.filter(n=>!covered.has(n.key));
  const notes=[];
  if(marriageTopic.test(question+claims)){
    if(/只有.{0,8}(?:相对人|债权人).{0,10}(?:知道|知情).{0,10}才|(?:不知情|不知道).{0,18}(?:共同|一起|都得).{0,4}(?:还|清偿|偿还)/u.test(claims))
      notes.push('不能仅凭债权人不知情推定共同还债。请另核对共同意思表示、家庭日常需要及超出日常需要时的举证条件。');
    if(/婚前.{0,6}(?:债务|欠债|借款).{0,16}(?:一律|绝对|必然|无需举证|对方举证|配偶举证)/u.test(claims))
      notes.push('婚前个人债务须另核对债权人能否证明款项用于婚后家庭共同生活。');
    if(/(?:房产|房屋|加名).{0,20}(?:一定|必然|必定|就是|自动).{0,12}(?:一半|均分|平分|各半)/u.test(claims))
      notes.push('加名不能直接推定份额，需结合协议、登记、出资和分割情形核对。');
    if(/(?:协议|财产|领证).{0,10}(?:必须|强制|一定要).{0,6}公证|只有公证才/u.test(claims))
      notes.push('公证准备建议不能当作法定生效条件，办理要求请另行核实。');
  }
  if(/(?:可|能|建议|可以|直接|应该|双方)(?:以|相互)?互查征信|可(?:以)?直接查(?:看|询)?对方.{0,3}征信/u.test(claims)&&!/书面同意.{0,12}用途/u.test(claims))
    notes.push('建议各自查询本人征信并自愿展示。向机构查询他人信息须先核对书面同意、用途和法定例外。');
  if(/一般保证/u.test(question+claims)&&/(?:债务人|保证人).{0,6}(?:举证|证明).{0,12}(?:财产不足|丧失履行能力)/u.test(claims))
    notes.push('请核对一般保证例外中债权人的举证责任，勿与保证人书面放弃权利混淆。');
  if(gaps.length&&/(?:应当|必须|只有|一律|绝对|一定|属于|承担|有权|无权|不得|才以|互查|清偿|可以要求|有效|无效|可主张|不能|赔偿|返还|法定|依法|第[一二三四五六七八九十百千零\d]+条)/u.test(claims))
    notes.push('本轮尚未完整核对'+gaps.map(n=>n.label).join('、')+'，相关判断仅供初步参考。');
  return notes.length?'**适用条件待核**　'+notes.join(''):'';
}
