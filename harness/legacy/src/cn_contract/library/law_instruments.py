"""Identify independently titled texts and attachments inside a public-law source file."""
import re
from bisect import bisect_left
from functools import lru_cache

SUFFIX = re.compile(r'(?:法典|法|条例|规定|办法|规程|规则|细则|解释|决定|决议|通知|批复|方案|意见|公告|议案|公约|章程|报告|说明|示范文本|草案|附件|请示|答复|复函|安排|程序|协议|协定)(?:\([一二三四五六七八九十0-9]+\))?$')
TRIAL_EDITION = re.compile(r'\((?:试行|暂行)\)$')
ATTACH = re.compile(r'^附\s*(?:件|录)?\s*([一二三四五六七八九十0-9]*)\s*(?:[:：]\s*(.*))?$')
ADOPT = re.compile(r'^\(?\d{4}年')
DRAFT = re.compile(r'^\(?草\s*案(?:修订稿|修改稿|初稿)?\)?$')
SUPPORT = re.compile(r'(?:关于《[^。；]{1,190}草案[^。；]{0,30}》.{0,22}(?:说明|报告)|.{0,75}审议(?:结果|意见|情况)的报告)$')
PUBLICATION = re.compile(r'^法(?:释|发)[〔\[(]\d{4}[〕\])]\s*\d+\s*号$')
ISSUER = re.compile(r'(?:人民法院|人民检察院|人民代表大会|常务委员会|人民政府|司法部|国务院)$')
BAD = re.compile(r'[。；：:!?！?]|^第[〇零一二三四五六七八九十百千万0-9]+[编章节条款项]|^\(?[0-9一二三四五六七八九十]+[)．.、]|^[(（]|^目\s*录$')
NUMDATE = re.compile(r'^(?:\d{4}|[二一][〇零○一二三四五六七八九]{3})年')
_ANNEX_MARK = re.compile(r'^(?:【\s*附(?:录|件|表|图)\s*】|'
                        r'附\s*(?:件|录|表|图)\s*[一二三四五六七八九十0-9]*(?=\s|:|!|$)|'
                        r'附(?=:|$))')
_CAPTION = re.compile(r'^[^。；:!?|]{2,75}(?:税率表|税额表|示意图|范围图|界线图|标志式样)'
                      r'(?:[一二三四五六七八九十0-9]+)?(?:\([^()]{1,24}\))?$')
_TERMINAL_CLAUSE = re.compile(r'施行|实施|废止|生效|发布执行|公布之日')
_TABLE_INTRO = re.compile(r'如下[:：]?\s*$|(?:下表|下图)(?:所示)?[:：]?\s*$|[:：]\s*$')
_ITEM_NUMBER = re.compile(r'(?:附\s*(?:件|录|表|图)|税率表|税额表)\s*([一二三四五六七八九十0-9]+)')


def _terminal_candidates(original, rows):
    """Yield independent captions and publication material, before testing article position."""
    for i, (at, plain, _) in enumerate(rows):
        marker = _ANNEX_MARK.match(plain) if plain.startswith(('附','【')) else None
        number, closing_required = None, True
        if marker:
            number_match = _ITEM_NUMBER.search(plain)
            number = number_match[1] if number_match else None
            category, inline = marker[0].strip('【】 '), plain[marker.end():].strip(' :')
            title = category or '附件'
            if inline and not inline.startswith(('!', '1.', '1、')) and len(inline) <= 95 and '。' not in inline:
                title = inline
                k = i
                while k+1 < min(i+4,len(rows)) and original[rows[k][0]:rows[k+1][0]].rstrip().endswith('\\'):
                    k += 1
                    if (title.endswith(('(略)', '(从略)')) or _ANNEX_MARK.match(rows[k][1])
                            or not _piece(rows[k][1]) or len(title) + len(rows[k][1]) > 130):
                        break
                    title += rows[k][1]
                title = title.split('(注:', 1)[0]
            elif not inline and i+1 < len(rows):
                following = rows[i+1][1]
                if _piece(following) and len(following) <= 60:
                    title = following
            closing_required = False
        elif len(plain)<=106 and _CAPTION.fullmatch(plain):
            following = original[rows[i+1][0]:rows[i+1][0]+180].lstrip(' >\t#*') if i+1<len(rows) else ''
            if not following.startswith(('!','附图','附表','+','|','---')):
                continue
            title = plain
            number_match = _ITEM_NUMBER.search(plain)
            number = number_match[1] if number_match else None
        elif '!' in plain:
            line_end = original.find('\n',at)
            line = original[at:line_end if line_end>=0 else len(original)]
            if not line.lstrip(' >\t#*').startswith('!['):
                image = re.search(r'(?<=。)!\[[^\]]*\]\([^)]+\)(?:\{[^}]*\})?\s*$',line)
                if not image:
                    continue
                at += image.start()
            title = '文末附图'
        elif plain.startswith(('主送:', '抄送:')):
            if i and re.fullmatch(r'[+|:=\s-]+',rows[i-1][1]):
                at = rows[i-1][0]
            title = '公文分送信息'
        elif plain.startswith('^') and re.match(r'\[\^[^\]]+\]:',original[at:at+60].lstrip()):
            title = '原文编校注'
        elif '关于《' in plain and len(plain)<105:
            title = ''
            for k in range(i,min(i+4,len(rows))):
                title += ''.join(rows[k][1].split())
                if re.fullmatch(r'[^。；:]{0,38}关于《[^。；:]{2,130}》(?:的)?(?:起草|修改|立法)?说明',title):
                    break
            else:
                continue
        else:
            continue
        yield i, at, title, number, closing_required


def _terminal_material(original, rows, starts):
    """A terminal schedule starts after the last provision of its own source span."""
    from .law_sections import _mostly_quoted, _v3_boundaries
    possible = list(_terminal_candidates(original, rows))
    if not possible:
        return
    lines = original.splitlines(keepends=True)
    own = [at for at, _, role in _v3_boundaries(lines, _mostly_quoted(lines)) if role == 'article_candidate']
    spans = sorted({0, *starts, len(original)})
    found = {}
    for i, at, title, number, closing_required in possible:
        j = bisect_left(spans, at) - 1
        if j < 0 or at in starts:
            continue
        begin, end = spans[j:j+2]
        if starts.get(begin, ('','instrument'))[1] == 'support':
            continue
        last = bisect_left(own, end) - 1
        if last < 0 or not begin <= own[last] < at:
            continue
        if j in found and (not number or not found[j] or found[j] == number):
            continue
        before = original[own[last]:at].strip()
        if not before or _TABLE_INTRO.search(before) or closing_required and not _TERMINAL_CLAUSE.search(before):
            continue
        if starts.get(end, ('',''))[1] == 'support':
            following = i + 1
            while following < len(rows) and rows[following][0] < end and _ANNEX_MARK.match(rows[following][1]):
                following += 1
            if following < len(rows) and rows[following][0] == end:
                title, number = '附件目录', None
        starts[at] = (title, 'support')
        found[j] = number


def _piece(line):
    return 0 < len(line) <= 115 and re.search(r'[\u3400-\u9fff]',line) and not (BAD.search(line) or NUMDATE.match(line) or ATTACH.fullmatch(line)
        or line.startswith(('+','--','!','|')) or re.search(r'[={}<>〔〕]|\d号$|图案$', line))

def _join(rows, a, b):
    return ''.join(''.join(row[1].split()) for row in rows[a:b])

def _end_title(rows, end):
    """Walk backwards from a promulgation/date line, joining title wraps and author names."""
    last = rows[end-1][1] if end else ''
    if not _piece(last) or not SUFFIX.search(''.join(last.split())): return None
    a=end-1
    while a>0 and end-a<6 and _piece(rows[a-1][1]):
        previous=rows[a-1][1]; current=rows[a][1]
        if (re.match(r'^(?:全国人民代表大会|最高人民|国务院|中华人民共和国)',current)
                and not ISSUER.search(previous) and previous.count('《')<=previous.count('》')):break
        if previous in ('会议','通过','批准','公布','发布','修订','修正','施行','制定','执行'): break
        a-=1
    name=_join(rows,a,end)
    if len(name)<4 or len(name)>200:return None
    return a,name

def _forward_title(rows,start, *, attachment=False):
    candidate=None
    for end in range(start,min(start+9,len(rows))):
        line=rows[end][1]
        if not _piece(line):break
        name=_join(rows,start,end+1)
        if len(name)>200:break
        ending = ''.join(line.split())
        if attachment:
            ending = TRIAL_EDITION.sub('',ending)
        if SUFFIX.search(ending) and name.count('《') == name.count('》') and len(name)>=4:
            candidate=name
            if (end+1==len(rows) or not _piece(rows[end+1][1])
                    or ISSUER.search(rows[end+1][1])):break
    return candidate

def _role(name):
    name = TRIAL_EDITION.sub('', name)
    if re.search(r'草案(?:[（(][^()（）]*[)）]|[)）])?$',name):return 'draft'
    if name.endswith(('报告','说明','议案','示范文本','公告')):return 'support'
    return 'instrument'

@lru_cache(maxsize=12)
def law_instruments(original):
    """Return source-coordinate spans only when there is more than one distinct text."""
    from .law_sections import _structure_lines, _HEADING
    rows=list(_structure_lines(original.splitlines(keepends=True)))
    if len(rows)<2:return ()
    starts={}
    first=_forward_title(rows,0)
    def put(i,name,role):
        if name and 1<len(name)<=200:
            starts[rows[i][0]]=(name,role)
    # A title followed by its own adoption line is stronger evidence than a repeated article alone.
    for i,(_,plain,_) in enumerate(rows):
        if i and SUPPORT.fullmatch(plain):
            put(i,plain,'support')
        is_draft=bool(DRAFT.fullmatch(plain))
        if not is_draft and not PUBLICATION.fullmatch(plain) and not (
                ADOPT.match(plain) and re.search(r'通过|会议|批准|公布|人民代表大会|发布|修订',plain)):continue
        pair=_end_title(rows,i)
        if pair is None:continue
        a,name=pair
        if is_draft:name+='（草案）'
        if a==0:
            first=name; continue
        # Preceding title boilerplate by itself does not constitute another instrument.
        if not any(re.search(r'[。；]|现予公布',r[1])
                   or ATTACH.fullmatch(r[1]) for r in rows[:a]):continue
        put(a,name,'draft' if is_draft else _role(name))

    # Explicit attachment titles delimit tables, model forms, and enclosed legal instruments.
    # A table-of-contents entry or a list announcing several attachments is not their source text.
    for i,(at,plain,_) in enumerate(rows[:-1]):
        heading=ATTACH.fullmatch(plain)
        if not heading:continue
        if i and re.search(r'(?:如下|下图|下表)(?:所示)?[:：]$', rows[i-1][1]):
            continue
        inline=(heading[2] or '').strip()
        following=rows[i+1][1]
        if (i==0 or ATTACH.match(following) or re.match(r'^[0-9一二三四五六七八九十]+[.、]',inline)
                or ''.join(following.split()) in ('序言','目录') or re.match(r'^[0-9]+[.、]',following)):continue
        if inline and re.search(r'^(?:附|[0-9]+[.、])',following):continue
        next_title=_forward_title(rows,i+1,attachment=True)
        name=inline or next_title or following
        if (len(name)>120 or BAD.search(name) or name.startswith(('+','!','--')) or _HEADING.match(name)
                or ISSUER.search(name) or re.search(r'[={}<>]',name)):
            name=plain if len(plain)<85 else None
        # Already captured by a stronger independent title and date; include its attachment marker.
        next_offset=rows[i+1][0]
        if next_offset in starts:
            name,role=starts.pop(next_offset)
        else:
            role=(_role(name) if name and SUFFIX.search(TRIAL_EDITION.sub('',name)) else 'support')
        if name and name.startswith('关于'):
            # The republished attachment may omit the authority printed in the preceding decision.
            notice=''.join(original[max(0,at-700):at].split())
            if '重新公布' in notice:
                issued=re.findall(r'《((?:最高人民法院|最高人民检察院|国务院)' + re.escape(name) + r')》',notice)
                if issued:name=issued[-1]
        if name:put(i,name,role)

    had_independent_heading = bool(starts)
    _terminal_material(original,rows,starts)
    if not starts:return ()
    ordered=sorted(starts)
    for a,b in zip(ordered,ordered[1:]):
        preview=original[a:b].strip()
        if (starts[a][0]==starts[b][0] and preview.startswith('附') and len(preview)<360
                and not re.search(r'[。;；|]',preview)):
            # Announced attachment, then issuer/date, then the actual attachment body.
            del starts[a]
    # If the only detected heading is a more complete rendering of the opening title, the
    # opening material belongs to that text. Preserve separate prefatory notices/approvals.
    if len(starts)==1:
        pos,(name,_) = next(iter(starts.items()))
        if not original[:pos].strip() or (first==name and len(original[:pos].strip())<120):return ()
    if min(starts)>0:
        if not had_independent_heading and first and _role(first) == 'support':
            # A publication masthead alone did not identify a separate text. The
            # original registered instrument still owns the articles before its appendix.
            first = None
        starts[0]=(first or '',_role(first) if first else 'instrument')
    positions=sorted(starts)
    return tuple(dict(start=a,end=b,title=starts[a][0],role=starts[a][1])
                 for a,b in zip(positions,[*positions[1:],len(original)]))

