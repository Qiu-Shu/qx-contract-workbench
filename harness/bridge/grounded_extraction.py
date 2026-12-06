"""Local LangExtract alignment of existing model quotes, scoped to a case.

No provider is constructed: this adapter never makes a second model request.
"""
import hashlib
import re
import unicodedata
from functools import lru_cache


_LINE_BREAKS = re.compile(r'(?:(?:\r\n?|\n)[ \t]*)+')
_HAN = re.compile(r'[\u3400-\u9fff\uf900-\ufaff]')
_ENUMERATED_LINE = re.compile(r'(?:\((?:[a-zA-Z]|[ivxIVX]{2,5}|\d{1,2})\)|'
                              r'（(?:[a-zA-Z]|[ivxIVX]{2,5}|\d{1,2}|[一二三四五六七八九十]+)）)'
                              r'[ \t]*(?=[\u3400-\u9fff\uf900-\ufaff])')
_CUT_NUMBER_START = re.compile(r'(?:\d[.,，．]?|[正负負+＋−－-]\s*)\Z')
_CUT_NUMBER_END = re.compile(r'(?:[.,，．]?\d|\s*[%％‰‱])')
_PRINTED_PAGE_BEFORE = re.compile(r'(?:^|[\r\n])[ \t]*([-—–])[ \t]*\d{1,4}[ \t]*\1[ \t]*\r?\n[ \t]*\Z')
_NUMBERED_CLAUSE = re.compile(r'\d{1,3}[.．、][ \t]*[\u3400-\u9fff]')
_QUANTITIES = re.compile(
    r'(?<![\d.])[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[ \t]*'
    r'(?:个百分点|個百分點|[%‰]|亿元|万元|萬元|億元|美元|欧元|港元|元|'
    r'个工作日|個工作日|工作日|日历天|日曆天|小时|小時|个月|個月|年|月|日|天|份)')


def _pdf_line_text(text):
    """Map Chinese soft wraps, including explicitly numbered list items, to source offsets."""
    skipped = set()
    for match in _LINE_BREAKS.finditer(text):
        start, end = match.span()
        while start and text[start - 1] in ' \t':
            start -= 1
        breaks = match[0].replace('\r\n', '\n').replace('\r', '\n')
        if not start or end == len(text) or breaks.count('\n') != 1:
            continue
        left, right = text[start - 1], text[end]
        wide_marks = (unicodedata.category(left) in ('Pe', 'Pf') and unicodedata.category(right) in ('Ps', 'Pi')
                      and unicodedata.east_asian_width(left) in ('W', 'F') and unicodedata.east_asian_width(right) in ('W', 'F'))
        enumerated_item = left in '—；;' and _ENUMERATED_LINE.match(text,end)
        if _HAN.search(left + right) or wide_marks or enumerated_item:
            skipped.update(range(start, end))
    offsets = [i for i in range(len(text)) if i not in skipped]
    return ''.join(text[i] for i in offsets), offsets


def pdf_quote_spans(text, quote, layout=None):
    """Yield literal and single-wrap matches, once each, in original chunk coordinates."""
    pos = text.find(quote) if quote else -1
    while pos >= 0:
        yield pos, pos + len(quote)
        pos = text.find(quote, pos + 1)
    if '\n' not in text and '\r' not in text and '\n' not in quote and '\r' not in quote:
        return
    if layout is None:
        # This permissive check can reject a page, never approve a location.
        def compact(value):
            return value.replace(' ', '').replace('\t', '').replace('\r', '').replace('\n', '')
        if compact(quote) not in compact(text):
            return
        layout = _pdf_line_text(text)
    flat, offsets = layout
    needle = _pdf_line_text(quote)[0]
    pos = flat.find(needle) if needle else -1
    while pos >= 0:
        start, end = offsets[pos], offsets[pos + len(needle) - 1] + 1
        if text[start:end] != quote:
            yield start, end
        pos = flat.find(needle, pos + 1)


def whole_contract_number(text, start, end):
    """Keep source span boundaries consistent with the contract citation viewer."""
    return not (text[start].isdecimal() and _CUT_NUMBER_START.search(text, 0, start)
                and not (_NUMBERED_CLAUSE.match(text,start) and _PRINTED_PAGE_BEFORE.search(text,0,start))
                or text[end - 1].isdecimal() and _CUT_NUMBER_END.match(text, end))


_LINE_LABEL = re.compile(r'(?m)^\[([A-Z][A-Z0-9]{0,9}-[LP])(\d{3,9})\][ \t]+([^\r\n]+)')
_HSPACE = re.compile(r'[ \t\u00a0\u3000]+')
_NATIVE_CHUNK = re.compile(r'page:(\d+):native:chars:(\d+)-(\d+)')


@lru_cache(maxsize=128)
def _horizontal_pattern(quote):
    # Require an actual separator everywhere the quotation contains one.
    parts = _HSPACE.split(quote)
    return re.compile('(?=(' + _HSPACE.pattern.join(map(re.escape, parts)) + '))')


def _horizontal_spans(text, quote):
    if _HSPACE.search(quote) and quote == quote.strip():
        for match in _horizontal_pattern(quote).finditer(text):
            yield match.span(1)
    else:
        pos = text.find(quote)
        while pos >= 0 and quote:
            yield pos, pos + len(quote)
            pos = text.find(quote, pos + 1)


def _numbered_runs(text):
    """Only consecutive, same-series labels on adjacent physical lines denote soft wraps."""
    run = []
    for row in _LINE_LABEL.finditer(text):
        if run:
            last = run[-1]
            if (text[last.end():row.start()] not in ('\n', '\r\n') or last[1] != row[1]
                    or int(last[2]) + 1 != int(row[2])):
                if len(run) > 1:
                    yield run
                run = []
        run.append(row)
    if len(run) > 1:
        yield run


def native_line_origin(db, path, chunk):
    """Derive the page line at a native chunk's first character from contiguous parser output."""
    loc = _NATIVE_CHUNK.fullmatch(chunk['location'])
    if not loc or int(loc[1]) != chunk['page']:
        return None
    offset = int(loc[2])
    if not offset:
        return chunk['page'], 1
    parts = []
    end = 0
    for row in db.execute('SELECT location,text FROM chunks WHERE path=? AND page=? AND ordinal<? ORDER BY ordinal',
                          (path, chunk['page'], chunk['ordinal'])):
        prior = _NATIVE_CHUNK.fullmatch(row['location'])
        if not prior:
            continue
        if int(prior[2]) != end or int(prior[3]) != end + len(row['text']):
            return None
        parts.append(row['text'])
        end = int(prior[3])
    if end == offset:
        prefix = ''.join(parts)
        return chunk['page'], 1 + len(_LINE_BREAK.findall(prefix)) - int(prefix.endswith('\r') and chunk['text'].startswith('\n'))
    return None


_LINE_BREAK = re.compile(r'\r\n?|\n')


def _native_label_spans(text, quote, origin):
    """Verify every supplied page/line label, including all intervening source text."""
    lines = list(re.finditer(r'[^\r\n]*(?:\r\n?|\n|$)', text))
    start = None
    previous = None
    parts = quote.splitlines()
    # A literal selection can start inside a labelled line. The next verified label
    # fixes its predecessor; the first line's entire remaining suffix must still match.
    if len(parts) >= 2 and not _LINE_LABEL.match(parts[0]):
        following = _LINE_LABEL.fullmatch(parts[1])
        if not following or int(following[2]) < 2:
            return
        prior = str(int(following[2])-1).zfill(len(following[2]))
        parts[0] = f'[{following[1]}{prior}] {parts[0]}'
    for i, part in enumerate(parts):
        row = _LINE_LABEL.fullmatch(part)
        if not row or not re.fullmatch(r'P\d+-L', row[1]) or int(row[1][1:-2]) != origin[0]:
            return
        index = int(row[2]) - origin[1]
        if not 0 <= index < len(lines) or (previous is not None and index != previous + 1):
            return
        previous = index
        line = lines[index]
        raw = line[0].rstrip('\r\n')
        hits = [(a, b) for a, b in _horizontal_spans(raw, row[3].strip())
                if (i == 0 or not raw[:a].strip()) and (i == len(parts)-1 or not raw[b:].strip())]
        if len(parts) == 1:
            yield from ((line.start() + a, line.start() + b) for a, b in hits)
            return
        if len(hits) != 1:
            return
        if start is None:
            start = line.start() + hits[0][0]
    if start is not None:
        yield start, line.start() + hits[0][1]


def contract_quote_spans(text, quote, *, pdf=False, native_origin=None, numbered=False):
    """Map display formatting back to literal source offsets, never across chunks or pages."""
    def candidates():
        yield from _horizontal_spans(text, quote)
        if _LINE_LABEL.search(quote):
            if native_origin:
                yield from _native_label_spans(text, quote, native_origin)
            return
        if pdf:
            yield from pdf_quote_spans(text, quote)
        if numbered and '[' in text:
            needle = _pdf_line_text(quote.replace('\r\n', '\n').replace('\r', '\n'))[0]
            for run in _numbered_runs(text):
                indices = []
                for row in run:
                    if indices:
                        indices.append(row.start()-1)  # the source newline, before the next label
                    indices.extend(range(row.start(3), row.end(3)))
                flat, offsets = _pdf_line_text(''.join(text[i] for i in indices))
                for a, b in _horizontal_spans(flat, needle):
                    yield indices[offsets[a]], indices[offsets[b-1]]+1
    seen = set()
    for span in candidates():
        if span not in seen:
            seen.add(span)
            yield span


def compact_quote_ref(read_id, start, end, quote):
    """Tie a short copyable reference to one exact slice of an issued material read."""
    prefix = f'{read_id}:{start}:{end}'
    digest = hashlib.sha256((prefix + ':' + quote).encode()).hexdigest()[:16]
    return f'{prefix}:{digest}'


def resolve_quote_ref(db, case_id, token):
    if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9-]{36}:\d{1,6}:\d{1,6}:[a-f0-9]{16}', token):
        return None
    read_id, start, end, _ = token.split(':')
    row = db.execute('''SELECT s.*,l.path,l.version,l.sha256 FROM legal_read_sources s
                        JOIN legal_material_links l USING(link_id) WHERE l.case_id=? AND s.read_id=?''',
                     (case_id, read_id)).fetchone()
    start, end = int(start), int(end)
    if row is None or not 0 <= start < end <= len(row['text']):
        return None
    quote = row['text'][start:end]
    if compact_quote_ref(read_id, start, end, quote) != token:
        return None
    return {**{key:row[key] for key in ('read_id','path','link_id','version','sha256')},
            **({'revision_mode':row['revision_mode']} if row['revision_mode'] else {}),
            'chunk':row['ordinal'], 'start':start, 'end':end, 'quote':quote}


def check_claim(claim, quote, location_status):
    """Give literal checks only. Both paraphrases and verbatim excerpts can omit context."""
    if location_status != 'matched':
        return {'status': 'source_unlocated', 'missing_literals': []}
    if claim == quote or _pdf_line_text(claim)[0] == _pdf_line_text(quote)[0]:
        return {'status': 'quote_repeated', 'missing_literals': []}

    def quantities(text):
        return dict.fromkeys(m[0].replace(',', '').replace(' ', '').replace('\t', '')
                             for m in _QUANTITIES.finditer(unicodedata.normalize('NFKC', text)))

    cited = quantities(quote)
    return {'status': 'needs_review', 'missing_literals': [v for v in quantities(claim) if v not in cited]}


def _hint_other_chunks(cases, view, reported_chunk, rows):
    missing = [r for r in rows if 'claim' in r and r['status'] == 'unmatched']
    if not missing:
        return
    candidates = {r['quote']: [] for r in missing}
    if view['total_chunks'] > 1:
        # Search the same linked bytes and the precise text view read above. Only offsets leave this query.
        args = [view['case_id'], view['path'], view['material_version'], view['sha256']]
        where = 'l.case_id=? AND l.path=? AND l.version=? AND l.sha256=?'
        if view.get('revision_mode'):
            source = 'legal_word_revision_chunks c JOIN legal_material_links l USING(link_id)'
            where += ' AND c.revision_mode=?'
            args.append(view['revision_mode'])
        else:
            source = '''chunks c JOIN materials m ON c.path=m.path
                        JOIN legal_material_links l ON l.path=m.path AND l.sha256=m.sha256'''
        with cases.store.db() as db:
            pieces = db.execute('SELECT c.ordinal,c.page,c.text FROM '+source+' WHERE '+where+' ORDER BY c.ordinal', args)
            for read_start, piece in enumerate(pieces):
                if piece['ordinal'] == reported_chunk:
                    continue
                for quote, hits in candidates.items():
                    if len(hits) < 2 and quote in piece['text']:
                        hits.append({'chunk': piece['ordinal'], 'page': piece['page'], 'read_start': read_start})
                if all(len(hits) == 2 for hits in candidates.values()):
                    break
    for row in missing:
        hints = candidates[row['quote']]
        row['candidate_chunks'] = hints
        row['next_action'] = ('用候选 read_start 作为 start，limit=1 回读相同材料和修订视图，再用返回的 ordinal 作为 chunk 核对。'
                              if hints else '保留本项待核，继续交付其余结果；勿重复提交同一引文和片段。')


def ground_case_extractions(cases, case_id, path, source_sha256, chunk, extractions, revision_mode=None):
    if not isinstance(source_sha256, str) or not re.fullmatch(r'[0-9a-f]{64}', source_sha256):
        raise ValueError('请先读取本案材料，提供返回的 source_sha256。')
    if type(chunk) is not int or chunk < 0:
        raise ValueError('chunk 必须是读取材料得到的非负片段编号。')
    if not isinstance(extractions, list) or not extractions:
        raise ValueError('请提交至少一项原文摘录。')
    if len(extractions) > 100:
        raise ValueError('本次未核对任何项。合同陈述每批最多100项，普通摘录最多30项，请分批提交。')
    if len(extractions) > 30 and not all(isinstance(item, dict) and 'claim' in item for item in extractions):
        raise ValueError('本次未核对任何项。含普通摘录时每批最多30项，请分批提交。')
    for item in extractions:
        if not isinstance(item, dict) or set(item) not in ({'label', 'quote'}, {'label', 'quote', 'claim'}):
            raise ValueError('每项须含 label、quote；可另附 claim 供核对。')
        if 'claim' in item and (not isinstance(item['claim'], str) or not item['claim'].strip()
                                or len(item['claim']) > 2000):
            raise ValueError('claim 为1至2000字的单项待核陈述。')
        for key, maximum in (('label', 80), ('quote', 2000)):
            if not isinstance(item[key], str) or not item[key].strip() or len(item[key]) > maximum:
                raise ValueError('label 为1至80字；quote 为1至2000字逐字原文。')
    # Authorize the case before any index query. PDF ordinals are sparse identifiers.
    view = cases.read_material(case_id, path, start=0, limit=1, revision_mode=revision_mode)
    if view.get('sha256') != source_sha256 or not view.get('chunks'):
        raise ValueError('材料版本变化或片段不存在，请重新读取本案材料。')
    version = view['material_version']
    mode = view.get('revision_mode')
    if view['chunks'][0]['ordinal'] != chunk:
        with cases.store.db() as db:
            if mode:
                offset = db.execute('''SELECT COUNT(*) FROM legal_word_revision_chunks c
                                       JOIN legal_material_links l USING(link_id)
                                       WHERE l.case_id=? AND l.path=? AND l.version=?
                                       AND c.revision_mode=? AND c.ordinal<?''',
                                    (case_id, view['path'], version, mode, chunk)).fetchone()[0]
            else:
                offset = db.execute('SELECT COUNT(*) FROM chunks WHERE path=? AND ordinal<?',
                                    (view['path'], chunk)).fetchone()[0]
        view = cases.read_material(case_id, path, start=offset, limit=1, revision_mode=mode)
        if (view.get('sha256') != source_sha256 or view.get('material_version') != version
                or view.get('revision_mode') != mode or not view.get('chunks')):
            raise ValueError('材料版本变化或片段不存在，请重新读取本案材料。')
    piece = view['chunks'][0]
    if piece['ordinal'] != chunk or len(piece['text']) > 16000:
        raise ValueError('片段不存在或过长，请先拆分材料再核对。')
    source = cases.store.safe(path)
    def current_digest():
        with source.open('rb') as stream:
            return hashlib.file_digest(stream, 'sha256').hexdigest()
    if current_digest() != source_sha256:
        raise ValueError('原件已变化，请重新导入、解析并关联本案。')
    try:
        from langextract.core.data import Extraction
        from langextract.resolver import Resolver
    except ImportError:
        raise ValueError('本机未安装 LangExtract，请安装项目的候选依赖后重试。') from None
    resolver = Resolver()
    text = piece['text']
    pdf = source.suffix.lower() == '.pdf'
    numbered = source.suffix.lower() == '.txt' and bool(_LINE_LABEL.search(text))
    origin = None
    if pdf and any(_LINE_LABEL.search(item['quote']) for item in extractions):
        with cases.store.db() as db:
            origin = native_line_origin(db, view['path'], piece)
    rows = []
    for item in extractions:
        quote = item['quote']
        # Token matching alone can ignore case/spacing; require literal equality too.
        aligned = list(resolver.align([Extraction(extraction_class=item['label'], extraction_text=quote)],
                       text, token_offset=0, char_offset=0,
                       enable_fuzzy_alignment=False, accept_match_lesser=False))
        interval = aligned[0].char_interval if aligned else None
        first = text.find(quote)
        ambiguous = first >= 0 and text.find(quote, first + 1) >= 0
        exact = (interval is not None and text[interval.start_pos:interval.end_pos] == quote)
        status = 'ambiguous' if ambiguous else 'matched' if exact else 'unmatched'
        start, end = (interval.start_pos, interval.end_pos) if status == 'matched' else (None, None)
        if pdf or numbered or _HSPACE.search(quote):
            spans = contract_quote_spans(text, quote, pdf=pdf, native_origin=origin, numbered=numbered)
            span = next(spans, None)
            if next(spans, None) is not None:
                status, start, end = 'ambiguous', None, None
            elif span is not None and (pdf and 'claim' in item or text[span[0]:span[1]] != quote):
                start, end = span
                status, quote = 'matched', text[start:end]
        if 'claim' in item and first >= 0 and status == 'unmatched' and _HAN.search(quote):
            # Han clauses may start or end inside a LangExtract token.
            last = first + len(quote)
            cuts_identifier = any(
                re.fullmatch(r'[A-Za-z0-9_]{2}', text[pos-1:pos+1]) for pos in (first, last) if 0 < pos < len(text))
            if not cuts_identifier:
                status, start, end = 'matched', first, last
        if 'claim' in item and status == 'matched' and not whole_contract_number(text, start, end):
            status, start, end = 'unmatched', None, None
        row = {**item, 'quote': quote, 'status': status, 'path': view['path'], 'sha256': source_sha256,
               'version': version, **({'revision_mode': mode} if mode else {}),
               'chunk': chunk, 'page': piece['page'], 'location': piece['location'],
               'start': start, 'end': end}
        if 'claim' in item:
            row['claim_check'] = check_claim(item['claim'], quote, status)
            if status == 'ambiguous':
                row['next_action'] = '回读本片段，连同区分重复位置的前后文重新摘引；无法区分则保留待核。'
        rows.append(row)
    matched_claims = [r for r in rows if 'claim' in r and r['status']=='matched']
    if matched_claims:
        with cases.store.db() as db:
            receipt = db.execute('''SELECT s.read_id FROM legal_read_sources s JOIN legal_material_links l USING(link_id)
                                    WHERE l.case_id=? AND l.path=? AND l.version=? AND l.sha256=?
                                    AND s.ordinal=? AND s.revision_mode IS ? AND s.location=? AND s.text=?''',
                                 (case_id,view['path'],version,source_sha256,chunk,mode,piece['location'],text)).fetchone()
        if receipt:
            for row in matched_claims:
                row['quote_ref'] = compact_quote_ref(receipt['read_id'], row['start'], row['end'], row['quote'])
    _hint_other_chunks(cases, view, chunk, rows)
    if current_digest() != source_sha256:
        raise ValueError('核对期间原件变化，请重新读取；本次结果未保存。')
    extra = {}
    if any('claim' in row for row in rows):
        from contract_obligations import obligation_review
        review = obligation_review([piece], rows)
        if any(review.get(key) for key in ('candidates','literal_clauses','literal_continuations')):
            extra['obligation_review'] = review
    return {'case_id': case_id, 'engine': 'langextract', 'mode': 'local_alignment',
            'material_version': view.get('material_version'), 'extractions': rows, **extra,
            'legal_verified': False, 'saved': False,
            'notice': '仅核对本片段出处。claim_check 中 quote_repeated 仅表示复述引文；needs_review 需核对主体、数值、触发条件和例外。'
                      'missing_literals 是引文缺少的数值写法，空列表也不能证明结论。重复原句需补充上下文重新定位。'
                      '保存时已有quote_ref的引文只传quote_ref、claim，无须重抄逐字原文、版本或偏移；其他引文按完整字段传递。'
                      '只有matched可称已定位，其他项保持待核，不能删去位置字段后改称已匹配。'}
