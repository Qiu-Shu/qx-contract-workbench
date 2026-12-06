"""Read a contract's printed outline. Keep scope, complete source items and unchecked fields distinct."""
import re

_NUM = r'[一二三四五六七八九十百零〇\d]+'
_TITLE = re.compile(r'^(?P<prefix>第'+_NUM+r'[条條章節节]|[一二三四五六七八九十]+、|[（(]'+_NUM+r'[)）]|\d+[.．、])\s*(?P<name>[^。；;：:？！?!，,（）()□☑]{2,28})[：:]?$')
_ITEM = re.compile(r'^\s*(?:\d+(?:[.．]\d+)+|\d+[.．、]|[（(]'+_NUM+r'[）)])\s*')
_LOC = re.compile(r'^\s*\[(?P<label>[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)\]\s*')
_SECTION = re.compile(r'服务|服務|运输|運輸|交付|验收|驗收|质量|質量|保[证證修]|标准|標準|权利|權利|义务|義務|责任|責任|约定|約定|解除|终止|終止|变更|變更|结算|結算|支付|报酬|報酬|保险|保險|费用|費用|争议|爭議|付款|方式|价款|價款|定金|范围|範圍|内容|內容|履行')
_END = re.compile(r'^(?:附件\s*[一二三四五六七八九十\d：:]|附[录錄]\s*[一二三四五六七八九十\d]|以下[无無]正文|[签簽][字章][栏欄]|使用[说說]明)')
_ACTOR = r'(?:(?:甲|乙|丙|供货|供貨|受托|委托|托运|托運|承运|承運|采购|採購|服务|服務|供应|供應|双|雙|一|对|對|守约|守約|违约|違約)方|买受人|出卖人|委托人|承租人|出租人|供应商|买方|卖方)'
_ROLE_TITLE = re.compile(_ACTOR+r'的?(?:[权權]利|[义義][务務]|[责責]任|[职職][责責])')
_MODAL = re.compile(r'须|須|应当|應當|[应應](?:按|在|当|當|将|持|采取|办理|辦理|出具|共同|提供)|不得|不[负負][责責]|不(?:取得|提供|承[擔担])|[仅僅][负負][责責]|[保承][证證诺諾]|[有得][权權]|可以|免費|免费|有義務|负责|負責|有责任')
_UNDER_OPTION = re.compile(r'(?:例如|示例|举例|舉例|如(?:果)?[选選]用|如[选選][择擇]本|以[下列].{0,16}[选選][项項擇择]|任选|任選|如[经經]勾[选選]|供[选選][擇择])')
_OPTION_SCOPE = re.compile(r'可[选選]|[备備][选選]|未[选選]|未[採采]用|[选選][配購购]|[择擇]一|不[适適]用|示例|范例|範例|使用[说說]明|释义|釋義|'
                           r'(?:仅|僅|如|若|当|當|以).{0,15}(?:适用|適用|选择|選擇|条件|條件|为限|為限)|[□☐☑☒✓✔√]')
_TITLE_PREFIX = re.compile(r'^(第'+_NUM+r'[条條章節节]|[一二三四五六七八九十]+、|[（(]'+_NUM+r'[)）]|\d+[.．、])')
_BOX = re.compile(r'[□☐]')
_NOT_EMPTY = re.compile(r'[☑☒✓✔√✗✕×■▣●◉]|[□☐]\s*[xXvV](?=\W|$)|\[[xXvV]\]|'
                        r'已(?:勾|经勾|經勾)?[选選]|[（(][选選]中[)）]')
# The finding generator cannot report an obligation as fixed if its own clause contains fill-in fields.
_BLANK = re.compile(r'[_＿]{2,}|[□☐☑☒]|[价價款额額期日于於自前过過至后後付]\s+[%％天日月年元]|\d?\s+[%％][^A-Za-z]|[，：:；;]\s*[。；;]')
_QUALITY = re.compile(r'(?P<actor>'+_ACTOR+r')[保承][证證诺諾].{0,18}(?:提供|交付|销售|供应|供應).{0,5}(?P<goods>货物|貨物|产品|產品|设备|設備)')
_INCLUDE = re.compile(r'签订|簽訂|包括|包含|订单|訂單|通知|同意|[赔賠][偿償]|救助|救援|报备|報備|保证|保證|不负责|不負責|除外|但|按[照]?|如果|未经|未經|不得|许可|許可|提供|交接|检验|檢驗|检测|檢測|持有|应持|應持|承担|承擔|取得|要求|书面|書面|提前')
_CLOSE = re.compile(r'[。！？]$')


def _heading(text):
    # Recognize even a blocked title that contains parentheses, so its children cannot inherit an older section.
    prefix=_TITLE_PREFIX.match(text)
    if prefix and len(text)<=45 and not re.search(r'[。；;，,]',text) and _OPTION_SCOPE.search(text):
        return (1 if prefix[0].startswith('第') or re.fullmatch(r'[一二三四五六七八九十]+、',prefix[0]) else 2,text)
    m=_TITLE.fullmatch(text)
    if not m or _MODAL.search(re.sub(r'[保承][证證诺諾]$', '', m['name'])) or re.match(r'[\d.．]',m['name']):
        return None
    prefix=m['prefix']
    major=prefix.startswith('第') or re.fullmatch(r'[一二三四五六七八九十]+、',prefix)
    if not major and (len(m['name'])>16 or not _SECTION.search(m['name']) or re.search(r'若|如果|如一方|本合同的|根据|按照|提供|当事人',m['name'])):
        return None
    return (1 if major else 2,m['name'].strip())


def _group(title,body):
    if re.search(r'(?:有[权權]|可以|得|可)(?:单方|單方|提前)?(?:解除|终止|終止)|可[变變]更',body):
        return 'termination'
    if re.search(r'签订.{0,22}[变變]更|[变變]更.{0,30}(?:书面|書面|签订|簽訂)',body):
        return 'delivery'
    if re.search(r'(?:保[险險]|保[费費]|支付方式|结算|結算)',title) or re.search(r'(?:不取得|不享有|扣[减減])[^，。]{0,10}(?:报酬|報酬|费用|費用)',body):
        return 'payment'
    if re.search(r'[质質]量|[检檢][验驗]|[验驗]收|[标標][准準]|[体體][检檢]',title) or re.search(r'[检檢][验驗]|[验驗]收|[体體][检檢]|原装合格|符合.{0,20}[标標][准準]',body):
        if not re.search(r'许可|許可|培训|培訓|维[修護护]|維[修護护]',body) or _QUALITY.search(body):
            return 'acceptance'
    if re.search(r'争议|爭議|争端',title):return 'dispute'
    if re.search(r'(?:[赔賠][償偿]|[违違][约約]金)',body):return 'breach'
    return 'delivery'


def _source_lines(chunks):
    previous=None
    for chunk in chunks:
        ordinal=chunk['ordinal']
        if previous is not None and ordinal!=previous['ordinal']+1:
            # Native PDF ordinals start a new million at each page. Only connect two adjacent, short,
            # complete native pages from a sequential material read (never a mixed OCR/text layer).
            def short_native(c):
                return (type(c.get('page')) is int and len(c['text'])<1200 and
                        c.get('location')==f"page:{c['page']}:native:chars:0-{len(c['text'])}")
            if not(short_native(previous) and short_native(chunk) and chunk['page']==previous['page']+1):
                yield None
        previous=chunk
        for m in re.finditer(r'[^\r\n]+',chunk['text']):
            line=m[0]
            label=_LOC.match(line)
            start=label.end() if label else len(line)-len(line.lstrip())
            text=line[start:].rstrip()
            if not text:continue
            page=chunk.get('page')
            if label and (p:=re.fullmatch(r'P(\d+)-L\d+',label['label'])):page=int(p[1])
            yield dict(chunk=ordinal,start=m.start()+start,end=m.start()+start+len(text),text=text),page


def _spans(lines):
    spans=[]
    last_page=None
    for part,page in lines:
        if spans and spans[-1]['chunk']==part['chunk'] and page==last_page:
            spans[-1].update(end=part['end'],text=spans[-1]['text']+part['text'])
        else:spans.append(dict(part))
        last_page=page
    return spans


def _section_checks(sections,lines,closed):
    if not sections or not lines or not _SECTION.search(sections[0]['text']):return []
    title=sections[-1]['text']
    result=[]
    plain=[p['text'] for p,_page in lines]
    if any(_BOX.search(t) or _NOT_EMPTY.search(t) for t in plain):
        # Do not turn a partially read menu, graphical PDF marks or a mixed menu into "all unchecked".
        if (closed and 2<=len(lines)<=10 and all(page is None for _,page in lines) and
                sum(len(_BOX.findall(t)) for t in plain)>=2 and not any(_NOT_EMPTY.search(t) for t in plain) and
                all(_BOX.search(t) or i==0 and re.search(r'(?:下列|以下).{0,12}[：:]$',t) for i,t in enumerate(plain))):
            return [dict(kind='choice_set',group=_group(title,''),sections=sections,spans=[p for p,_ in lines])]
    # An optional/conditional lead governs what follows. It cannot invalidate preceding complete terms.
    # A local "约定如下：" is an introduction; only a real condition at the start can qualify later subjects.
    for j,p in enumerate(plain):
        body=_ITEM.sub('',p,count=1)
        if (_BOX.search(p) or _NOT_EMPTY.search(p) or _UNDER_OPTION.search(p) or
                re.match(r'^(?:若|如(?!下)|当|當|仅|僅).{1,60}[：:]$',body)):
            lines=lines[:j]
            closed=True
            break
    rows=[]
    for line in lines:
        body=line[0]['text']
        prior=rows[-1][-1] if rows else None
        if (not prior or _ITEM.match(body) or _CLOSE.search(prior[0]['text']) and not re.match(r'^但|^除非|^然而',body)):
            rows.append([])
        rows[-1].append(line)
    quality={}
    for i,row in enumerate(rows):
        spans=_spans(row)
        body=''.join(p['text'] for p in spans)
        if (len(body)>380 or not _CLOSE.search(body) or _BLANK.search(body) or re.search(r'[\u3400-\u9fff]\s+[\u3400-\u9fff％%]',body) or '|' in body or
                i==len(rows)-1 and not closed or not _INCLUDE.search(body)):
            continue
        # Never join scattered PDF pages or accept a fragment of an unnumbered carry-over.
        pages=list(dict.fromkeys(p for _,p in row))
        if len(pages)>1 and (len(pages)!=2 or None in pages or pages[1]!=pages[0]+1 or not _ITEM.match(body)):continue
        printed=_ITEM.sub('',body,count=1)
        if not re.search(_ACTOR,printed) and not (_ROLE_TITLE.search(title) and _MODAL.match(printed)):
            continue
        if not _MODAL.search(printed) and not re.search(r'双方协商一致|订[单單](?:内容|內容)|及[时時].{1,24}通知',printed):continue
        group=_group(title,printed)
        check=dict(kind='clause',group=group,sections=sections,spans=spans)
        q=_QUALITY.search(printed)
        if q and group=='acceptance' and re.search(r'[质質]量',title) and re.search(r'正品|合格|标准|標準|检验|檢驗|检测|檢測',printed):
            key=q['actor'],q['goods']
            if key in quality:
                quality[key]['spans'].extend(spans)
                continue
            quality[key]=check
        result.append(check)
    return result


def draft_checks(chunks, *, since=0):
    """Only closed scopes produce complete menus. Unseen adjacent context is never presumed."""
    checks=[]
    sections=[]
    lines=[]
    blocked_level=0
    def finish(closed, boundary):
        if not lines or boundary < since:
            return
        for cue in _section_checks(sections,lines,closed):
            if (any(s['chunk'] >= since for s in cue['spans']) or
                    closed and cue['spans'][-1]['chunk']==lines[-1][0]['chunk'] and boundary>=since):
                checks.append(cue)

    for entry in _source_lines(chunks):
        if entry is None:
            finish(False,lines[-1][0]['chunk'] if lines else -1)
            sections,lines=[],[]
            blocked_level=0
            continue
        span,page=entry
        text=span['text']
        head=_heading(text)
        if head or _END.match(text):
            finish(True,span['chunk'])
            lines=[]
            if not head:
                sections=[]
                blocked_level=0
                continue
            level,name=head
            if blocked_level and blocked_level<level:
                continue
            if _OPTION_SCOPE.search(name):
                blocked_level=level
                sections=[] if level==1 else sections[:1]
                continue
            blocked_level=0
            sections=[span] if level==1 else sections[:1]+[span] if sections else []
        elif sections:
            if not blocked_level and (_BOX.search(text) or _UNDER_OPTION.search(text)) and text.endswith(('：',':')):
                # An unselected parent can govern numbered headings below it.
                finish(True,span['chunk'])
                lines=[]
                blocked_level=1
            elif not blocked_level:
                lines.append((span,page))
    finish(False,lines[-1][0]['chunk'] if lines else -1)
    return checks


def preceding_html_reads(cases, result):
    """Carry outline context across HTML read batches using only this case/version's issued adjacent reads."""
    chunks=result.get('chunks') or []
    if (not chunks or not result.get('path','').lower().endswith(('.html','.htm')) or
            result.get('historical_snapshot') or not chunks[0].get('location','').startswith('html:') or
            not chunks[0].get('read_id') or not chunks[0]['ordinal']):
        return []
    first=chunks[0]['ordinal']
    with cases.db() as db:
        rows=db.execute('''SELECT s.ordinal,s.location,s.text,s.page FROM legal_read_sources s
                   JOIN legal_material_links l USING(link_id)
                   WHERE l.case_id=? AND l.path=? AND l.version=? AND l.sha256=?
                   AND s.revision_mode IS NULL AND s.ordinal>=? AND s.ordinal<?
                   ORDER BY s.ordinal DESC''',
                   (result['case_id'],result['path'],result['material_version'],result['sha256'],max(0,first-32),first))
        context=[]
        for expected,row in enumerate(rows,1):
            if row['ordinal']!=first-expected or not row['location'].startswith('html:'):
                break
            context.append(dict(row))
    return list(reversed(context))
