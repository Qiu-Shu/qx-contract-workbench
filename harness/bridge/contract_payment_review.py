"""Compare written payment rates in previously verified passages, without deciding which rate governs."""
from decimal import Decimal
from pathlib import Path
import re
from unicodedata import normalize


ITEM = r'预付款|预付货款|首付款|进度款|尾款|质保金|履约保证金|定金'
BASE = r'(?:(?:含税|不含税|税前|税后)(?:合同)?总价|合同(?:含税|不含税)总价|合同总金额|合同总价款?|总价|结算价款?|货款总额|工程总价|设备总价|该批货款|本期价款)'
NUMBER = r'(?<![\d.])\d{1,3}(?:\.\d{1,6})?'
RATES = re.compile(r'(?P<number>'+NUMBER+r')\s*%')
ITEMS = re.compile(ITEM)
BASES = re.compile(BASE)
HEADING = re.compile(r'^\s*(?:(?:第[一二三四五六七八九十百\d]+[条段]|附件[一二三四五六七八九十百\d]*)\s*[、:：]?\s*)+')
TOTAL = re.compile(r'^(?P<contract>[\u4e00-\u9fff]{0,12})合同总(?:价款?|金额)\s*(?:为|共计|计)?\s*'
                   r'(?P<literal>[^%]{1,80}?)\s*,(?!\d)\s*')
CURRENCIES = {
    '人民币': 'CNY', '人民币元': 'CNY', 'RMB': 'CNY', 'CNY': 'CNY',
    '美元': 'USD', 'USD': 'USD', '欧元': 'EUR', 'EUR': 'EUR', '英镑': 'GBP', 'GBP': 'GBP',
    '港元': 'HKD', '港币': 'HKD', 'HKD': 'HKD', '日元': 'JPY', 'JPY': 'JPY', '元': '元',
}
SCALES = {'': 0, '千': 3, '万': 4, '百万': 6, '千万': 7, '亿': 8}
MONEY = re.compile(r'(?P<prefix>[A-Z]{3}|人民币|美元|欧元|英镑|港元|港币|日元)?\s*'
                   r'(?P<amount>(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?P<scale>百万|千万|千|万|亿)?\s*'
                   r'(?P<suffix>[A-Z]{3}|人民币元?|美元|欧元|英镑|港元|港币|日元|元)?', re.ASCII | re.IGNORECASE)
PAYMENT = re.compile(r'(?:(?P<payer>甲方|乙方|买方|卖方|采购方|发包人|承包人)(?:应当|应|须)?(?:支付)?)?'
                     r'(?P<same>同一笔|同一|该笔|同笔|前述|上述)?(?P<phase>第[一二三四五六七八九十\d]{1,3}期|首期)?(?P<item>'+ITEM+r')')
FIXED = re.compile(PAYMENT.pattern + r'(?:的?金额|的?比例)?\s*'
                   r'(?:应当|应|须)?(?:按|按照|以|为|占|相当于)\s*(?P<basis>'+BASE+r')(?:的)?\s*'
                   r'(?P<rate>'+NUMBER+r')\s*%\s*(?:支付|计付|计算|执行|结算|缴纳)?')
SENTENCES = re.compile(r'[^。；;！？!?\r\n]+[。；;！？!?]?')
SHORT_RATE = re.compile(r'(?:'+ITEM+r')(?:的?比例)?\s*(?:为|占|:)?\s*'+NUMBER+r'\s*%\s*(?:支付)?[。;]?')
ORDER_ID = re.compile(r'(订单|合同)(?:编)?号\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9_/-]{0,63})(?![A-Za-z0-9_/-])')
ATTACHMENT = re.compile(r'(.+?)[-_— ]+(附件[一二三四五六七八九十百\d]+)')
LIMIT = 40


def basis_name(value):
    return '合同总价' if value in ('合同总金额','合同总价款','合同总价','总价') else value


def declared_amount(literal):
    """Keep ambiguous or unsupported denominations as unresolved source declarations."""
    result = {'literal': literal, 'currency': None, 'value': None}
    match = MONEY.fullmatch(literal)
    if not match:
        return result
    prefix, suffix = [CURRENCIES.get((match[key] or '').upper()) for key in ('prefix', 'suffix')]
    if (match['prefix'] and not prefix) or (match['suffix'] and not suffix):
        return result
    if prefix and suffix and prefix != suffix and (prefix, suffix) != ('CNY', '元'):
        return result
    amount = match['amount'].replace(',', '')
    currency = prefix or suffix
    if currency and len(amount.replace('.', '')) <= 24:
        normalized = Decimal(amount).scaleb(SCALES[match['scale'] or ''])
        result.update(currency=currency, value=format(normalized.normalize(), 'f'))
    return result


def same_amount(left, right):
    if right is None:
        return True  # The later same-item clause can refer back to the earlier declared total.
    return left is not None and left['currency'] == right['currency'] and left['value'] == right['value']


def connected(gap, item):
    """A separate balance deadline does not change the scope of an advance."""
    if len(gap)>500:
        return False
    for span in SENTENCES.finditer(gap):
        text=HEADING.sub('',normalize('NFKC',span[0]).strip()).strip('。;!? \t')
        if not text:
            continue
        timing = re.fullmatch(r'(?:签约|交付|验收|发货|交货)(?:之|以)?(?:前|后)(?:应当|应|须)?支付(?:该笔|同一笔)?(.+)', text)
        if not timing or not (timing[1] == item or
                              item in ('预付款', '预付货款', '首付款') and timing[1] in ('余款', '尾款')):
            return False
    return True


def payment_terms(chunk_text):
    for line in SENTENCES.finditer(chunk_text):
        quote=line[0].strip()
        text=HEADING.sub('',normalize('NFKC',quote)).strip('。;!? \t')
        declaration=TOTAL.match(text)
        subject=''
        amount = None
        if declaration and not re.search(r'若|如|当|另|除|不|未|高于|低于|超过|不足|至少|至多',declaration['contract']):
            subject=declaration['contract'].strip()
            amount = declared_amount(declaration['literal'].strip())
            text=text[declaration.end():]
        items=set(ITEMS.findall(text))
        if len(items)!=1:
            continue
        item=items.pop()
        fixed=FIXED.fullmatch(text)
        payment = fixed or PAYMENT.search(text)
        bases=BASES.findall(text)
        offset=line.start()+len(line[0])-len(line[0].lstrip())
        for rate in RATES.finditer(text):
            percent=Decimal(rate['number'])
            comparable=bool(fixed and 0<=percent<=100 and (amount is None or amount['value'] is not None))
            yield offset, quote, {
                'item':item,'basis':basis_name(fixed['basis'] if fixed else bases[-1] if bases else ''),
                'percent':format(percent.normalize(),'f'),'comparison':'fixed' if comparable else 'qualified',
                'explicit_same':bool(payment['same']),'payer':payment['payer'] or '',
                'phase':payment['phase'] or '',
                'contract_label':subject,'basis_amount':amount,
                'qualifier':'' if comparable else '条件、基数或比例口径待核'}


def compatible_payment(left, right):
    return (all(left[k]==right[k] for k in ('item','payer','phase'))
            and (not left['basis'] or not right['basis'] or left['basis'] == right['basis'])
            and (not right['contract_label'] or left['contract_label']==right['contract_label']))


def same_payment(left, right):
    return left['comparison'] == right['comparison'] == 'fixed' and compatible_payment(left, right)


def payment_scope(term):
    """Exclude ranges, mixed bases and different payment stages from tentative comparisons."""
    quote = term.get('quote') or term['source']['quote']
    text = HEADING.sub('', normalize('NFKC', quote))
    if len(RATES.findall(text)) != 1 or len(BASES.findall(text)) > 1:
        return None
    item = PAYMENT.search(text)
    timing = re.findall(r'[\u4e00-\u9fff]{1,4}[前后时]|[零一二三四五六七八九十百\d]+(?:个?工作)?[年月周日天时]',
                        text[item.end():])
    return text[:item.start()], timing


def pair_status(left, right):
    if (not (right['explicit_same'] or right['phase']) or left['percent'] == right['percent']
            or not compatible_payment(left, right)):
        return
    if same_payment(left, right):
        return ('different_rates_for_same_payment' if same_amount(left['basis_amount'], right['basis_amount'])
                else 'declared_amount_or_currency_requires_review')
    scope = payment_scope(left)
    if (right['explicit_same'] and scope is not None and scope == payment_scope(right)
            and same_amount(left['basis_amount'], right['basis_amount'])):
        return 'payment_conditions_or_basis_require_review'


def passage_gap(db, right, left=None):
    """Check intervening paragraphs, or the introduction of a separate attachment."""
    first = left['ref']['chunk'] if left else -1
    last = right['ref']['chunk']
    if first == last:
        return left['text'][left['end']:right['offset']]
    if last - first > 500:
        return
    mode = right['ref'].get('revision_mode')
    table = 'legal_word_revision_chunks' if mode else 'legal_material_chunks'
    condition = ' AND revision_mode=?' if mode else ''
    args = (right['ref']['link_id'], first, last) + ((mode,) if mode else ())
    rows = db.execute(f'SELECT substr(text,1,501) FROM {table} WHERE link_id=? AND ordinal>? AND ordinal<?'
                      + condition + ' ORDER BY ordinal', args)
    head = left['text'][left['end']:] if left else ''
    parts = [head, *(r[0] for r in rows), right['text'][:right['offset']]]
    gap = '\n'.join(parts)
    if len(parts) == last - first + 1 and len(gap) <= 500:
        return gap


def neutral_gap(gap):
    # A separately headed appendix can follow neutral delivery or signature paragraphs.
    return (len(gap) <= 500 and not (ITEMS.search(gap) or BASES.search(gap) or re.search(
                r'[%％]|支付|付款|(?:另|其他|不同|独立|第[二三四五\d])[^。；\n]{0,12}(?:合同|订单|协议)|'
                r'(?:合同|订单|协议)(?:[甲乙丙丁\d]|编号)', gap)))


def attachment_parent(db, groups, path, mode, right):
    """Consider only already cited, version-checked sources, and never resolve an ambiguous parent."""
    prefix = passage_gap(db, right)
    if prefix is None or not neutral_gap(ORDER_ID.sub('', prefix)):
        return None, False
    ids = set(ORDER_ID.findall(prefix))
    name = ATTACHMENT.fullmatch(path.stem)
    heading = right['quote'].startswith('附件')
    if name and heading and not re.match(name[2] + r'[\s：:、]', right['quote']):
        return None, False
    if len(ids) > 1 or not (ids or heading or '附件' in prefix or '附件' in path.stem):
        return None, False
    confirmed, possible = [], []
    for (other, view), positions in groups.items():
        if other == path or view != mode or other.parent != path.parent or ATTACHMENT.fullmatch(other.stem):
            continue
        for left in positions.values():
            if not compatible_payment(left, right) or left['explicit_same']:
                continue
            header = passage_gap(db, left)
            if header is None:
                continue
            parent_ids = set(ORDER_ID.findall(header))
            if len(parent_ids) > 1 or (ids and parent_ids and ids != parent_ids):
                continue
            if ids and ids == parent_ids:
                confirmed.append(left)
            elif name:
                if other.stem == name[1]:
                    (confirmed if heading else possible).append(left)
            else:
                possible.append(left)
    candidates = confirmed or possible
    return (candidates[0], bool(confirmed)) if len(candidates) == 1 else (None, False)


def short_rate(quote):
    return SHORT_RATE.fullmatch(HEADING.sub('', normalize('NFKC', quote)))


def conditional_clause(quote):
    """Compare an otherwise unchanged sentence only, never infer equivalence between conditions."""
    text = HEADING.sub('', normalize('NFKC', quote)).strip('。;!? \t')
    if len(RATES.findall(text)) == 1 and not re.search(r'建议|修改方案|拟改为', text):
        return RATES.sub('%', text)


def saved_payment_warnings(db, content, matches):
    """Compare cited sentences in source order, even when read in separate batches."""
    groups = {}
    for number, ref, text in matches:
        if not text:
            continue
        group = groups.setdefault((Path(ref['path']), ref.get('revision_mode')), {})
        for offset, quote, term in payment_terms(text):
            start, end = max(offset, ref['start']), min(offset + len(quote), ref['end'])
            if start >= end or not RATES.search(normalize('NFKC', text[start:end])):
                continue
            term.update(number=number, ref=ref, quote=quote, text=text, offset=offset, end=offset+len(quote))
            group.setdefault((ref['chunk'], offset), term)
    terms = []
    for (path, mode), positions in groups.items():
        group = [positions[k] for k in sorted(positions)]
        terms.extend(group)
        for index, right in enumerate(group):
            if not (right['explicit_same'] or index and right['phase']):
                continue
            linked = True
            if index:
                left = group[index-1]
                gap = passage_gap(db, right, left)
                if gap is None or not (connected(gap, right['item'])
                                       or right['quote'].startswith('附件') and neutral_gap(gap)):
                    continue
            else:
                left, linked = attachment_parent(db, groups, path, mode, right)
            status = pair_status(left, right) if left else None
            if not status:
                continue
            topic = f"引文{left['number']}与引文{right['number']}的{right['item']}"
            rates = f"比例分别为{left['percent']}%和{right['percent']}%"
            if linked and status == 'different_rates_for_same_payment':
                yield f"{topic}均按{right['basis']}计算，{rates}，适用比例待核。"
            else:
                issue = '计算基数' if not (left['basis'] and right['basis']) else '付款条件'
                if status == 'declared_amount_or_currency_requires_review':
                    issue = '所列总价金额或币种'
                if not linked:
                    issue = '附件归属和' + issue
                yield f"{topic}{rates}，{issue}待核，请确认是否为同一笔款项。"

    if terms:
        yield from body_payment_warnings(content, terms)


def body_payment_warnings(content, terms):
    """A reused claim may still match its quote after the opinion changes."""
    # Treat inline original-text labels like their own line in this comparison only.
    content = re.sub(r'(?m)^[ \t]*(?:\*\*)?原文(?:约定)?(?:\*\*)?[ \t]*[：:](?:\*\*)?[ \t]*', '原文：\n', content)
    proposed = False
    previous = 0
    for offset, quote, body in payment_terms(content):
        for heading in re.finditer(r'(?m)^[^。\r\n：:]{1,24}[：:]', content[previous:offset]):
            proposed = bool(re.search(r'建议|修改方案|拟改为', heading[0]))
        previous = offset
        if proposed:
            continue
        sources = [t for t in terms if t['item'] == body['item']]
        if short_rate(quote):
            rates = {t['percent'] for t in sources if t['comparison'] == 'fixed' or short_rate(t['quote'])}
            basis = ''
        elif body['comparison'] == 'fixed':
            if (len(sources) == 1 and short_rate(sources[0]['quote']) and compatible_payment(sources[0], body)):
                yield (f"意见中的{body['item']}按{body['basis']}计算为{body['percent']}%，"
                       f"引文{sources[0]['number']}仅列{sources[0]['percent']}%，计算基数待核。")
                continue
            rates = {t['percent'] for t in sources if same_payment(t, body) and same_amount(t['basis_amount'], body['basis_amount'])}
            basis = f"按{body['basis']}计算"
        else:
            clause = conditional_clause(quote)
            rates = {t['percent'] for t in sources if clause and conditional_clause(t['quote']) == clause}
            basis = '在该条件下'
        if rates and body['percent'] not in rates:
            written = '、'.join(rate+'%' for rate in sorted(rates))
            yield (f"意见中的{body['item']}{basis}为{body['percent']}%，"
                   f"已定位原文为{written}，请核对原约定与修改建议。")


def payment_review(result, start, page_filter):
    terms = []
    chunks = {}
    conflicts = []
    pending = []
    for index, chunk in enumerate(result['chunks'],start):
        if not chunk.get('read_id'):
            continue
        chunks[index] = chunk['text']
        for offset, quote, term in payment_terms(chunk['text']):
            if len(terms)==LIMIT:
                return {'schema':1,'terms':terms,'conflicts':conflicts,'pending':pending,'truncated':True}
            ref={'case_id':result['case_id'],'path':result['path'],'sha256':result['sha256'],
                 'version':result['material_version'],'revision_mode':result.get('revision_mode'),
                 'read_id':chunk['read_id'],'ordinal':chunk['ordinal'],'page':chunk['page'],'location':chunk['location'],
                 'start':offset,'end':offset+len(quote),'quote':quote,'index':index if page_filter is None else None}
            term['source']=ref
            status = pair_status(terms[-1], term) if terms else None
            if status:
                previous=terms[-1]
                old=previous['source']
                # On filtered reads, compare inside one returned chunk only.
                distance=index-old['index'] if old['index'] is not None else 0 if old['read_id']==ref['read_id'] else -1
                if 0<=distance<=1:
                    gap=chunk['text'][old['end']:offset] if not distance else chunks[index-1][old['end']:]+'\n'+chunk['text'][:offset]
                    if connected(gap,term['item']):
                        target = conflicts if status == 'different_rates_for_same_payment' else pending
                        target.append({'left': len(terms)-1, 'right': len(terms), 'status': status})
            terms.append(term)
    return {'schema':1,'terms':terms,'conflicts':conflicts,'pending':pending,'truncated':False} if terms else None

