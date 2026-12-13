"""Bounded Harness access to the existing public law catalogue and immutable originals."""
from contextlib import closing
from datetime import date
from functools import lru_cache
import json
import os
from pathlib import Path
from typing import NamedTuple
import re
import sqlite3
import sys
import unicodedata

sys.path.insert(0, str(Path(os.environ.get('QX_LEGACY_ROOT', Path(__file__).resolve().parents[1] / 'legacy')) / 'src'))
from cn_contract import domain as d
from cn_contract.assistant.citation_identity import citation_identity
from cn_contract.assistant.tools.library import _checked_original, _citation, _current
from cn_contract.library import service
from cn_contract.library.assets import read_asset
from cn_contract.library.catalog import canonical, connection, digest, get_record, get_source
from cn_contract.library.index import current_generation, generation_path
from cn_contract.library.law_sections import law_quality_locations
from cn_contract.ops.file_paths import sqlite_readonly_uri

LAW_READ_MAX_CHARS = 1200
NUMBERS = '零一二三四五六七八九'
NUMBER = r'[零〇一二三四五六七八九十百千万两0-9]+'
ARTICLE = re.compile(r'第\s*(' + NUMBER + r')\s*条(?:\s*之\s*(' + NUMBER + r'))?')
BOOK_TITLE = re.compile(r'《[^《》]+》')
LAW_TITLE_END = re.compile(r'(?:法典|法通则|法|条例|规定|办法|细则|规则|解释|决定|修正案|通知|公约|条约)(?:\([^()]+\))?$')

@lru_cache(maxsize=1)
def _registry():
    return json.loads(Path(__file__).with_name('law_verified_sources.json').read_text(encoding='utf-8'))


def _relations(title, article):
    title = unicodedata.normalize('NFKC', title or '')
    label = ARTICLE.fullmatch(article or '')
    labels = set(_labels(label)) if label else set()
    return [row for row in _registry()['relations']
            if (any(title == unicodedata.normalize('NFKC', candidate) for candidate in row['law_titles']) and (not row['articles'] or labels.intersection(row['articles'])))
            or (title == unicodedata.normalize('NFKC', row['source_title']) and labels.intersection(row.get('source_articles', ())))]


def configured_root(workspace):
    return Path(os.environ.get('QX_LAW_LIBRARY_ROOT') or Path(workspace) / '.qx-law-library')


def _cn(n):
    if not 0 < n <= 9999:
        raise ValueError('条号超出可识别范围')
    result = ''
    for divisor, unit in ((1000, '千'), (100, '百'), (10, '十'), (1, '')):
        digit, n = divmod(n, divisor)
        if digit:
            result += ('' if digit == 1 and divisor == 10 and not result else NUMBERS[digit]) + unit
        elif result and n and not result.endswith('零'):
            result += '零'
    return result


def _labels(match):
    def variants(value):
        if value.isascii() and value.isdecimal():
            return {_cn(int(value)), str(int(value))}
        value = value.replace('两', '二').replace('〇', '零')
        if len(value) > 1 and all(char in NUMBERS for char in value):
            number = int(''.join(str(NUMBERS.index(char)) for char in value))
            return {value, _cn(number), str(number)}
        number = total = 0
        for char in value:
            if char in NUMBERS:
                number = NUMBERS.index(char)
            elif char in '十百千':
                total += (number or 1) * {'十': 10, '百': 100, '千': 1000}[char]
                number = 0
            else:
                return {value}
        return {value, str(total + number)}
    suffixes = ['之' + value for value in variants(match[2])] if match[2] else ['']
    return sorted({'第' + value + '条' + suffix for value in variants(match[1]) for suffix in suffixes})


def _database(root, generation):
    path = generation_path(root, generation) / 'search.sqlite'
    db = sqlite3.connect(sqlite_readonly_uri(path), uri=True)
    db.row_factory = sqlite3.Row
    return db


def _article_source(db):
    # Earlier generations have the same columns but no partial article index.
    indexed = db.execute("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ix_units_law_article'").fetchone()
    return 'units INDEXED BY ix_units_law_article' if indexed else 'units'


def _title_key(text):
    # Source filenames use space, +, and _ as layout separators and vary in their book-title marks.
    normalized = unicodedata.normalize('NFKC', text).translate(str.maketrans('“”‘’','""\'\''))
    return re.sub(r'[\s+_,、《》〈〉\u200b-\u200d\u2060\ufeff]', '', normalized).casefold()


class _LawSpan(NamedTuple):
    record: str
    indexed_title: str
    title: str
    unit: str
    start: int
    end: int | None
    role: str


def _title_note(review, span):
    if review.get('content'):
        return review['content']['note']
    if review.get('numbering'):
        return ' '.join(item['note'] for item in review['numbering'])
    if span and span.end is not None and _title_key(span.title) != _title_key(span.indexed_title):
        return f'此段属于《{span.title}》，收录于《{span.indexed_title}》原件。'
    if review.get('status') == 'filename_only':
        return '题名取自文件名，原件内未独立确认题名。'
    if review.get('status') == 'edition':
        return f"版本的原始文件名标为《{review['filename_title']}》。"
    if review.get('status') in ('misfiled','different_heading'):
        return f"原文件题名为《{review['filename_title']}》，正文题名为《{review['heading']}》。"
    return None


def _link_equivalent_editions(verified, active_versions, primary_spans, names, reviews):
    """Link independently verified editions in this generation, including their title aliases."""
    links, dates = {}, {}
    for upstream, version, published, encoded in verified:
        if active_versions.get(upstream) != version or upstream not in primary_spans or not published:
            continue
        for peer in json.loads(encoded):
            if peer == upstream or peer not in primary_spans:
                continue
            links.setdefault(upstream, set()).add(peer)
            links.setdefault(peer, set()).add(upstream)
            dates.setdefault(upstream, set()).add(published)
    peers_by_record = {}
    remaining = set(links)
    while remaining:
        first = remaining.pop()
        members, pending = {first}, [first]
        while pending:
            new = links[pending.pop()].intersection(remaining)
            remaining.difference_update(new)
            members.update(new)
            pending.extend(new)
        published_dates = {day for rid in members for day in dates.get(rid, ())}
        if len(published_dates) != 1:
            continue
        published = published_dates.pop()
        key = digest(canonical([published, sorted(members)]).encode())
        for rid in members:
            reviews[rid] = dict(reviews.get(rid, {}), equivalent_edition_group=key, published=published)
            peers_by_record[rid] = members
    if peers_by_record:
        for versions in names.values():
            for span in tuple(versions.values()):
                if span.record in peers_by_record and span == primary_spans[span.record]:
                    for rid in peers_by_record[span.record]:
                        peer = primary_spans[rid]
                        versions[peer.unit] = peer


@lru_cache(maxsize=4)
def _catalog_titles(root, generation):
    # Only titles from this immutable, active generation may resolve to a source.
    names, sections, blocked, primary_spans, active_versions = {}, {}, {}, {}, {}
    registered = dict(_registry().get('source_titles', {}))
    for sha,content in _registry().get('source_content_notes', {}).items():
        registered[sha] = dict(registered.get(sha, {}), content=content)
    for sha,numbering in _registry().get('source_numbering', {}).items():
        registered[sha] = dict(registered.get(sha, {}), numbering=numbering)
    with connection(root) as catalog:
        placeholders = ','.join('?' for _ in registered)
        reviews = {rid: registered[sha] for rid,sha in catalog.execute(
            f"""SELECT r.record_id,s.sha256 FROM sources s JOIN records r USING(source_id)
                WHERE s.kind IN ('law_markdown','law_json') AND s.sha256 IN ({placeholders})""", tuple(registered))}
        verified = catalog.execute("""SELECT r.record_id,json_extract(r.record_json,'$.version_id'),
            json_extract(r.record_json,'$.fields.reported_promulgation_date'),
            json_extract(json_extract(r.record_json,'$.fields.json_structure'),'$.equivalent_records')
            FROM records r JOIN sources s USING(source_id) WHERE s.kind='law_json'
            AND json_extract(json_extract(r.record_json,'$.fields.json_structure'),'$.equivalent_records') IS NOT NULL""").fetchall()
    with closing(_database(root, generation)) as db:
        has_sections = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='law_instruments'").fetchone()
        if has_sections:
            for section in db.execute('SELECT record_id,start,end,title,role,fragment_id FROM law_instruments ORDER BY record_id,start'):
                sections.setdefault(section['record_id'], []).append(section)
        rows = db.execute(f"""SELECT record_id,version_id,title,title_aliases FROM {_article_source(db)}
            WHERE kind='law_markdown' AND article IS NULL AND fragment_id IS NULL""")
        for row in rows:
            rid, indexed = row['record_id'], row['title']
            active_versions[rid] = row['version_id']
            review = reviews.get(rid, {})
            printed = review.get('heading', indexed)
            members = sections.get(rid, ())
            spans = [_LawSpan(rid, indexed, s['title'] or printed, s['fragment_id'], s['start'], s['end'], s['role']) for s in members]
            primary = _LawSpan(rid, indexed, printed, rid, 0, None, 'instrument')
            if spans:
                sections[rid] = spans
                primary = next((s for s in spans if _title_key(s.title) == _title_key(printed)), None)
                if not primary:
                    # A cover title identifies the volume but cannot establish who owns an article.
                    primary = spans[0]._replace(role='volume')
            if primary.role=='instrument':
                primary_spans[rid] = primary
            aliases = [indexed, *json.loads(row['title_aliases'])]
            if review.get('status') == 'misfiled':
                wrong = _title_key(review['filename_title'])
                blocked[wrong] = _title_note(review, None)
                aliases = [a for a in aliases if _title_key(a) != wrong]
            pairs = [(name, primary) for name in [*aliases, printed]]
            pairs.extend((s.title, s) for s in spans if s.role != 'support')
            for name, span in pairs:
                key = _title_key(name)
                for variant in {key, key.removeprefix('中华人民共和国')} - {''}:
                    names.setdefault(variant, {})[span.unit] = span
    _link_equivalent_editions(verified, active_versions, primary_spans, names, reviews)
    return names, sections, blocked, reviews


def _owner(sections, record_id, start):
    return next((s for s in sections.get(record_id, ()) if s.start <= start < s.end), None)


def _named_article(text, names):
    # An interpretation can cite several articles *inside its name*. Bind the longest
    # registered name first and parse only the remainder for the requested article.
    articles = list(ARTICLE.finditer(text))
    if not articles:
        return None
    starts = {0, *(m.end() for m in re.finditer(r'\s+', text)), *(m.end() for m in articles)}
    ends = {len(text), *(m.start() for m in re.finditer(r'\s+', text)), *(m.start() for m in articles)}
    candidates = ((s, e) for s in starts for e in ends if s < e)
    for s, e in sorted(candidates, key=lambda span: span[0]-span[1]):
        name = text[s:e].strip()
        if _title_key(name) not in names:
            continue
        outside = text[:s] + '《已选法规》' + text[e:]
        if not ARTICLE.search(outside):
            return None
        target = _article_target(outside)
        if target and target[0] == '已选法规':
            return name, target[1], target[2]
    return _article_target(text)


def _article_target(text):
    # Keep article numbers inside a quoted instrument name separate from the requested provision.
    outside_titles = BOOK_TITLE.sub(lambda m: ' ' * len(m[0]), text)
    articles = list(ARTICLE.finditer(outside_titles))
    if not articles:
        return None
    if len(articles) != 1:
        raise ValueError('一次查询有多个条号，请按法规和条号分别检索。')
    article = articles[0]
    before, after = text[:article.start()].strip(), text[article.end():].strip()
    tokens = []
    for phrase in re.findall(r'(?:《[^《》]+》|[^《》\s,;、:])+', before + ' ' + after):
        # An instrument name can itself cite another law, as in 关于适用《…》…的解释(一).
        if '《' in phrase and not phrase.startswith('《') and LAW_TITLE_END.search(phrase):
            tokens.append(phrase)
        else:
            tokens.extend(re.findall(r'《[^《》]+》|[^《》]+', phrase))
    titles, hints = {}, []
    for token in tokens:
        if BOOK_TITLE.fullmatch(token) or LAW_TITLE_END.search(token):
            title = token[1:-1] if BOOK_TITLE.fullmatch(token) else token
            titles[title.removeprefix('中华人民共和国')] = title
        else:
            hints.append(token)
    if len(titles) > 1:
        raise ValueError('一次查询有多个法规名称，请分别检索。')
    if titles:
        return next(iter(titles.values())), article, bool(hints)
    if not after:
        # Preserve unqualified article lookups and exact titles with other naming conventions.
        return before.strip('《》').strip(), article, False
    if before and len(before.split()) == 1 and not text[article.start() - 1].isspace():
        # A directly attached name is still a constraint when its suffix is unfamiliar.
        return before, article, True
    return None


def _edition_rows(rows, reviews):
    by_edition = {}
    for row in rows:
        group = reviews.get(row['record_id'], {}).get('equivalent_edition_group')
        if group:
            by_edition.setdefault(group, []).append(row)
    usable = {key: members for key, members in by_edition.items()
              if len(members) > 1 and not any(row['ambiguous'] for row in members)
              and len({row['record_id'] for row in members}) == len(members)}
    result, seen = [], set()
    for row in rows:
        group = reviews.get(row['record_id'], {}).get('equivalent_edition_group')
        if group not in usable:
            result.append([row])
        elif group not in seen:
            result.append(usable[group])
            seen.add(group)
    return result


def _exact(root, generation, title, match, versions, limit, cursor, reviews):
    labels = _labels(match) if match else []
    identity = digest(canonical([_title_key(title), labels, limit, 'catalog-title-v3']).encode())
    offset = service._cursor_decode(cursor, generation, identity)
    if title and not versions:
        return [], None
    if labels and versions:
        versions = {key:span for key,span in versions.items()
                    if span.role != 'volume' and not set(labels).intersection(
                        reviews.get(span.record, {}).get('content', {}).get('misnumbered_in_archive', ()))}
        if not versions:
            return [], None
    clauses = ["kind='law_markdown'"]
    args = []
    if labels:
        clauses.append('article IN (' + ','.join('?' for _ in labels) + ')')
        args.extend(labels)
    if title:
        if labels:
            clauses.append("fragment_role='article_candidate'")
            titles = sorted({s.indexed_title for s in versions.values()})
            clauses.append('title IN (' + ','.join('?' for _ in titles) + ')')
            args.extend(titles)
            ranges = []
            for span in versions.values():
                ranges.append('(record_id=? AND start>=? AND start<?)' if span.end is not None else 'record_id=?')
                args.append(span.record)
                if span.end is not None:
                    args.extend((span.start, span.end))
            clauses.append('('+' OR '.join(ranges)+')')
        else:
            clauses.append('unit_id IN (' + ','.join('?' for _ in versions) + ')')
            args.extend(versions)
    order = "CASE fragment_role WHEN 'article_candidate' THEN 0 ELSE 1 END,ambiguous,title,"
    if title and labels:
        record_ids = {span.record for span in versions.values()}
        for rid in sorted(record_ids):
            content = reviews.get(rid, {}).get('content', {})
            complete = content.get('official_record_id')
            if complete in record_ids and set(labels).intersection(content['articles']):
                # Group only this pair of copies of the same edition. Other editions
                # retain their order and an official source implies no general recency.
                order += 'CASE WHEN record_id IN (?,?) THEN ? ELSE record_id END,CASE WHEN record_id=? THEN 0 ELSE 1 END,'
                args.extend((rid,complete,min(rid,complete),complete))
                break
    with closing(_database(root, generation)) as db:
        source = _article_source(db) if labels else 'units'
        sql = 'SELECT * FROM '+source+' WHERE ' + ' AND '.join(clauses) + ' ORDER BY '+order+'record_id,start'
        if title and any(reviews.get(span.record, {}).get('equivalent_edition_group') for span in versions.values()):
            row_groups = _edition_rows(db.execute(sql, args).fetchall(), reviews)[offset:offset+limit+1]
        else:
            row_groups = [[row] for row in db.execute(sql+' LIMIT ? OFFSET ?', (*args, limit+1, offset))]
    return row_groups[:limit], service._cursor_encode(generation, identity, offset + limit) if len(row_groups) > limit else None


def _locator(generation, record_id, fragment_id, offset=0):
    return dict(generation_id=generation, record_id=record_id, fragment_id=fragment_id, offset=offset)


def _region_candidate(title, existing):
    match = re.match(r'^(北京市|天津市|上海市|重庆市|内蒙古自治区|广西壮族自治区|西藏自治区|宁夏回族自治区|新疆维吾尔自治区|黑龙江省|[\u4e00-\u9fff]{2}省)', title)
    return match[1] if match else existing


def _region_check(candidate, region):
    if not candidate:
        return 'unknown'
    if not region or candidate == '全国':
        return 'candidate_only'
    if region.startswith(candidate) or region == candidate.removesuffix('市').removesuffix('省'):
        return 'candidate_only'
    # A city or district alone does not establish that it lies outside the province.
    question_province = _region_candidate(region, None)
    return 'different_candidate' if question_province and question_province != candidate else 'unknown'


def _context(conduct_date, query_date, region, procedure_stage, *, saved=False):
    for value in (conduct_date, query_date):
        if value and date.fromisoformat(value).isoformat() != value:
            raise ValueError('日期使用 YYYY-MM-DD')
    if len(region) > 100 or len(procedure_stage) > 100:
        raise ValueError('适用范围过长')
    # Earlier receipts hashed these exact strings, including surrounding whitespace.
    if not saved:
        region, procedure_stage = region.strip(), procedure_stage.strip()
    return dict(conduct_date=conduct_date or None, query_date=query_date or None,
                region=region or None, procedure_stage=procedure_stage or None)


def search_laws(root, query, *, limit=4, cursor=None, conduct_date='', query_date='', region='', procedure_stage=''):
    context = _context(conduct_date, query_date, region, procedure_stage)
    if not isinstance(query, str) or not 1 <= len(query.strip()) <= 200 or type(limit) is not int or not 1 <= limit <= 8:
        raise ValueError('请提供 1–200 字查询和 1–8 条结果')
    root = Path(root)
    manifest = current_generation(root)
    result = dict(state='not_ready' if root.exists() else 'not_configured', matches=[], context=context,
                  next_cursor=None, legal_status='unverified')
    if not manifest:
        return result
    generation = manifest['generation_id']
    normalized = unicodedata.normalize('NFKC', query.strip())
    names, sections, blocked, reviews = _catalog_titles(root.absolute(), generation)
    title_versions = names.get(_title_key(normalized))
    target = None if title_versions else _named_article(normalized, names)
    row_groups=None
    if title_versions or target or _title_key(normalized) in blocked:
        title, match, _ = target or (normalized, None, False)
        row_groups, following = _exact(root, generation, title, match, title_versions or names.get(_title_key(title)), limit, cursor, reviews)
        rows=[row for group in row_groups for row in group]
        if match and not rows and not cursor:
            # A known repeal can guide follow-up research even if the repealed text is absent.
            related = _relations(title, match[0])
            if related:
                result['related_sources'] = [{k:r[k] for k in ('relation','target','source_title','source_position',
                                                               'official_url','verified_scope')} for r in related]
            versions = names.get(_title_key(title), {})
            labels = _labels(match)
            missing = [entry for rid in sorted({span.record for span in versions.values()})
                       for entry in reviews.get(rid, {}).get('numbering', ()) if entry['article'] in labels]
            if missing:
                result['numbering_notes'] = missing
        hits = [dict(title=r['title'], start=r['start'], article=r['article'], role=r['fragment_role'], ambiguous=bool(r['ambiguous']),
                     region_candidate=r['province'], version_id=r['version_id'],
                     locator=_locator(generation, r['record_id'], r['fragment_id'])) for r in rows]
        state = 'ready'
    else:
        page = service.search(root, d.LibraryQuery(kind='law_markdown', text=query, limit=limit, cursor=cursor))
        if page.generation_id != generation:
            raise ValueError('LIBRARY_GENERATION_STALE')
        candidates = []
        for h in page.hits:
            owner = _owner(sections, h.record_id, h.match_start or 0)
            if owner and h.match_end is not None and h.match_end > owner.end:
                continue
            review = reviews.get(h.record_id, {})
            if h.match_field == 'title' and review.get('status') == 'misfiled':
                if any(_title_key(t) not in _title_key(review['heading']) for t in query.split()):
                    continue
            candidates.append(h)
        hits = [dict(title=h.title, start=h.match_start or 0, article=h.article, role=h.fragment_role, ambiguous=h.ambiguous, snippet=h.snippet,
                     region_candidate=h.fields.get('region_candidate'), version_id=h.version_id,
                     locator=_locator(generation, h.record_id, h.fragment_id)) for h in candidates]
        with closing(_database(root, generation)) as db:
            for hit, item in zip(candidates, hits):
                if hit.fragment_id is None:
                    continue
                unit = db.execute('SELECT start,core_end FROM units WHERE unit_id=?', (hit.fragment_id,)).fetchone()
                item['start'] = unit['start']
                if hit.match_start is None:
                    continue
                item['locator']['offset'] = max(0, hit.match_start - unit['start'] - 60)
                if hit.match_end > unit['core_end']:
                    neighbor = db.execute('SELECT fragment_id FROM units WHERE record_id=? AND start=? AND fragment_id IS NOT NULL',
                                          (hit.record_id, unit['core_end'])).fetchone()
                    if neighbor:
                        item['continuation_locator'] = _locator(generation, hit.record_id, neighbor['fragment_id'])
        state, following = page.state, page.next_cursor
    for hit in hits:
        record = get_record(root, hit['locator']['record_id'])
        if record.version_id != hit['version_id']:
            raise ValueError('INDEX_VERSION_MISMATCH')
        if hit['ambiguous'] and hit['role'] == 'article_candidate' and hit['locator']['fragment_id']:
            original, _, _, _ = _checked_original(root, record.record_id, record.version_id, hit['locator']['fragment_id'])
            fragment = original.fragment
            hit['source_line'] = fragment.line_start
            hit['opening'] = ' '.join(original.text[fragment.start:min(fragment.end, fragment.start + 150)].split())[:64]
        span = _owner(sections, record.record_id, hit.pop('start'))
        review = reviews.get(record.record_id, {})
        hit['title'] = span.title if span else review.get('heading', hit['title'])
        if span and span.role=='support':
            hit['instrument_role']='support'
        note = _title_note(review, span)
        if note:
            hit['source_title_note'] = note
        hit['version_candidate'] = {
            'format': record.fields.get('source_format') or record.kind,
            'filename_date_candidate': record.fields.get('filename_date_candidate'),
            'reported_promulgation_date': record.fields.get('reported_promulgation_date'),
            'reported_effective_date': record.fields.get('reported_effective_date'),
            'reported_status': record.fields.get('reported_status'),
            'legal_status': 'unverified',
        }
        if review.get('equivalent_edition_group'):
            fmt=hit['version_candidate']['format']
            hit.update(equivalent_edition_group=review['equivalent_edition_group'],published=review['published'],
                       source_label='GitHub 结构化法规' if fmt=='upstream_law_json' else '政府公布原件' if fmt.startswith('official_') else '本地法规原件')
        related = _relations(hit['title'], hit['article'])
        if related:
            hit['related_sources'] = [{'relation':row['relation'], 'title':row['source_title']} for row in related]
        amendment = next((row for row in related if row['relation'] == 'amends'), None)
        if amendment:
            hit['check_amendment'] = amendment['source_title']
        hit['region_candidate'] = _region_candidate(hit['title'], hit['region_candidate'])
        hit['region_check'] = _region_check(hit['region_candidate'], context['region'])
        for key in ('locator', 'continuation_locator'):
            if key in hit:
                hit[key].update({name: value for name, value in context.items() if value})
    if row_groups is not None:
        merged=[]
        offset=0
        for group in row_groups:
            members=hits[offset:offset+len(group)]
            offset+=len(group)
            if len(members)>1:
                members.sort(key=lambda hit: ({'政府公布原件':0,'本地法规原件':1,'GitHub 结构化法规':2}[hit['source_label']],hit['locator']['record_id']))
                merged.append(dict(members[0],equivalent_sources=members))
            else:
                merged.append(members[0])
        hits=merged
    _current(root, generation)
    result.update(state=state, matches=hits, next_cursor=following, generation_id=generation,
                  coverage=manifest['coverage'], coverage_status='active_generation_only', notice='候选资料。按定位读取原句后才可引用。效力、地域和个案适用待核对。')
    if target and target[2]:
        result['notice'] = '按法名和条号定位。附加词与法条的对应、效力及适用须读回核对。'
    blocked_note = blocked.get(_title_key(target[0] if target else normalized))
    if blocked_note:
        result['notice'] = blocked_note + '已排除这份错名原件。'
    if result.get('numbering_notes'):
        result['notice'] = ' '.join(entry['note'] for entry in result['numbering_notes'])
    if target and target[1]:
        labels = _labels(target[1])
        for span in names.get(_title_key(target[0]), {}).values():
            content = reviews.get(span.record, {}).get('content')
            if content and any(label in content['articles'] for label in labels):
                result['notice'] = content['note']
                break
    return result


def _related_reads(root, generation, relations, context):
    """Return candidates in this generation. Each range still requires its own read and receipt."""
    candidates, damaged = [], []
    for row in relations:
        source = row.get('local_source')
        if not source:
            continue
        record_id = _hash(['qx-library-v1', 'zip-' + source['archive_sha256'], source['file_sha256'], 1])
        with closing(_database(root, generation)) as db:
            indexed = db.execute("SELECT version_id FROM units WHERE unit_id=? AND record_id=? AND kind='law_markdown'",
                                 (record_id, record_id)).fetchone()
            if not indexed:
                continue
            try:
                original, fragments, _, _ = _checked_original(root, record_id, indexed['version_id'], None)
                links = []
                for span in source['ranges']:
                    start, end = span['start'], span['end']
                    fragment = next((f for f in fragments if f.start <= start < end <= f.end), None)
                    if (not fragment or end - start > 1200 or
                            digest(original.text[start:end].encode()) != span['text_sha256'] or
                            not db.execute('SELECT 1 FROM units WHERE unit_id=? AND record_id=? AND version_id=?',
                                           (fragment.fragment_id, record_id, indexed['version_id'])).fetchone()):
                        raise ValueError('LAW_RELATION_RANGE_INVALID')
                    locator = _locator(generation, record_id, fragment.fragment_id, start - fragment.start)
                    if fragment == fragments[0]:
                        # read_law without a fragment reads the first fragment of this fixed record.
                        del locator['fragment_id']
                    locator.update(limit=end - start, **{k: v for k, v in context.items() if v})
                    links.append(dict(position=span['position'], locator=locator))
                candidates.extend(links)
            except (OSError, ValueError):
                damaged.append(dict(title=row['source_title'], reason='relation_source_unavailable'))
    return {key: value for key, value in (('related_reads', candidates), ('missing_evidence', damaged)) if value}


def _official_comparison(original, fragment, start, end, provenance):
    for row in _registry()['relations']:
        source = row.get('local_source')
        if (not source or original.source.sha256 != source['file_sha256'] or
                original.source.batch_id != 'zip-' + source['archive_sha256']):
            continue
        for span in source['ranges']:
            if (start, end) == (span['start'], span['end']):
                if digest(original.text[start:end].encode()) != span['text_sha256']:
                    raise ValueError('LAW_VERIFICATION_SNAPSHOT_MISMATCH')
                evidence = [row['evidence'][i] for i in span['official_evidence']]
                return dict(comparison=span['comparison'], official_url=row['official_url'],
                            official_snapshot_sha256=row['official_snapshot_sha256'],
                            official_fetch_utc=row['official_fetch_utc'],
                            official_position=' / '.join(e['official_position'] for e in evidence))
    for item in _registry()['items']:
        if (item['file_sha256'], item['article'], item['fragment_sha256']) != (
                original.source.sha256, fragment.article, fragment.text_sha256):
            continue
        label, lower, upper = item['label_start'], item['body_start'], item['body_end']
        if original.source.kind == 'law_json':
            # The original register predates chapter headings. Re-anchor only at the
            # exact JSON field verified against the source bytes and fragment above.
            if any(provenance[key] != item[key] for key in ('commit', 'source_path', 'json_pointer')):
                continue
            label, lower, upper = fragment.start, provenance['view_text_start'], provenance['view_text_end']
        body = original.text[lower:upper]
        if digest(body.encode()) != item['body_sha256']:
            raise ValueError('LAW_VERIFICATION_SNAPSHOT_MISMATCH')
        # Only the identified official span is checked. A later heading or annex is outside it.
        if (end <= label or start >= upper or original.text[start:min(end, label)].strip() or
                original.text[max(start, upper):end].strip()):
            return None
        return {key: item[key] for key in ('comparison', 'official_url', 'official_snapshot_sha256',
                                            'official_position', 'official_fetch_utc', 'official_body_sha256')}
    return None


def _quality(original, fragment, start, end, attachments, report_start, source_title):
    record = original.record
    flags = list(record.warnings)
    if report_start is not None and end > report_start:
        flags.append('draft_review_material' if start >= report_start else 'mixed_normative_and_draft')
    if attachments:
        flags.append('external_attachment_not_in_text')
    if fragment.ambiguous or fragment.role != 'article_candidate':
        flags.append(fragment.role if not fragment.ambiguous else 'ambiguous_article')
    relations = _relations(source_title, fragment.article)
    if (any(r['relation'] == 'amends' and r['target'] == '中华人民共和国刑法第一百六十五条' for r in relations)
            and '董事、经理' in original.text[fragment.start:fragment.end]):
        flags.append('older_wording_incomplete_for_current_rule')
    # Keep raw snapshot spans in the bundled verification register; the tool returns compact evidence.
    relations = [{k:r[k] for k in ('relation','target','source_title','source_position','effective_from',
                                     'official_url','official_snapshot_sha256','verified_scope')} for r in relations]
    return dict(legal_status='unverified', support_status='unverified', applicability_status='unverified',
                flags=flags, relations=relations, missing_attachment_count=len(attachments))


def _hash(value):
    return digest(canonical(value).encode('utf-8'))


def _context_hash(context):
    if any(value and value.strip() for value in context.values()):
        return _hash(['qx-law-read-context-v1', context])
    return None


def read_law_range(root, generation_id, record_id, fragment_id=None, offset=0, limit=LAW_READ_MAX_CHARS, *,
                   conduct_date='', query_date='', region='', procedure_stage='', bind_context=False, continue_document=False):
    context = _context(conduct_date, query_date, region, procedure_stage)
    if type(bind_context) is not bool:
        raise ValueError('bind_context 必须是布尔值')
    # The optional wire flag predates automatic binding; callers cannot disable it.
    context_hash = _context_hash(context)
    if not re.fullmatch('[a-f0-9]{32}', generation_id) or not re.fullmatch('[a-f0-9]{64}', record_id):
        raise ValueError('法规定位无效')
    if fragment_id is not None and not re.fullmatch('[a-f0-9]{64}', fragment_id):
        raise ValueError('片段定位无效')
    if type(offset) is not int or offset < 0:
        raise ValueError('读取范围无效：保留原 locator（含 fragment_id）和日期，offset 应为非负整数；从头读可省略 offset。')
    if type(limit) is not int or not 1 <= limit <= LAW_READ_MAX_CHARS:
        raise ValueError(f'读取范围无效：保留原 locator（含 fragment_id）和日期，limit 须为 1–{LAW_READ_MAX_CHARS} 的整数；仅改正或省略 limit 后重试。')
    root = Path(root)
    _current(root, generation_id)
    # A guessed catalog record outside the active law generation cannot be read.
    with closing(_database(root, generation_id)) as db:
        row = db.execute("SELECT version_id FROM units WHERE unit_id=? AND record_id=? AND kind='law_markdown'",
                         (fragment_id or record_id, record_id)).fetchone()
    if not row:
        raise ValueError('LAW_NOT_IN_GENERATION')
    original, fragments, fields, _ = _checked_original(root, record_id, row['version_id'], fragment_id)
    fragment = original.fragment or next(iter(fragments), None)
    if not fragment or offset >= fragment.end - fragment.start:
        raise ValueError('LAW_RANGE_INVALID：offset 已超出可读条文。保留原 locator（含 fragment_id），从头读可省略 offset，续读请用 coverage.next。')
    start = fragment.start + offset
    _, sections, _, reviews = _catalog_titles(root.absolute(), generation_id)
    span = _owner(sections, record_id, start)
    review = reviews.get(record_id, {})
    source_title = span.title if span else review.get('heading', fields['title'])
    fields = dict(fields, title=source_title)
    end = min(fragment.end, start + limit, span.end if span else fragment.end)
    from cn_contract.library.law_article_text import article_chapter_boundary
    chapter = article_chapter_boundary(original.text, fragments, fragment) if original.source.kind == 'law_markdown' else None
    if chapter is not None:
        if start < chapter:
            end = min(end, chapter)
        else:
            # A full-document continuation can open the next chapter title. The
            # source fragment ID still verifies the unmodified physical range.
            fragment = fragment.model_copy(update={'article': None, 'role': 'paragraph'})
    attachments, report_start = law_quality_locations(original.text)
    if report_start is not None and start < report_start < end:
        end = report_start
    ref = _citation(original, generation_id, fragment, fields, start, end, 'metadata', None, None).model_dump(mode='json')
    if context_hash:
        ref['metadata']['context_sha256'] = context_hash
        ref['citation_id'] = citation_identity(ref)
    quality = _quality(original, fragment, start, end, attachments, report_start, source_title)
    from cn_contract.library.law_numbering_verified import WHOLE_LIST_EDITIONS, VERIFIED_MISSING_LABELS
    numbered_edition = WHOLE_LIST_EDITIONS.get(original.source.sha256)
    restored = VERIFIED_MISSING_LABELS.get(original.source.sha256, {}).get(fragment.start)
    if numbered_edition:
        quality['source_number_note'] = '压缩包原件以数字列表排版，条号已和国家法律法规数据库同版原件逐条核对。'
        quality['numbering_official_url'] = 'https://flk.npc.gov.cn/detail?id=' + numbered_edition['official_id']
    elif restored:
        quality['source_number_note'] = '压缩包原件漏印此处的条号。正文起止和整条文字已与同版公布文本核对。'
        quality['numbering_official_url'] = restored[1]
    elif fragment.article and fragment.role == 'article_candidate':
        marker = re.match(r'^[\s>#*_]*((\d{1,4})[.、．])', original.text[fragment.start:fragment.start+40])
        if marker and fragment.article == '第'+marker[2]+'条':
            quality['source_number_note'] = f'该条在收录原件中以“{marker[1]}”开头。'
    note = _title_note(review, span)
    if note:
        quality['source_title_note'] = note
    if span:
        quality['instrument_role'] = span.role
    from cn_contract.library.supplements import OFFICIAL_TEXT_VIEWS, official_edition
    official_view = original.record.fields.get('source_format') in OFFICIAL_TEXT_VIEWS
    if official_view:
        quality['official_text_source'] = True
    if attachments or official_view:
        edition = official_edition(root, original.record)
        if edition:
            quality['official_edition'] = edition
        elif official_view:
            raise ValueError('LAW_OFFICIAL_ORIGINAL_MISSING')
    candidate = _region_candidate(ref['title'], fields.get('region_candidate'))
    quality['context'] = context
    quality['region_check'] = _region_check(candidate, context['region'])
    amendment = next((r for r in quality['relations'] if r['relation'] == 'amends' and r['effective_from']), None)
    if amendment:
        quality['time_check'] = ('conduct_date_required' if not conduct_date else
                                 'conduct_before_amendment' if conduct_date < amendment['effective_from'] else
                                 'conduct_on_or_after_amendment')
    provenance = dict(source_kind=original.source.kind, file_sha256=original.source.sha256,
                      batch=original.source.batch_id, filename=fields.get('filename'))
    if original.source.kind == 'law_json':
        provenance['reported'] = {key.removeprefix('reported_'): value for key, value in original.record.fields.items()
                                  if key.startswith('reported_')}
        from cn_contract.library.json_laws import verify_origin
        provenance.update(verify_origin(root, original.record, fragment, original.text))
        plan=provenance.get('structure', {})
        code=provenance.get('structural_role')
        reference=provenance.get('number_reference')
        if plan.get('source_note'):
            quality['source_title_note']=plan['source_note']
        if code=='S':
            quality['source_number_note']='这是上游原件的编、章或节标题，可按章节路径核对。'
        elif code=='Q':
            quality['source_number_note']='这一段引用其他法规，所引号码不能作为当前文件的自有条号。'
        elif code=='P':
            quality['source_number_note']=('这一段是随正文收录的附件或印发信息。' if provenance['json_text_start']
                                           else '上游以“全文”保存本件，可按段落核对。')
        elif code=='U':
            quality['source_number_note']='上游提供了结构编号，尚未用独立原件确认。这里按原始段落显示。'
        elif code=='A' and reference=='issuing_court':
            quality['source_number_note']='上游原始字段漏印此条号，正文和条号已对照最高人民法院同版公布文本。'
            quality['numbering_official_url']=plan['issuing_court']['url']
        elif code=='A' and reference=='official':
            quality['source_number_note']='这一条的编号和正文位置已与国家法律法规数据库同版文件核对。'
            quality['numbering_official_url']='https://flk.npc.gov.cn/detail?id='+plan['official']['id']
        elif code=='A' and reference:
            quality['source_number_note']='这一条的编号和对应原句已与本地独立收录的法规原件核对。'

    quality['official_comparison'] = _official_comparison(original, fragment, start, end, provenance)
    following = None
    if end < fragment.end:
        if end != chapter or continue_document:
            following = _locator(generation_id, record_id, fragment.fragment_id, end - fragment.start)
    elif fragment.ordinal < len(fragments):
        upcoming = fragments[fragment.ordinal]
        # split_law can split one article into multiple consecutive 4,000-character fragments.
        if continue_document or (fragment.article and upcoming.article == fragment.article and not fragment.ambiguous
                                 and upcoming.start == end and end != chapter):
            following = _locator(generation_id, record_id, upcoming.fragment_id)
    locator_context = {name: value for name, value in context.items() if value}
    if context_hash:
        locator_context['bind_context'] = True
    if span and end >= span.end:
        following = None
        if not continue_document and end == report_start:
            # Historically an appended legislative report is offered as a separately marked source range.
            report = _owner(sections, record_id, end)
            if report and report.role == 'support':
                following = _locator(generation_id, record_id, report.unit)
    if following:
        following.update(locator_context)
        if continue_document:
            following['continue_document'] = True
    coverage = dict(start=start, end=end, fragment_start=fragment.start, fragment_end=fragment.end, next=following)
    receipt = dict(kind='law', schema_version=1, native_ref=ref, provenance=provenance,
                   quality=quality, coverage=coverage, scope='public_law', parser='harness-law-range-v1')
    receipt['receipt_sha256'] = _hash(receipt)
    followup = (_related_reads(root, generation_id, _relations(ref['title'], fragment.article), locator_context)
                if amendment else {})
    _current(root, generation_id)
    return dict(state='read', title=ref['title'], citation_label='LAW:' + ref['citation_id'],
                coverage=coverage, quality=quality, receipt=receipt, **followup)


def read_history(root, receipt):
    """Only for a receipt resolved by the host from its saved answer and authorized tool event."""
    saved = dict(receipt)
    checksum = saved.pop('receipt_sha256', None)
    if not checksum or checksum != _hash(saved) or saved.get('kind') != 'law' or saved.get('scope') != 'public_law':
        raise ValueError('LAW_HISTORY_RECEIPT_INVALID')
    ref = d.CitationRef.model_validate(saved['native_ref'])
    if ref.citation_id != citation_identity(ref.model_dump(mode='json')) or ref.kind != 'law_markdown':
        raise ValueError('LAW_HISTORY_CITATION_INVALID')
    if 'context_sha256' in ref.metadata:
        try:
            context = saved.get('quality').get('context')
            normalized = _context(**{key: value or '' for key, value in context.items()}, saved=True)
            if normalized != context or _context_hash(normalized) != ref.metadata['context_sha256']:
                raise ValueError('context mismatch')
        except (AttributeError, TypeError, ValueError):
            raise ValueError('LAW_HISTORY_CONTEXT_INVALID') from None
    source = get_source(root, ref.source_id)
    origin = saved['provenance']
    if (source.sha256 != ref.registered_source_sha256 or source.sha256 != ref.raw_sha256 or
            ref.source_id != _hash(['qx-library-source-v1', source.batch_id, source.kind, source.sha256]) or
            source.asset_key != source.sha256 + '/original' or origin.get('batch') != source.batch_id or
            origin.get('source_kind') != source.kind or origin.get('file_sha256') != source.sha256):
        raise ValueError('LAW_HISTORY_SOURCE_CHANGED')
    coverage = saved['coverage']
    lower, upper = coverage.get('fragment_start'), coverage.get('fragment_end')
    if ((ref.start, ref.end) != (coverage.get('start'), coverage.get('end')) or
            type(lower) is not int or type(upper) is not int or not 0 <= lower <= ref.start < ref.end <= upper):
        raise ValueError('LAW_HISTORY_RANGE_CHANGED')
    raw = read_asset(root, ref.source_id, 0, source.size)
    if source.kind == 'law_json':
        from cn_contract.library.json_laws import verify_frozen_quote
        verify_frozen_quote(raw, saved['provenance'], ref)
    elif source.kind == 'law_markdown':
        view = raw.decode('utf-8-sig')
        section_hash = digest(view[lower:upper].encode())
        if (upper > len(view) or ref.version_id != ref.body_sha256 or
                ref.record_id != _hash(['qx-library-v1', source.batch_id, source.sha256, 1]) or
                ref.fragment_id != _hash([ref.record_id, ref.version_id, lower, upper, section_hash]) or
                digest(view.encode()) != ref.body_sha256 or view[ref.start:ref.end] != ref.quote
                or 1 + view.count('\n', 0, ref.start) != ref.line_start
                or 1 + view.count('\n', 0, ref.end - 1) != ref.line_end):
            raise ValueError('LAW_HISTORY_QUOTE_CHANGED')
    else:
        raise ValueError('LAW_HISTORY_SOURCE_INVALID')
    return dict(state='historical_read', title=ref.title, text=ref.quote, native_ref=saved['native_ref'],
                coverage=saved['coverage'], quality=saved['quality'], provenance=saved['provenance'])

