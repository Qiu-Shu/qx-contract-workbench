"""Finite claim/procedure workpapers with evidence coverage, not legal findings."""
CIVIL_CODE='https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/bgt/art/2023/art_60fb3863b7364b759123a42d1df568ca.html'
CIVIL_PROCEDURE='https://ipc.court.gov.cn/zh-cn/news/view-6231.html'
LABOR_PROCEDURE='https://www.beijing.gov.cn/zhengce/zhengcefagui/qtwj/201912/t20191219_1307906.html'
BASES={
 'service_fee':('服务报酬待核路径','民法典第467、509、577、579条；具体合同类型另核',{
  'agreement':'核合同主体、服务内容、计价及合同性质；服务名称不能替代委托、承揽、技术服务等具体规则。',
  'performance':'核已提供服务的范围、阶段成果、验收或确认及相反材料；部分履行不自动等于全部完成。',
  'due':'核付款条件、期限、验收与催告约定；发票、交付或签约日期不自动作为到期日。',
  'balance':'分列约定报酬、阶段结算、已付、抵扣与争议部分；账面差额不是已认定到期债权。',
  'defenses':'核未履行、质量、履行顺序、抵销及其他抗辩，不把缺材料写成不存在抗辩。'}),
 'sale_price':('买卖价款待核路径','民法典第509、579、595、626、628条',{
  'agreement':'买卖合意、主体、标的及价款约定。',
  'performance':'交付、验收、质量及对待履行义务，不能只凭单方送货表认定完成。',
  'due':'付款条件、期限及催告；不得直接把合同签订日当到期日。',
  'balance':'价款、已付、抵扣与争议扣款分别核；账面差额不等于到期债权。',
  'defenses':'质量、履行顺序、抵销等抗辩及相反材料须回应，不自动接受或排除。'}),
 'private_loan':('借款返还待核路径','民法典第667、675、679、680条',{
  'agreement':'借贷合意和主体；转账本身不能证明借贷关系。',
  'delivery':'实际交付与资金去向；自然人借款成立条件须核。',
  'due':'约定返还期、补充约定及催告条件；未知不直接当到期。',
  'balance':'实际本金、已还、预扣利息与其他款项分别核。',
  'interest':'利息约定及合法范围、适用时点另核，不从本金自动生成利率。'}),
 'unjust_enrichment':('不当得利返还待核路径','民法典第985至988条',{
  'benefit':'得利主体及实际取得利益。',
  'loss':'受损主体、损失及与得利的关联。',
  'no_basis':'有无法律根据；合同争议不自动等于不当得利。',
  'exceptions':'法定例外、知情状态等条件分别核，不默认缺记录即例外不存在。',
  'scope':'现存利益、善恶意及第三人情形影响返还范围，不直接照转账金额判返还。'})}
COMMON={
 'standing':'核主体资格、利害关系、对方身份及请求具体性。',
 'jurisdiction':'核地域、级别、专属或约定管辖及连接点，不凭一处地址指定受理机关。',
 'arbitration':'核仲裁协议原文、争议范围、效力及提出异议的程序，不把有条款直接当排除法院。',
 'limitation':'区分一般与特殊时效，核权利受损知悉、义务人、到期、中断和中止；不得从签约日直接加三年。民法典第188、192至195条。',
 'prior_proceedings':'核已受理、裁判、仲裁及重复起诉；劳动事项还核仲裁前置与法定例外，不因资料未给认定未经历。',
 'service':'核实际送达对象、方式、到达日及相关程序期间，不用发出日自动代替收到日。',
 'authority':'核代理权限、签署及当事人确认；缺选入授权材料不等于现实未授权。'}
LABOR={
 'scope':'核劳动争议受案范围、劳动关系与当事人；不能仅凭工资字样认定劳动关系。',
 'jurisdiction':'核履行地、用人单位所在地及并行申请，按劳动争议仲裁管辖规则另核。',
 'limitation':'一般仲裁时效一年，核知悉起点、中断中止；存续期间欠薪及关系终止后的规则分别核，不从签约日直接推逾期。',
 'prior_proceedings':'核协商调解、仲裁受理/裁决、是否终局及后续救济；不同主体及裁决类型的路径和期限不能混用。',
 'service':COMMON['service'],'authority':COMMON['authority']}
APPEAL={
 'decision':'核一审文书类型、可上诉性与审级；小额诉讼、特别程序、再审及涉外规则不能直接套普通一审上诉。',
 'standing':'核上诉人资格、对其不利部分和诉讼角色；未参加诉讼的主体不自动取得上诉权。',
 'service':COMMON['service']+' 民诉法第85、86条：核起算日排除、法定休假日、在途及顺延，不把日期相加等同法律届满日。',
 'scope':'核上诉请求、事实理由和一审审理范围；新请求、反诉与新证据应分别审查。',
 'filing':'核提交原审法院或二审法院的路径、副本和费用；民诉法第171至174条。',
 'prior_proceedings':'核他方上诉、裁判是否生效及并行救济，不因没有记录认定没有程序。',
 'authority':COMMON['authority']}
AWARD={
 'decision':'核裁决书全文及终局/非终局性质、是否混合事项；不能仅凭金额或标签认定终局。',
 'standing':'区分劳动者与用人单位：终局裁决下劳动者起诉和单位申请撤销不是同一路径。',
 'service':APPEAL['service'],
 'grounds':'用人单位撤销终局裁决须核劳动争议调解仲裁法第49条法定事由和证据，不是重新全面审理实体。',
 'filing':'核第48至50条不同受理法院与期限：终局裁决单位撤销指向仲裁委员会所在地中级法院。',
 'prior_proceedings':'核对方起诉、单位撤销、执行及裁决被撤销后的程序衔接，不能将并行路径视为互不影响。',
 'authority':COMMON['authority']}
JURISDICTION={
 'jurisdiction':COMMON['jurisdiction'],
 'response':'核是否已答辩或反诉以及提出异议的时点；应诉管辖仍有级别管辖、专属管辖例外。民诉法第130条。',
 'service':'核起诉状副本收到日、答辩期间及涉外等特别规则；不把开庭日直接当异议截止日。',
 'arbitration':COMMON['arbitration'],
 'standing':COMMON['standing'],'authority':COMMON['authority']}
ROUTES={'civil_first_instance':(COMMON,CIVIL_PROCEDURE),'labor_arbitration':(LABOR,LABOR_PROCEDURE),
 'civil_appeal':(APPEAL,CIVIL_PROCEDURE),'labor_award_remedy':(AWARD,LABOR_PROCEDURE),
 'jurisdiction_objection':(JURISDICTION,CIVIL_PROCEDURE)}

REVIEW_LABELS = {
    'agreement': '当事人及约定', 'performance': '履行及相反材料', 'due': '付款条件与期限',
    'balance': '金额、已付与抵扣', 'defenses': '抗辩与限制', 'delivery': '款项交付与流向',
    'interest': '利息约定与适用范围', 'benefit': '利益取得', 'loss': '损失及关联',
    'no_basis': '取得利益的依据', 'exceptions': '例外条件', 'scope': '范围与限制',
    'standing': '当事人及其身份', 'jurisdiction': '受理机关与连接点', 'arbitration': '仲裁约定',
    'limitation': '时效与起算材料', 'prior_proceedings': '既有程序', 'service': '送达对象、文书及日期',
    'authority': '委托、签署及授权', 'decision': '原裁判类型', 'filing': '提交途径与手续',
    'grounds': '救济事由与证据', 'response': '答辩及异议时点',
}

CLAIM_ACTIONS = {
    'sale_price': (
        '若交付范围及约定的付款条件均能证实，可按核实后的余额论证价款请求。若交付、验收或抵扣有争议，先分出争议款项，不由账面差额认定已到期。',
        '调取交付清单、运输及签收凭证、双方验收记录和付款流水。对应到同一标的、批次与付款条件，再核未付部分。'),
    'service_fee': (
        '须区分已完成的服务阶段、授权人确认的范围和约定的付费条件。实际付款可支持收付事实；没有相应的阶段成果与确认材料时，不能仅从差额认定尾款到期。',
        '逐阶段比对成果原件、交付记录、书面确认件与付款流水；向经手人查明具体表态、对象和权限，并核对不同阶段的确认文件。'),
    'private_loan': (
        '转账凭证可用于核对资金流向。若要论证借款返还，还需把转账与双方借贷合意、还款安排对应；存在其他交易解释时，分别核对其依据再判断款项性质。',
        '向双方补取借款合意、交付和还款记录；对材料提到的其他交易核对订单、结算凭证与资金对应关系，向被提及的第三人核实其亲历内容。'),
    'unjust_enrichment': (
        '给付或收款记录可定位利益流转。要论证返还，还须分别说明得利及受损主体、给付目的和有无法律依据；相反的合同或结算说明会影响请求路径及范围。',
        '补取资金流水、给付指令与基础交易文件，核对流入对象、利益是否保有、可能的返还或抵销记录。'),
}


def claim_evidence_steps(review):
    lines = []
    for claim in review['claims']:
        condition, action = CLAIM_ACTIONS[claim['basis']]
        lines.extend([f'请求{claim["claim_index"] + 1}的论证条件：' + condition, '下一步补证：' + action])
    return lines


def material_analysis(claims, issues, review, arithmetic, excerpts):
    """Prepare the internal argument from selected case quotes, preserving attribution."""
    lines = ['本案逐项论证与补证（限已选材料）']
    def quote(row):
        ref = row['citation']
        return f'《{ref["path"]}》片段{ref["chunk"]}：' + (row.get('contextual_quote') or row['quote'])

    if claims:
        for index, claim in enumerate(claims, 1):
            lines.append(f'请求{index}：{claim["quote"]}')
            if claim['issue_indices']:
                lines.append('相应争点：' + '、'.join(str(n + 1) for n in claim['issue_indices']))
    elif not issues:
        lines.extend('本次采用的材料：' + quote(row) for row in excerpts)
    for index, issue in enumerate(issues, 1):
        lines.append(f'争点{index}：' + quote(issue['claim'][0]))
        for key, label in [('supporting', '拟支持该主张的材料'), ('opposing', '相反说法或证据限制'), ('legal_basis', '本案选入的规则及限制')]:
            lines.extend(label + '：' + quote(row) for row in issue[key])
        if not issue['legal_basis']:
            lines.append('本争点未选入规则原文。材料范围内可以比对事实，不能据此确定法律适用。')
    lines.extend(claim_evidence_steps(review))
    if not review['claims']:
        lines.append('下一步补证：按争议事项逐一比对双方原件，向陈述人查清所述事实、形成时间和载体；回读能改变结论的相反材料。')
    for row in arithmetic:
        lines.append('金额核对：' + row['minuend']['amount'] + ' − ' +
                     ' − '.join(term['amount'] for term in row['subtrahends']) + ' = ' + row['result_yuan'] +
                     '元。付款归属、性质及到期须依本案材料分别核实。')
    if review['procedure']:
        lines.append('程序、期限与下一步')
        relevant = [row for item in review['procedure']['items'] for row in item['citations']]
        lines.extend(dict.fromkeys('程序材料：' + quote(row) for row in relevant))
        lines.append('分别按每份通知的案号、收件人、事项及文中写明的日期核对。明确指令按原文列示；内部提醒和其他案件的日期不能用于替本案推算。调取送达凭证、变更或延期通知，再判断是否另有期间。')
    return '\n'.join(lines)


def prepare_legal_review(raw,claims,bind):
    from source_bound_litigation import _shape,_list
    _shape(raw,(),('claims','procedure','research_note_id','authority_scope'))
    scope = raw.get('authority_scope') or ('case_materials_only' if raw.get('research_note_id') else 'reference_guides')
    if scope not in ('case_materials_only', 'reference_guides'):
        raise ValueError('请选择仅用本案材料或允许参考法源。')
    reference_guides = scope == 'reference_guides'
    results=[];lines=['请求权要件核查（拟选路径，尚未作事实或适用认定）',
      '下列覆盖状态只表示本稿选入材料，不表示举证充分或要件成立；缺项只表示未选入。',
      '参考法源为2026-11-05编制核对，适用时点仍须复核。' if reference_guides else '本稿仅列本案材料中的依据。']
    seen=set()
    def refs(items):return [bind(ref) for ref in _list(items,'材料引用',10)]
    def show(group):
        return [row['quote']+'\n出处：'+row['citation']['path']+'；片段'+str(row['citation']['chunk']) for row in group]
    for item in _list(raw.get('claims',[]),'请求权审查',20):
        _shape(item,('claim_index','basis'),('elements',))
        idx,basis=item['claim_index'],item['basis']
        if type(idx) is not int or not 0<=idx<len(claims) or idx in seen:
            raise ValueError('请求权审查须对应本次claims的有效且不重复索引。')
        if not isinstance(basis,str) or basis not in BASES:
            raise ValueError('basis须为'+ '/'.join(BASES)+'；未确定路径时不伪选。')
        seen.add(idx);title,articles,rules=BASES[basis];provided={}
        for element in _list(item.get('elements',[]),'elements',len(rules)):
            _shape(element,('key',),('supporting','opposing'))
            key=element['key']
            if not isinstance(key,str) or key not in rules or key in provided:raise ValueError('要件key不适用于所选路径或重复。')
            provided[key]=element
        elements=[];lines.extend(['',f'请求{idx+1}｜{title}',claims[idx]['quote']])
        if reference_guides:
            lines.extend([articles, CIVIL_CODE])
        for key,rule in rules.items():
            if not reference_guides:
                rule = REVIEW_LABELS[key]
            entry=provided.get(key,{})
            supporting=refs(entry.get('supporting',[]));opposing=refs(entry.get('opposing',[]))
            state=('both_sides' if supporting and opposing else 'support_only' if supporting else 'opposing_only' if opposing else 'unselected')
            elements.append({'key':key,'condition':rule,'supporting':supporting,'opposing':opposing,'source_status':state,'established':None})
            lines.extend([f'要件核查：{rule}',f'本稿拟支持{len(supporting)}条、相反或限制{len(opposing)}条；尚未判断证明力。'])
            lines.extend('拟支持原文：'+x for x in show(supporting));lines.extend('相反或限制原文：'+x for x in show(opposing))
            if not supporting:lines.append('未选入本要件支持材料，需补选或核对；不能认定事实不存在。')
        results.append({'claim_index':idx,'basis':basis,'elements':elements,'missing_support':[e['key'] for e in elements if not e['supporting']],
                        'selected_basis_verified':False,'official_source':CIVIL_CODE if reference_guides else None})
    procedure=None
    if raw.get('procedure') is not None:
        p=raw['procedure'];_shape(p,('route',),('items','remedy'));route=p['route']
        if not isinstance(route,str) or route not in ROUTES:raise ValueError('程序路线不属于支持的核查路径。')
        rules,source=ROUTES[route]
        chosen={}
        for item in _list(p.get('items',[]),'程序材料',len(rules)):
            _shape(item,('key',),('citations',));key=item['key']
            if not isinstance(key,str) or key not in rules or key in chosen:raise ValueError('程序key不适用于该路线或重复。')
            chosen[key]=refs(item.get('citations',[]))
        lines.extend(['','程序核查（路线候选，不是受理或期限结论）'])
        if reference_guides:
            lines.extend(['民事程序：民诉法第85、86、122、124、130、157、171至174条及各路径适用规则。' if source==CIVIL_PROCEDURE else '劳动争议程序：劳动争议调解仲裁法第2、5、21、27至29、47至50条。',source])
            if route=='civil_first_instance':lines.append('民事时效法源：'+CIVIL_CODE)
        items=[]
        for key,rule in rules.items():
            if not reference_guides:
                rule = REVIEW_LABELS[key]
            group=chosen.get(key,[]);items.append({'key':key,'condition':rule,'citations':group,'satisfied':None})
            lines.extend([rule,*(show(group) if group else ['本项未选入程序材料；须回读核实，不能认定手续未办或程序障碍不存在。'])])
        procedure={'route':route,'items':items,'unselected':[i['key'] for i in items if not i['citations']],'route_verified':False,'official_source':source if reference_guides else None}
        if p.get('remedy') is not None:
            from procedure_remedies import prepare_remedy
            procedure['remedy']=prepare_remedy(p['remedy'],route,bind,reference_guides=reference_guides)
            lines.extend(['',procedure['remedy']['text']])
            for ref in procedure['remedy']['classification_citations']+[procedure['remedy']['service_citation']]:
                if ref:lines.extend(['救济来源：'+ref['citation']['path'],ref['quote']])
    return {'claims':results,'procedure':procedure,'authority_scope':scope,'legal_verified':False},'\n'.join(lines)
