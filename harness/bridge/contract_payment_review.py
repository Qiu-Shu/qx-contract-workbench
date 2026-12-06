"""Compare written payment rates in previously verified passages, without deciding which rate governs."""
from decimal import Decimal
import re
from unicodedata import normalize


ITEM = r'预付款|预付货款|首付款|进度款|尾款|质保金|履约保证金|定金'
BASE = r'(?:(?:含税|不含税|税前|税后)(?:合同)?总价|合同(?:含税|不含税)总价|合同总金额|合同总价款?|总价|结算价款?|货款总额|工程总价|设备总价|该批货款|本期价款)'
NUMBER = r'(?<![\d.])\d{1,3}(?:\.\d{1,6})?'
RATES = re.compile(r'(?P<number>'+NUMBER+r')\s*%')
ITEMS = re.compile(ITEM)
BASES = re.compile(BASE)
HEADING = re.compile(r'^\s*(?:(?:第[一二三四五六七八九十百\d]+条|附件[一二三四五六七八九十百\d]+)\s*[、:：]?\s*)+')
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
FIXED = re.compile(r'(?:(?P<payer>甲方|乙方|买方|卖方|采购方|发包人|承包人)(?:应当|应|须)?(?:支付)?)?'
                   r'(?P<same>同一笔|同一|该笔|同笔|前述|上述)?(?P<phase>第[一二三四五六七八九十\d]{1,3}期|首期)?(?P<item>'+ITEM+r')(?:的?金额|的?比例)?\s*'
                   r'(?:应当|应|须)?(?:按|按照|以|为|占|相当于)\s*(?P<basis>'+BASE+r')(?:的)?\s*'
                   r'(?P<rate>'+NUMBER+r')\s*%\s*(?:支付|计付|计算|执行|结算|缴纳)?')
SENTENCES = re.compile(r'[^。；;！？!?\r\n]+[。；;！？!?]?')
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
    """Only headings, whitespace or a same-item payment-time sentence may intervene."""
    if len(gap)>500:
        return False
    for span in SENTENCES.finditer(gap):
        text=HEADING.sub('',normalize('NFKC',span[0]).strip()).strip('。;!? \t')
        if text and not re.fullmatch(r'(?:签约|交付|验收|发货|交货)(?:之|以)?(?:前|后)(?:应当|应|须)?支付(?:该笔|同一笔)?'+re.escape(item),text):
            return False
    return True


def payment_review(result, start, page_filter):
    terms = []
    chunks = {}
    conflicts = []
    pending = []
    for index, chunk in enumerate(result['chunks'],start):
        if not chunk.get('read_id'):
            continue
        chunks[index] = chunk['text']
        for line in SENTENCES.finditer(chunk['text']):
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
            rates=list(RATES.finditer(text))
            if not rates:
                continue
            fixed=FIXED.fullmatch(text)
            bases=BASES.findall(text)
            offset=line.start()+len(line[0])-len(line[0].lstrip())
            ref={'case_id':result['case_id'],'path':result['path'],'sha256':result['sha256'],
                 'version':result['material_version'],'revision_mode':result.get('revision_mode'),
                 'read_id':chunk['read_id'],'ordinal':chunk['ordinal'],'page':chunk['page'],'location':chunk['location'],
                 'start':offset,'end':offset+len(quote),'quote':quote,'index':index if page_filter is None else None}
            for rate in rates:
                if len(terms)==LIMIT:
                    return {'schema':1,'terms':terms,'conflicts':conflicts,'pending':pending,'truncated':True}
                percent=Decimal(rate['number'])
                comparable=bool(fixed and 0<=percent<=100 and (amount is None or amount['value'] is not None))
                term={'item':item,'basis':basis_name(fixed['basis'] if fixed else bases[-1] if bases else ''),
                      'percent':format(percent.normalize(),'f'),'comparison':'fixed' if comparable else 'qualified',
                      'explicit_same':bool(fixed and fixed['same']),'payer':(fixed['payer'] or '') if fixed else '',
                      'phase':(fixed['phase'] or '') if fixed else '',
                      'contract_label':subject,'basis_amount':amount,
                      'qualifier':'' if comparable else '条件、基数或比例口径待核','source':ref}
                if comparable and (term['explicit_same'] or term['phase']) and terms:
                    previous=terms[-1]
                    old=previous['source']
                    same_terms=all(previous[k]==term[k] for k in ('item','basis','payer','phase','comparison'))
                    # On filtered reads, compare inside one returned chunk only.
                    distance=index-old['index'] if old['index'] is not None else 0 if old['read_id']==ref['read_id'] else -1
                    same_document_subject=not subject or subject==previous['contract_label']
                    if same_terms and same_document_subject and previous['percent']!=term['percent'] and 0<=distance<=1:
                        gap=chunk['text'][old['end']:offset] if not distance else chunks[index-1][old['end']:]+'\n'+chunk['text'][:offset]
                        if connected(gap,item):
                            pair = {'left': len(terms)-1, 'right': len(terms)}
                            if same_amount(previous['basis_amount'], amount):
                                conflicts.append({**pair, 'status': 'different_rates_for_same_payment'})
                            else:
                                pending.append({**pair, 'status': 'declared_amount_or_currency_requires_review'})
                terms.append(term)
    return {'schema':1,'terms':terms,'conflicts':conflicts,'pending':pending,'truncated':False} if terms else None

