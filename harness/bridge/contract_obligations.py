"""Surface source passages for review even when the proposed claims omit them."""
import re


_NUMBER = r'(?:第[〇零一二三四五六七八九十百千\d]+[条條章节節款]|[（(](?:[一二三四五六七八九十\d]+|[A-Za-z])[）)]|[一二三四五六七八九十\d]+[、．.])'
_ENUM = re.compile(r'^' + _NUMBER + r'\s*')
_ROLE = (r'(?:(?:甲|乙|丙|丁|双|雙|各)方|(?:委托|委託|受托|受託|采购|採購|供应|供應|服务|服務)方|'
         r'(?:买受|買受|出卖|出賣|委托|委託|受托|受託|承运|承運|托运|託運|发包|發包|承包|出租|承租|采购|採購)人|'
         r'供应商|供應商|买方|買方|卖方|賣方|雇主|僱主|雇员|僱員|业主|業主|租客)')
_HEADING = re.compile(_ROLE + r'(?:的)?(?:权利与?义务|權利與?義務|义务|義務|职责|職責|工作|责任|責任)?[：:]?$')
_SUBJECT = re.compile('^' + _ROLE)
_DUTY = re.compile(r'^(?:须|須|需|应|應|必须|必須|负责|負責|承担|承擔|承诺|承諾|保证|保證|不得|有义务|有義務)')
_ACTION = re.compile(r'^(?:提供|提交|交付|移交|制作|製作|交接|收取|办理|辦理|编制|編製|核对|核對|通知|安排|支付|交还|交還|完成|退还|退還)')
_COMPOUND = re.compile(r'[；;]|[，,][^。；;，,]{0,12}(?:并|並|同时|同時|另行)|(?:后|後)[，,]')
_INDEX = re.compile(r'^\s*(?:\[(?=[A-Za-z0-9-]*\d)[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+\]\s*)?')
_PART = re.compile(r'[^\r\n。！？]+[。！？]?')
# These cues point to an operative condition and its subsequent effect within the same sentence.
_TRIGGER = re.compile(r'届满|屆滿|期满|期滿|(?:验收|驗收|核验|核驗)(?:合格|不合格)|'
                      r'(?:经|經)(?:核实|核實|催告|查证|查證)|(?:完成|付清|结清|結清|交付|签署|簽署|签名|簽名|盖章|蓋章)(?:后|後|之日)|'
                      r'逾期|(?:未经|未經)[^，。；,;]{0,16}(?:同意|确认|確認)')
_EFFECT = re.compile(r'(?P<refund>返还|返還|退还|退還)|(?P<effective>生效)|(?P<end>失效|终止|終止|解除)|'
                     r'(?P<exempt>免[除予负負]|豁免)|(?P<damages>赔偿|賠償)|(?P<deemed>视为|視為)|(?P<prohibit>不得)')
_UNCERTAIN = re.compile(r'[□☐]|不适用[／/]|不適用[／/]|[删刪]去不[适適]用|(?:以下|下列).{0,8}(?:选项|選項|选择|選擇)')
_RECEIVED = re.compile('^' + _ROLE + r'\s*(?:[已现現]?(?:确认|確認)|已[经經]?)\s*已?\s*(?:收到|收讫|收訖|签收|簽收|领到|領到)')
_QUANTITY = re.compile(r'(?:[1-9１-９][0-9０-９]*|[一二三四五六七八九十百千两兩]+)\s*[件台臺套支把枚份册冊箱本张張个個辆輛部瓶块塊卷]')
_PAYMENT = re.compile(r'款|按金|押金|保证金|保證金|定金|订金|訂金|租金|货币|貨幣')
_MONEY = re.compile(r'(?:人民币|人民幣|港币|港幣|港元|美元|[¥￥])?\s*(?:\d[\d,，]*(?:\.\d+)?|[零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陸陆柒捌玖拾佰仟]+)\s*(?:元|圆|圓)')
_RIGHT = re.compile(_ROLE + r'[^。；;]{0,40}有[权權]\s*(?:(?:獲授予|获授予|获得|獲得|取得)[^，。；;,]{0,24})?'
                    r'(?:续约|續約|续期|續期|续租|續租|展期|次期租赁|次期租賃|下一期使用权|下一期使用權)')
_SOURCE_TITLE = re.compile(r'^(?:第[〇零一二三四五六七八九十百千\d]+[条條章节節]\s*[^，。；;：:]{1,14}|'
                           r'(?:附件|附表)[一二三四五六七八九十\d]+[：:]\s*《[^》]+》)$')

_ARTICLE = re.compile(r'^(?:第[〇零一二三四五六七八九十百千\d]+[条條章节節部]|[一二三四五六七八九十]+、[\u3400-\u9fff]{2,20}$|\d+\.\d+\s*[^\d])')
_MENU = re.compile(r'^[□☐]|(?:以下|下列).{0,14}(?:任选|任選|选项|選項|第\s*种|第\s*種)|'
                   r'^(?:例如|示例|举例|舉例|备选方案|備選方案|仅供参考的示例|僅供參考的示例)|尚未(?:确定|確定|选定|選定)')
_PAGE_BREAK = re.compile(r'^(?:[—–-]\s*\d+\s*[—–-]|\[(?:範本|范本)[：:].+\])$')
_SHORT_HEADING = re.compile(r'^\d+\.\d+\s*[^。；，,.：:]{1,18}$')
_SUBITEM = re.compile(r'^[（(](?:[a-zA-Z]|[ivxIVX]{1,5}|\d+|[一二三四五六七八九十]+)[）)]')
_LIST_LEAD = re.compile(r'(?:应|應|须|須|如下|以下[^，；。]{0,12}|下列[^，；。]{0,12})\s*[—：:]')
_UNAUTHORED = re.compile(r'(?:(?:不(?:代表|表示|要求)|无[须需]|無[須需]|不必|建议|建議|可供参考|可供參考|'
                         r'举例|舉例|临时草案|暫定草案)|[“「][^”」]*$)')
_PAPER = r'(?:合同|协议|協議|确认书|確認書|证书|證書|文书|文書|文件|凭证|憑證|票据|票據|清单|清單)'
_CONFIDENTIAL = r'(?:保密|機密|机密|商业秘密|商業秘密)'
_DOCUMENT = r'(?:图纸|圖紙|设计资料|設計資料|数据|數據|档案|檔案)'
_SIGNED = r'(?:签署|簽署|签订|簽訂|签名|簽名|盖章|蓋章|签章|簽章)'
_QUALIFIER = re.compile(r'[（(](?P<qualifier>(?P<noun>[\u3400-\u9fff]{2,14})以[^（）()。；;]{1,28}(?:为准|為準)'
                        r'[,，][^（）()。；;]{0,12}另有[约約]定[^（）()。；;]{0,12}(?:从其|從其|依其)[约約]定)[）)]')
_AMOUNT_FIELD = re.compile(r'(?:固定总价|固定總價)(?:合同|协议|協議)[。：:][^。；;\n]{0,20}?'
                           r'(?P<qualifier>含[税稅](?:服务费用|服務費用|合同价款|合同價款|金额|金額)[为為][：:]'
                           r'\s*人民[币幣][（(]大[写寫][）)]\s*元?\s*[（(]'
                           r'(?P<amount>[壹贰貳叁參肆伍陆陸柒捌玖拾佰仟万萬亿億零]+[元圆圓]整?)[）)])。')
_PAGE_LABEL = re.compile(r'^\s*\[(P(\d+)-L(\d+))\]\s*')
_PAGE_NUMBER = re.compile(r'[—–-]\s*(\d+)\s*[—–-]')
_EXCEPTION_START = re.compile(r'^(?:但|然而|除非|例外|仅当|僅當|前(?:款|項|项)仅|前(?:款|項|项)僅)')
_SERVICE_HEADING = re.compile(r'(?:质保期?|質保期?|保修期?|保固期?|售后|售後|运维|運維|维护|維護|技术支持|技術支援|故障处理|故障處理)'
                              r'(?:服务|服務)?(?:要求|标准|標準|等级|等級|时限|時限|承诺|承諾)[：:]?')
_LIST_NUMBER = re.compile(r'^\s*(?:[(（](\d+)[)）]|(\d+)[、．.）)])\s*')
_SERVICE_BASIS = re.compile(r'(?:服务|服務)(?:标准|標準|范围|範圍)[^。]{0,16}(?:应|應|需|须|須|为|為|包括|包含)')
_SERVICE_CHAPTER = re.compile(r'[一二三四五六七八九十]+、\s*(?:服务|服務)(?:要求|标准|標準|承诺|承諾)[：:]?')
_SERVICE_CLOCK = re.compile(r'(?:\d+(?:\.\d+)?|[零〇半一二三四五六七八九十百千两兩]+)\s*(?:个|個)?\s*'
                            r'(?:工作[日天]|分钟|分鐘|小时|小時|钟头|鐘頭|日|天)[^，,；;。]{0,15}'
                            r'(?:响应|響應|回应|回應|答复|答覆|上门|上門|到场|到場|到达现场|到達現場|恢复|恢復|修复|修復|修好|解决|解決|更换|更換)')
_SERVICE_UNSET = re.compile(r'[_＿□☐☑☒☼]|可选|可選|任选|任選|备选|備選|尚未选|待选|待選|示例|免责|免責|无须|無須|毋須|无需|無需')


def _service_levels(chunk, fragments):
    """Keep a timed service specification with its governing list, including repair conditions and exceptions."""
    levels = []
    for i,(heading_start, title, blocked, page) in enumerate(fragments):
        heading = _ENUM.sub('', title, count=1)
        if blocked or not _SERVICE_HEADING.fullmatch(heading):
            continue
        if i and _SERVICE_UNSET.search(fragments[i-1][1]) and not fragments[i-1][1].endswith('。'):
            continue
        section = {'text':title, 'start':heading_start, 'end':heading_start+len(title)}
        scope = None
        expected = None
        j = i+1
        while j < len(fragments):
            pos, line, blocked, item_page = fragments[j]
            number = _LIST_NUMBER.match(line)
            if not number or blocked or item_page != page:
                break
            index = int(number[1] or number[2])
            if expected is not None and index != expected:
                break
            start = pos+number.end()
            end = pos+len(line)
            body = line[number.end():]
            if body[:1].isdecimal() and re.search(r'[.．]$',number[0]):
                # A bare decimal ("2.5小时") is not proof of item 2 specifying five hours.
                # Confirm the run on both sides before splitting adjacent item and quantity digits.
                following = _LIST_NUMBER.match(fragments[j+1][1]) if j+1<len(fragments) else None
                if expected is None or not following or int(following[1] or following[2]) != index+1:
                    break
            expected = index+1
            j += 1
            while not body.endswith(('。','！','？')) and len(body)<300 and j < len(fragments):
                pos, more, blocked, next_page = fragments[j]
                if (blocked or next_page!=page or _ENUM.match(more) or _PAGE_BREAK.match(more) or
                        _SERVICE_UNSET.search(more) or _ARTICLE.match(more)):
                    break
                body += more
                end = pos+len(more)
                j += 1
            if (not body.endswith('。') or len(body)>300 or _SERVICE_UNSET.search(body) or _UNCERTAIN.search(body)
                    or _UNAUTHORED.search(body) or '|' in body):
                break
            # A second sentence or exception in the same item must not silently fall outside its assertion.
            if j<len(fragments) and not (_ENUM.match(fragments[j][1]) or _ARTICLE.match(fragments[j][1]) or
                                         _PAGE_BREAK.match(fragments[j][1])):
                break
            if _SERVICE_CLOCK.search(body):
                levels.append({'group':'delivery', 'mechanism':'service_level', 'chunk':chunk['ordinal'],
                               'text':body, 'start':start, 'end':end, 'section':section, 'scope':scope})
            elif scope is None and _SERVICE_BASIS.search(body):
                scope = {'text':body, 'start':start, 'end':end}
    return levels


def _information_continuation(chunk, fragments, i):
    """A split document name joins two exact quotes; keep both physical addresses."""
    if i+2 >= len(fragments):
        return None
    start, left, _,page = fragments[i]
    _, divider, _,_ = fragments[i+1]
    end_start, right, blocked, next_page = fragments[i+2]
    footer = _PAGE_NUMBER.fullmatch(divider)
    if (not page or not next_page or not footer or int(next_page)!=int(page)+1 or
        int(footer[1])!=int(next_page) or blocked or not right.endswith('。') or
        not re.match(r'(?:一方|双方|雙方|'+_ROLE+r')不得',left)):
        return None
    if i+3<len(fragments) and _EXCEPTION_START.match(fragments[i+3][1]):
        return None
    text=chunk['text']
    first_line=text.rfind('\n',0,start)+1
    # Each part is on a single source line. Only the printed page number may intervene.
    lines=text[first_line:end_start+len(right)].splitlines()
    if len(lines)!=3 or not lines[0].rstrip().endswith(left):
        return None
    labels=[_PAGE_LABEL.match(line) for line in lines]
    if (not all(labels) or labels[0][2]!=page or labels[1][2]!=next_page or
        labels[2][2]!=next_page or int(labels[1][3])!=1 or int(labels[2][3])!=2):
        return None
    joined=left+right
    noun=re.search(r'(?:施工|工程|设计|設計)?(?:图纸|圖紙)|设计资料|設計資料|技术资料|技術資料|数据|數據|档案|檔案',joined)
    if (not noun or not noun.start()<len(left)<noun.end() or _UNAUTHORED.search(joined) or _UNCERTAIN.search(joined)
        or not re.fullmatch(r'(?:一方|双方|雙方|'+_ROLE+r')不得(?:擅自)?(?:将|將|把)[^，；;。：“「]{2,40}'
                            r'(?:复制|複製|转让|轉讓|披露|用于|用於)[^；;。：“「]{1,60}。',joined)):
        return None
    spans=[{'chunk':chunk['ordinal'],'start':pos,'end':pos+len(part),'paragraph_id':label[1],'text':part}
           for pos,part,label in ((start,left,labels[0]),(end_start,right,labels[2]))]
    return {'group':'confidentiality','mechanism':'information_use','text':joined,'spans':spans}


def _literal_group(text):
    """Only self-contained operative language is eligible to be quoted as a finding."""
    if re.search(r'须|須|应|應|必须|必須',text) and re.search(
        r'(?:另行|另外|单独|單獨|另)(?:共同)?' + _SIGNED + r'[^，；。]{0,16}' + _CONFIDENTIAL + r'(?:协议|協議|合同|条款|條款)',text
    ) and re.search(_ROLE,text):
        return 'confidentiality', 'separate_agreement'
    if re.search(r'(?:一方|双方|雙方|乙方|甲方|受托方|受託方)[^，。；]{0,16}不得[^。；]{0,36}' + _DOCUMENT,text) and re.search(
        r'复制|複製|转让|轉讓|披露|使用|用于|用於',text):
        return 'confidentiality', 'information_use'
    if re.search(r'(?:附件|附表|清单|清單|备忘录|備忘錄|补充协议|補充協議)[^。]{0,18}(?:自|经|經)[^。]{0,28}' +
                 _SIGNED + r'[^。]{0,12}生效',text) and re.search(_ROLE,text):
        return 'term', 'instrument_effect'
    if (_PAYMENT.search(text) and re.search(r'(?:届满|屆滿|期满|期滿|完成|验收|驗收)[^。]{0,25}(?:返还|返還|退还|退還)[^。]{0,6}'+_ROLE,text)
        and re.search(r'由\s*'+_ROLE+'|'+_ROLE+r'(?:须|須|应|應)',text)):
        return 'payment', 'refund'
    if re.search(_ROLE+r'\s*(?:须|須|应|應|必须|必須)[^；。]{0,24}(?:支付|汇入|匯入|划入|劃入)[^。；]{0,30}(?:账户|賬戶|账号|賬號|帐号)',text):
        return 'payment', 'account'
    if (re.search(r'(?:数量|數量|工作量|工程量)[^。；]{0,12}(?:增|减|減|调整|調整|变更|變更)',text)
        and re.search(r'(?:以|按|依)[^。；]{0,32}(?:单价|單價)[^。；]{0,12}(?:为准|為準|结算|結算|计算|計算)',text)
        or re.search(r'(?:费用|費用|价款|價款|价格|價格|报酬|報酬)[^。；]{0,14}(?:依据|依據|以|按)[^。；]{0,16}(?:中标价|中標價|报价|報價|单价|單價)[^。；]{0,12}(?:签约|簽約|结算|結算|计付|計付|为准|為準)',text)):
        return 'price', 'price_basis'
    if (re.search(_ROLE+r'[^。；]{0,18}(?:收到|接到)[^。；]{0,32}'+_PAPER,text)
        and re.search(r'(?:日|天|月)\s*[内內][^。]{0,65}(?:交回|退回|交还|交還|送回|返还|返還)\s*'+_ROLE,text)):
        return 'delivery', 'document_return'
    if (re.search(_ROLE+r'(?:只可|可|有权|有權)要求'+_ROLE+r'[^。]{0,20}(?:支付|缴付|繳付)',text)
        and re.search(r'因'+_ROLE+r'(?:违反|違反|违约|違約)[^。]{0,24}(?:损害赔偿|損害賠償)',text)):
        return 'breach', 'recoverable_damages'
    return None


def _literal_clauses(chunk,in_menu):
    # PDF line labels are soft breaks. A printed page divider, option heading or unterminated sentence
    # cannot be elided to manufacture a quotation. A signed document can enumerate steps across lines.
    text = chunk['text']
    fragments = []
    page = None
    for match in _PART.finditer(text):
        raw = match[0]
        offset = _INDEX.match(raw).end()
        body = raw[offset:].rstrip()
        if not body:
            continue
        if (_ARTICLE.match(body) and not (in_menu and re.match(r'^\d+\.\d+',body))) or _SERVICE_CHAPTER.fullmatch(body):
            in_menu = False
        if _MENU.search(body):
            in_menu = True
        label = re.search(r'\[P(\d+)-L\d+\]',raw[:offset])
        if label:
            page = label[1]
        fragments.append((match.start()+offset, body, in_menu,page))
    result, continuations = [], []
    for i,(start, first, blocked,first_page) in enumerate(fragments):
        prev = fragments[i-1][1] if i else ''
        if blocked or _PAGE_BREAK.match(first) or _SOURCE_TITLE.fullmatch(first) or _SHORT_HEADING.fullmatch(first):
            continue
        if not (_ENUM.match(first) or _ARTICLE.match(first) or (i == 0 and chunk['ordinal']==0) or
                prev.endswith(('。','！','？')) or _SOURCE_TITLE.fullmatch(prev) or _SHORT_HEADING.fullmatch(prev)):
            continue
        if not first.endswith('。') and first_page is not None:
            continuation = _information_continuation(chunk, fragments, i)
            if continuation:
                continuations.append(continuation)
        amount = _AMOUNT_FIELD.match(text,start)
        if amount:
            line_start=text.rfind('\n',0,start)+1
            if not text[line_start:start][_INDEX.match(text[line_start:start]).end():].strip():
                result.append({'group':'price','mechanism':'stated_amount_field','context_only':True,
                               'chunk':chunk['ordinal'],'start':start,'end':amount.end(),'text':amount[0],
                               'qualifier':amount['qualifier'],'amount':amount['amount']})
        parts = []
        for j in range(i,min(i+10,len(fragments))):
            pos, body, blocked,body_page = fragments[j]
            if blocked or body_page!=first_page or _PAGE_BREAK.match(body) or _UNCERTAIN.search(body) or (j>i and (
                _ARTICLE.match(body) or _SHORT_HEADING.fullmatch(body) or _SOURCE_TITLE.fullmatch(body) or
                (_ENUM.match(body) or _SUBITEM.match(body)) and not (_LIST_LEAD.search(first) and _SUBITEM.match(body)))):
                break
            parts.append(body)
            passage=''.join(parts)
            if len(passage)>300:
                break
            if not body.endswith(('。','！','？')):
                continue
            if not body.endswith('。'):
                break
            if j+1<len(fragments) and _EXCEPTION_START.match(fragments[j+1][1]):
                break
            qualifier=_QUALIFIER.search(passage)
            if qualifier:
                assertion = passage[:qualifier.start()]
                if (qualifier['noun'] not in assertion or not re.search(
                    _ROLE+r'\s*(?:应|應|须|須)[^。；]{0,6}(?:承认|承認|确认|確認|认可|認可)',assertion
                )):
                    qualifier=None
            classification=('acceptance','stated_qualifier') if qualifier else _literal_group(passage)
            if classification and not _UNAUTHORED.search(passage):
                # Numeric headings, table labels and standalone lists before the statement are not evidence.
                if any(_PAGE_BREAK.match(s) or '|' in s for s in parts):
                    break
                if not any(r['start']<=start and r['end']>=pos+len(body) for r in result):
                    group, mechanism=classification
                    result.append({'chunk':chunk['ordinal'],'start':start,'end':pos+len(body),'text':passage,
                                   'group':group,'mechanism':mechanism,
                                   **({'context_only':True,'qualifier':qualifier['qualifier']} if qualifier else {})})
            break
    if len(result)>6:
        first_of_kind={}
        for i,row in enumerate(result):
            first_of_kind.setdefault(row['mechanism'],i)
        chosen=list(first_of_kind.values())[:6]
        chosen+= [i for i in range(len(result)) if i not in chosen][:6-len(chosen)]
        result=[result[i] for i in sorted(chosen)]
    return result+_service_levels(chunk,fragments),continuations,in_menu


def obligation_review(chunks, located=(), *, draft_context=()):
    """Return bounded reading cues; matched offsets refer only to the grounding call's single chunk."""
    candidates = []
    omitted = 0
    heading = ''
    for chunk in chunks:
        text = chunk['text']
        compound = []
        effects = []
        parts = []
        start = end = 0
        previous = None

        def finish():
            nonlocal previous
            if not parts:
                return
            passage = ''.join(parts)
            parts.clear()
            old_passage = previous
            previous = (start, end, passage)
            source_start = start
            body = _ENUM.sub('', passage, count=1)
            subject = _SUBJECT.match(body)
            action = body[subject.end():].lstrip() if subject else body
            is_compound = bool((subject or heading) and (_DUTY.match(action) or _ACTION.match(action)) and _COMPOUND.search(body))
            kind = None
            effect = None
            if not _UNCERTAIN.search(body):
                if _RECEIVED.match(body) and _PAYMENT.search(body) and _MONEY.search(body):
                    kind = 'acknowledged_payment'
                elif _RECEIVED.match(body) and _QUANTITY.search(body):
                    kind = 'acknowledged_delivery'
                elif _RIGHT.search(body) and not re.search(r'尚未|有待|另[行作]协商|另[行作]協商|可否',body):
                    # The next piece may contain a condition on the grant, even after a comma or semicolon.
                    # Only a complete sentence in this piece can be handed to the draft reconciler.
                    if not passage.endswith(('。','！','？')):
                        return
                    kind = 'continuing_right'
                    if body.startswith(('換言之','换言之','也就是说','也就是說')) and old_passage:
                        prior_start,prior_end,prior_text = old_passage
                        gap = text[prior_end:start]
                        if not ''.join(_INDEX.sub('',line) for line in gap.splitlines()).strip() and len(prior_text)+len(passage)<=300:
                            source_start, passage = prior_start, prior_text + passage
                elif passage.endswith(('。','！','？')):
                    trigger = _TRIGGER.search(body)
                    effect = trigger and _EFFECT.search(body,trigger.end(),trigger.end()+72)
                    if effect:
                        kind = 'conditional_effect'
                        if re.search(r'不得(?:擅自)?[挪移]作他用', body):
                            if not old_passage or _ENUM.match(passage):
                                return
                            prior_start, prior_end, prior_text = old_passage
                            gap = text[prior_end:start]
                            if (not prior_text.endswith('。') or len(prior_text)+len(passage)>300 or
                                ''.join(_INDEX.sub('',line) for line in gap.splitlines()).strip()):
                                return
                            source_start, passage = prior_start, prior_text + passage
            if not (kind or is_compound) or any(
                row.get('status') == 'matched' and row['start'] <= source_start and end <= row['end'] for row in located
            ):
                return
            candidate = {'chunk': chunk['ordinal'], 'start': source_start, 'end': end,
                         'text': passage[:300]}
            if kind:
                candidate['kind'] = kind
            if heading:
                candidate['heading'] = heading
            if len(passage) > 300:
                candidate['truncated'] = True
            mechanism = effect.lastgroup if effect else kind or 'compound'
            (compound if is_compound else effects).append((mechanism, candidate))

        for match in _PART.finditer(text):
            raw = match[0]
            prefix = _INDEX.match(raw).end()
            fragment = raw[prefix:].rstrip()
            if not fragment:
                continue
            enumerator = _ENUM.match(fragment)
            body = fragment[enumerator.end():] if enumerator else fragment
            if _HEADING.fullmatch(body):
                finish()
                heading = fragment
                continue
            if _SOURCE_TITLE.fullmatch(fragment):
                finish()
                heading = ''
                continue
            if len(parts)==1 and _RECEIVED.match(parts[0]) and _PAYMENT.search(parts[0]):
                if _MONEY.fullmatch(fragment.rstrip('。')):
                    end = match.start() + prefix + len(fragment)
                    parts.append(fragment)
                    finish()
                    continue
                finish()
            if _RECEIVED.match(body) and (_QUANTITY.search(body) or _PAYMENT.search(body)):
                # Signed acknowledgements are often standalone fields immediately above the signature box.
                finish()
                start = match.start() + prefix
                end = start + len(fragment)
                parts.append(fragment)
                if _QUANTITY.search(body) or _MONEY.search(body):
                    finish()
                continue
            if enumerator or fragment.startswith(('□', '☐')):
                finish()
                if fragment.startswith(('第', '□', '☐')) or not body.strip('：:'):
                    heading = ''
            if not parts:
                start = match.start() + prefix
            end = match.start() + prefix + len(fragment)
            parts.append(fragment)
            if fragment.endswith(('。', '！', '？')):
                finish()
        finish()
        pool = compound + effects
        if len(pool) > 6:
            # Preview independent effects before examples of the same effect consume the whole allowance.
            counts, order = {}, []
            for index, (mechanism, _) in enumerate(pool):
                seen = counts.get(mechanism, 0)
                counts[mechanism] = seen + 1
                order.append((seen, index))
            chosen = sorted(i for _, i in sorted(order)[:6])
            candidates.extend(pool[i][1] for i in chosen)
        else:
            candidates.extend(row for _, row in pool)
        omitted += max(0, len(pool) - 6)
    literal, continuations, menu, last = [], [], False, None
    for chunk in chunks:
        if chunk['ordinal'] != 0 and (last is None or chunk['ordinal']!=last+1):
            menu=True  # An isolated continuation can still be inside a menu from the unread preceding piece.
        rows, pairs, menu=_literal_clauses(chunk,menu)
        literal.extend(rows)
        continuations.extend(pairs)
        last=chunk['ordinal']
    from contract_draft_checks import draft_checks
    checks = [] if located or not chunks else draft_checks([*draft_context, *chunks], since=chunks[0]['ordinal'])
    return {
        **({'draft_checks': checks} if checks else {}),
        **({'literal_clauses':literal} if literal else {}),
        **({'literal_continuations':continuations} if continuations else {}),
        'candidates': candidates, 'omitted_in_preview': omitted,
        'instruction': '这是当前片段中的多步履约、条件及后果、权利或已确认的收讫线索。对照首稿逐项核对。'
                       '摘要不得作引文；回到所示片段摘录原句。仍须检查其余条款、选项和例外；遵守用户指定的输出范围。'
                       + ('以draft_checks所列标题和完整原句核对首稿，分别说明未勾选的选项与原文明示的义务。' if checks else ''),
    }
