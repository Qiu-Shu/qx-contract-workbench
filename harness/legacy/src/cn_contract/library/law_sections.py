"""Conservative law-file versions and complete, source-coordinate fragments."""
from collections import Counter
from bisect import bisect_right
from datetime import date
import os
from pathlib import Path
import re
import unicodedata

from ..domain import LibraryFragment, LibraryRecord
from .assets import MAX_READ, asset_path, _register_source_in_transaction
from .budget import check_budget
from .law_instruments import law_instruments
from .law_list_articles import recover_article_headings
from .catalog import canonical, checked_path, connection, digest, validate_locations, writer_lock

INVISIBLE = '\u200b\u200c\u200d\u2060\ufeff'
LAW_SPLITTER_VERSION = 'v3'
ARTICLE = re.compile(r'^第([零〇一二三四五六七八九十百千万两0-9]+)条(?:之([零〇一二三四五六七八九十百千万两0-9]+))?')
JILIN_NAMES = ('吉林', '长春', '四平', '通化', '白山', '辽源', '松原', '白城', '延边')


DIGITS = dict(zip('零一二三四五六七八九', range(10)), 〇=0, 两=2)
UNITS = {'十': 10, '百': 100, '千': 1000, '万': 10000}


def article_number(label):
    if label.isascii():
        return int(label)
    if all(ch in DIGITS for ch in label):
        return int(''.join(str(DIGITS[ch]) for ch in label))
    large = subtotal = digit = 0
    for ch in label:
        if ch in DIGITS:
            digit = DIGITS[ch]
        elif ch in UNITS:
            if ch == '万':
                large += (subtotal + digit or 1) * 10000
                subtotal = digit = 0
            else:
                subtotal += (digit or 1) * UNITS[ch]
                digit = 0
        else:
            raise ValueError('JSON_ARTICLE_LABEL')
    return large + subtotal + digit



def _visible(value):
    return unicodedata.normalize('NFKC', value.translate(str.maketrans('', '', INVISIBLE)))


def law_quality_locations(original: str):
    """Locate unbundled image candidates and appended legislative discussion in original characters."""
    attachments = []
    for item in re.finditer(r'!\[(?:\\.|[^\]\\])*\]\(([^)\n]+)\)|<img\b[^>]+src=["\x27]([^"\x27]+)', original, re.I):
        target = next(g for g in item.groups() if g is not None)
        if not re.match(r'(https?|data):', target, re.I):
            attachments.append({'target':target, 'char_start':item.start()})
    for item in re.finditer(r'(?m)^[^\r\n]*[（(](?:附件|附图|附表|图|表|正文|全文)?(?:从略|略去|略|省略|略去不载)[）)][^\r\n]*', original):
        attachments.append({'target':item[0].strip()[:160], 'char_start':item.start(), 'kind':'omitted_in_source'})
    offset = 0
    for line in original.splitlines(keepends=True):
        heading = re.sub(r'^[#>*\s]+', '', _visible(line)).strip()
        if (re.fullmatch(r'关于《.{1,190}草案.{0,10}》.{0,15}(?:说明|报告)', heading)
                or re.fullmatch(r'.{0,30}审议(?:结果|意见|情况)的报告', heading)):
            return attachments, offset
        offset += len(line)
    return attachments, None


def law_fields(path: Path, original: str):
    name = _visible(path.stem).strip(' +')
    name = re.sub(r'[_（(]?转自DOC[）)]?$', '', name, flags=re.I).rstrip('_')
    match = re.search(r'[_-](\d{8})$', name)
    warnings = []
    candidate_date = None
    if match:
        digits = match[1]
        name = name[:match.start()].rstrip(' _-')
        try:
            candidate_date = date(int(digits[:4]), int(digits[4:6]), int(digits[6:])).isoformat()
        except ValueError:
            warnings.append('invalid_filename_date')
    else:
        warnings.append('missing_filename_date')
    region = '吉林省' if any(value in name for value in JILIN_NAMES) else None
    if region is None and name.startswith('中华人民共和国'):
        region = '全国'
    urls = re.findall(r'https?://[^\s<>"\]\)]+', original)
    if not urls:
        warnings.append('missing_source_url')
    if any(char in original for char in INVISIBLE):
        warnings.append('zero_width')
    if not original.strip():
        warnings.append('empty_text')
    series = digest(canonical([re.sub(r'\s+', '', name), region, None]).encode('utf-8'))
    return {
        'title': name or path.stem, 'filename': path.name, 'filename_date_candidate': candidate_date,
        'region_candidate': region, 'issuer_candidate': None, 'source_url': None,
        'source_url_candidate': urls[0] if urls else None, 'effective_from': None, 'effective_to': None,
        'legal_status': 'unknown', 'series_id': series, 'series_status': 'machine_candidate',
        'splitter_version': LAW_SPLITTER_VERSION,
    }, tuple(warnings)


def _legacy_boundaries(lines, mostly_quoted, splitter_v2):
    boundaries = [(0, None, 'paragraph')]
    seen = Counter()
    in_contents = False
    offset = 0
    for line in lines:
        visible = _visible(line).strip()
        quoted = visible.startswith('>')
        plain = re.sub(r'^(?:#{1,6}\s*|>\s*)+', '', visible)
        if splitter_v2:
            # Common in the archive: "**第一条** text" or a bold heading on its own line.
            plain = re.sub(r'^(\*\*|__)(.+?)\1', r'\2', plain)
        if re.fullmatch(r'目\s*录', plain):
            in_contents = True
        match = ARTICLE.match(plain)
        if match:
            label = match[0]
            tail = plain[match.end():].strip()
            if in_contents and (seen[label] and tail or len(tail) > 18):
                in_contents = False
            role = ('contents_candidate' if in_contents else
                    'quoted_candidate' if quoted and not mostly_quoted else 'article_candidate')
            if offset == 0:
                boundaries[0] = (0, label, role)
            else:
                boundaries.append((offset, label, role))
            seen[label] += 1
        offset += len(line)
    return boundaries


# Normalise only the working view. All boundaries and receipts refer to the original source.
_PANDOC = re.compile(r'\]\{[.#][^{}\r\n]{0,160}\}')
_MARKUP = str.maketrans('', '', '*_[]')
_LEADING_LAYOUT = re.compile(r'^(?:[\s>#|\ue000-\uf8ff]|\(\s*\))+')
_NUMBER = r'[零〇一二三四五六七八九十百千万两0-9]'
_HEADING = re.compile(r'^第\s*(' + _NUMBER + r'(?:\s*' + _NUMBER + r')*)\s*条(?:\s*之\s*('
                      + _NUMBER + r'(?:\s*' + _NUMBER + r')*))?')
_SECTION = re.compile(r'^第\s*' + _NUMBER + r'+\s*(?:分编|编|章|节)')
# Some conversions join the next heading immediately after a full stop. Explicit
# whitespace, line end, or the start of substantive text separates it from a cross-reference.
_JOINED = re.compile(r'(?<=[。；])[ \t\u3000]*(?P<label>第[零〇一二三四五六七八九十百千万两0-9０-９]+条)'
                     r'(?=[\s]|本(?:条例|法|办法|规定)|实行|利用|$)')
_TOC = re.compile(r'目\s*录')
_PROSE = re.compile(r'[。；：]|应当|不得|为了|适用于|自.+施行')
_CROSS_REFERENCE = re.compile(r'^(?:第' + _NUMBER + r'+[款项]|(?:、|,|至)第' + _NUMBER
                              + r'+条|第\(' + _NUMBER + r'+\)(?=[、,项款])|所称|规定的|中的|的(?:解释|批复))')
_REFERENCE_COLUMNS = {'刑法条文', '设定依据', '设立依据', '原规定', '地方性法规规定', '法律依据'}
_EXCERPT_CAPTION = re.compile(r'(?:[一二三四五六七八九十]+、)?《[^》]{1,160}》'
                              r'(?:暂时停止适用|暂时调整适用|暂停适用)的(?:条款|规定)[:：]?')
_QUOTE_INTRO = re.compile(r'(?:引用|援引|引述|摘录|引文|法律依据|相关法条|相关条文|'
                          r'《[^》]+》(?:第[^。:]{1,20}条)?规定)(?:[^。；:]{0,32})[:：][“「]?$')
_TARGET_ARTICLE = r'第' + _NUMBER + r'+条(?:之' + _NUMBER + r'+)?'
_TARGET_LIST = _TARGET_ARTICLE + r'(?:(?:、|,|和|及|至|到)' + _TARGET_ARTICLE + r')*'
_ADDED_ARTICLES = re.compile(r'(?:增加|新增|增设|增列|增订)(?:' + _NUMBER + r'+条|条文)'
                             r'[,，]?(?:分别)?(?:作为|为)(?:(?:修改|调整|修正)后的)?(' + _TARGET_LIST + r')')
_DIRECT_ADDITION = re.compile(r'(?:增加|新增|增设|增列|增订)(' + _TARGET_LIST + r')(?=[,。:;]|内容如下)')
_REPLACED_ARTICLES = re.compile(r'将(' + _TARGET_LIST + r')(?:分别)?(?:修改|修正|修订|改)为[:“"]')
_SUBJECT_OF_EDIT = re.compile(r'^' + _TARGET_ARTICLE + r'\s*(?:修改|修正|修订|改)为\s*[:“"]')
_NEXT_EDIT = re.compile(r'^[(]?' + _NUMBER + r'+[)、.]\s*(?:将|在|增加|删除|删去|修改|对|把|宪法|刑法)')


def _amended_numbers(instruction):
    compact = ''.join(instruction.split())
    match = _ADDED_ARTICLES.search(compact) or _DIRECT_ADDITION.search(compact) or _REPLACED_ARTICLES.search(compact)
    if not match:
        return set()
    values = list(re.finditer(_TARGET_ARTICLE, match[1]))
    targets = {v[0] for v in values}
    for left,right in zip(values,values[1:]):
        if match[1][left.end():right.start()] not in ('至','到'):
            continue
        first,last = ARTICLE.fullmatch(left[0]), ARTICLE.fullmatch(right[0])
        if not first[2] and not last[2]:
            try:
                a,b = article_number(first[1]),article_number(last[1])
            except ValueError:
                continue
            targets.add(range(a, b + 1))
    return targets


def _declared_heading(heading, targets):
    if ''.join(heading[0].split()) in targets:
        return True
    if heading[2]:
        return False
    try:
        number = article_number(''.join(heading[1].split()))
    except ValueError:
        return False
    return any(isinstance(span, range) and number in span for span in targets)


def _structure_lines(lines):
    offset = 0
    reference_table = False
    excerpt = quoted_source = False
    previous = ''
    amendment = set()
    for line in lines:
        cuts = [m.start('label') for m in _JOINED.finditer(line)] if '第' in line else []
        for start, end in zip([0, *cuts], [*cuts, len(line)]):
            visible = _visible(line[start:end]).strip()
            if not visible:
                continue
            if visible.startswith('|'):
                if any(cell.strip(' *') in _REFERENCE_COLUMNS for cell in visible.split('|')):
                    reference_table = True
            elif not visible.startswith(('+', '-')):
                reference_table = False
            plain = _PANDOC.sub('', visible).translate(_MARKUP)
            plain = _LEADING_LAYOUT.sub('', plain).strip().rstrip('\\').strip()
            if plain:
                if _EXCERPT_CAPTION.fullmatch(plain):
                    excerpt = True
                elif excerpt and (plain.startswith('附件') or
                                  re.fullmatch(r'[^，。；:《》]{2,100}(?:条例|办法|规定)', plain)):
                    excerpt = False
                blockquote = visible.startswith('>')
                quoted_source = blockquote and (quoted_source or bool(_QUOTE_INTRO.search(previous)))
                context = ('reference' if reference_table or excerpt or quoted_source else
                           'blockquote' if blockquote else '')
                if amendment:
                    if (_NEXT_EDIT.match(plain) or re.match(r'^(?:本决定|本修正案|附件|[（(]?\d{4}年)', plain)
                            or not _SECTION.match(plain.lstrip('"“'))
                            and re.fullmatch(r'[^，。；:《》]{2,100}(?:条例|办法|规定)', plain)):
                        amendment.clear()
                    else:
                        heading = _HEADING.match(plain.lstrip('"“'))
                        if heading and _declared_heading(heading, amendment):
                            context = 'amendment_quote'
                if context != 'reference' and plain.startswith('第') and _SUBJECT_OF_EDIT.match(plain):
                    context = 'amendment_quote'
                if context != 'amendment_quote' and '条' in plain and ('为' in plain or '增' in plain):
                    declared = _amended_numbers(plain)
                    if declared:
                        amendment = declared
                yield offset + start, plain, context
                previous = plain
        offset += len(line)


def _article_sequence(left, right):
    if not left or not right:
        return False
    a, b = ARTICLE.fullmatch(left), ARTICLE.fullmatch(right)
    if not a or not b:
        return False
    try:
        n, m = article_number(a[1]), article_number(b[1])
        first, second = article_number(a[2]) if a[2] else 0, article_number(b[2]) if b[2] else 0
    except ValueError:
        return False
    return m == n + 1 and second == 0 or m == n and second == first + 1


def _resolve_mixed_blockquotes(boundaries, indices):
    # Promote a run only when its numbers continue the surrounding instrument.
    # Explicitly attributed quotations and reference tables never enter indices.
    i = 0
    while i < len(indices):
        start = end = indices[i]
        i += 1
        while i < len(indices) and indices[i] == end + 1:
            end = indices[i]
            i += 1
        before = start > 0 and boundaries[start-1][2] == 'article_candidate'
        after = end + 1 < len(boundaries) and boundaries[end+1][2] == 'article_candidate'
        if not (before or after):
            continue
        if not before and boundaries[start][1] not in ('第一条', '第1条'):
            continue
        first, last = start - int(before), end + int(after)
        if all(_article_sequence(boundaries[j][1], boundaries[j+1][1]) for j in range(first, last)):
            for j in range(start, end+1):
                offset, label, _ = boundaries[j]
                boundaries[j] = (offset, label, 'article_candidate')


def _v3_boundaries(lines, mostly_quoted):
    boundaries = [(0, None, 'paragraph')]
    rows = list(_structure_lines(lines))
    in_contents = False
    sections, labels = set(), set()
    mixed_blockquotes = []
    for i, (offset, plain, context) in enumerate(rows):
        if _TOC.fullmatch(plain):
            in_contents = True
            sections.clear()
            labels.clear()
            continue
        if in_contents and _SECTION.match(plain):
            heading = ''.join(plain.split())
            if heading in sections:
                in_contents = False
            sections.add(heading)
            continue
        match = _HEADING.match(plain)
        if not match or context == 'amendment_quote':
            continue
        label = ''.join(match[0].split())
        tail = plain[match.end():]
        if context != 'reference' and _CROSS_REFERENCE.match(tail):
            # A wrapped “第十八条、第十九条规定的…” is part of the preceding provision.
            # Repeated words in a broken instrument title are not its own article either.
            continue
        if not in_contents and i and rows[i-1][1].strip() == label and boundaries[-1][1] == label:
            # A duplicated printed number followed by its body belongs in one source range.
            continue
        if in_contents:
            # A PDF conversion may wrap one sentence onto several physical lines.
            body = bool(_PROSE.search(plain[match.end():]))
            following = i + 1
            while not body and following < len(rows):
                continuation = rows[following][1]
                if _HEADING.match(continuation) or _SECTION.match(continuation) or _TOC.fullmatch(continuation):
                    break
                body = bool(_PROSE.search(continuation))
                following += 1
            if label in labels or body:
                in_contents = False
            labels.add(label)
        role = ('contents_candidate' if in_contents else
                'quoted_candidate' if context == 'reference' or context == 'blockquote' and not mostly_quoted
                else 'article_candidate')
        if offset == 0:
            boundaries[0] = (offset, label, role)
        else:
            boundaries.append((offset, label, role))
        if context == 'blockquote' and role == 'quoted_candidate':
            mixed_blockquotes.append(len(boundaries)-1)
    _resolve_mixed_blockquotes(boundaries, mixed_blockquotes)
    return recover_article_headings(lines, boundaries, rows)


def _mostly_quoted(lines):
    nonempty = [line for line in lines if line.strip()]
    return bool(nonempty) and sum(line.lstrip().startswith('>') for line in nonempty) > len(nonempty) / 2


def law_article_count(original: str) -> int:
    """Count the same source headings as the current Markdown indexer, including inline headings."""
    lines = original.splitlines(keepends=True)
    return sum(label is not None for _, label, _ in _v3_boundaries(lines, _mostly_quoted(lines)))


def split_law(record: LibraryRecord, original: str) -> tuple[LibraryFragment, ...]:
    lines = original.splitlines(keepends=True)
    mostly_quoted = _mostly_quoted(lines)
    version = getattr(record, 'fields', {}).get('splitter_version')
    boundaries = (_v3_boundaries(lines, mostly_quoted) if version == 'v3' else
                  _legacy_boundaries(lines, mostly_quoted, version == 'v2'))
    scopes = law_instruments(original) if version == 'v3' else ()
    scope_starts = [part['start'] for part in scopes]
    if scopes:
        starts = {start for start, _, _ in boundaries}
        boundaries.extend((start, None, 'paragraph') for start in scope_starts if start not in starts)
        boundaries.sort()
    duplicates = Counter((bisect_right(scope_starts, start), label) for start, label, role in boundaries
                         if label and role != 'contents_candidate')
    fragments = []
    for index, (start, article, role) in enumerate(boundaries):
        end = boundaries[index + 1][0] if index + 1 < len(boundaries) else len(original)
        cursor = start
        while cursor < end or cursor == end == 0:
            stop = min(cursor + 4000, end)
            if stop < end:
                newline = original.rfind('\n', cursor + 1, stop)
                if newline > cursor:
                    stop = newline + 1
            text_hash = digest(original[cursor:stop].encode('utf-8'))
            fragment_id = digest(canonical([record.record_id, record.version_id, cursor, stop, text_hash]).encode('utf-8'))
            fragments.append(LibraryFragment(fragment_id=fragment_id, record_id=record.record_id,
                version_id=record.version_id, ordinal=len(fragments) + 1, start=cursor, end=stop,
                line_start=original.count('\n', 0, cursor) + 1,
                line_end=original.count('\n', 0, max(cursor, stop - 1)) + 1,
                text_sha256=text_hash, role=role, article=article,
                ambiguous=bool(article and duplicates[bisect_right(scope_starts,start), article] > 1)))
            if stop == end:
                break
            cursor = stop
    return tuple(fragments)


def iter_fragments(root: Path, record_id: str | None = None):
    with connection(root) as db:
        query = 'SELECT fragment_json FROM fragments'
        args = ()
        if record_id is not None:
            query += ' WHERE record_id=?'
            args = (record_id,)
        for row in db.execute(query + ' ORDER BY record_id,ordinal', args):
            yield LibraryFragment.model_validate_json(row[0])


def import_laws(root: Path, input_dir: Path, batch_id: str, *, batch_size=100, members=None) -> dict:
    if type(batch_size) is not int or not 1 <= batch_size <= 1000:
        raise ValueError('IMPORT_LIMIT_INVALID')
    input_dir = checked_path(input_dir)
    validate_locations(root, input_dir)
    if not input_dir.is_dir():
        raise ValueError('LAW_DIRECTORY_REQUIRED')
    paths = []
    if members is not None:
        for member in members:
            path = checked_path(member)
            if not path.is_relative_to(input_dir) or path.suffix.lower() != '.md' or not path.is_file():
                raise ValueError('LAW_INPUT_MEMBER_INVALID')
            paths.append(path)
    else:
        for directory, folders, files in os.walk(input_dir, followlinks=False):
            for folder in folders:
                checked_path(Path(directory) / folder)
            for filename in files:
                if Path(filename).suffix.lower() == '.md':
                    paths.append(checked_path(Path(directory) / filename))
    unique, issues, inserted = set(), [], 0
    with writer_lock(root) as root, connection(root, writable=True) as db:
        check_budget(root, force=True)
        for position, path in enumerate(sorted(paths), 1):
            source = _register_source_in_transaction(root, path, batch_id, 'law_markdown', db)
            if source.size > MAX_READ:
                reason = 'LAW_TOO_LARGE'
            else:
                try:
                    raw = asset_path(root, source).read_bytes()
                    if digest(raw) != source.sha256:
                        raise ValueError('ASSET_HASH_MISMATCH')
                    original = raw.decode('utf-8-sig', errors='strict')
                    reason = None
                except UnicodeDecodeError:
                    reason = 'LAW_DECODE_FAILED'
            if reason:
                issues.append({'file': str(path.relative_to(input_dir)), 'reason': reason})
                db.execute('INSERT OR IGNORE INTO failures VALUES(?,?,?,?)', (source.source_id, 1, 0, reason))
            else:
                fields, warnings = law_fields(path, original)
                body_hash = digest(original.encode('utf-8'))
                record = LibraryRecord(
                    record_id=digest(canonical(['qx-library-v1', source.batch_id, source.sha256, 1]).encode('utf-8')),
                    source_id=source.source_id, kind='law_markdown', ordinal=1, byte_start=0, byte_end=source.size,
                    raw_sha256=source.sha256, body_sha256=body_hash, version_id=body_hash,
                    fields=fields, warnings=warnings, body_status='body_present_unverified' if original.strip() else 'catalog_only')
                unique.add(record.record_id)
                previous = db.execute('SELECT raw_sha256 FROM records WHERE record_id=?', (record.record_id,)).fetchone()
                if previous:
                    if previous[0] != record.raw_sha256:
                        raise ValueError('RECORD_REPLAY_MISMATCH')
                else:
                    db.execute('INSERT INTO records VALUES(?,?,?,?,?)',
                               (record.record_id, source.source_id, 1, source.sha256, record.model_dump_json()))
                    fragments = split_law(record, original)
                    db.executemany('INSERT INTO fragments VALUES(?,?,?,?)',
                                   [(f.fragment_id, f.record_id, f.ordinal, f.model_dump_json()) for f in fragments])
                    db.execute('INSERT INTO import_states VALUES(?,?,?,?,?)', (source.source_id, 2, source.size, '[]', 'complete'))
                    inserted += 1
            if position % batch_size == 0:
                db.commit()
                check_budget(root)
    return {'files': len(paths), 'unique_records': len(unique), 'inserted': inserted,
            'failed': len(issues), 'issues': issues}
