"""Import a pinned chinese-law-dataset snapshot into the existing library catalog and FTS."""

from collections import Counter
import json
from pathlib import Path
import re

from ..domain import LibraryFragment, LibraryRecord
from .assets import MAX_READ, _register_source_in_transaction, read_asset
from .budget import check_budget
from .catalog import canonical, checked_path, connection, digest, get_record, get_source, validate_locations, writer_lock
from .law_sections import ARTICLE, article_number as _number, law_fields

REPOSITORY = 'https://github.com/lttxzmj/chinese-law-dataset'
VIEW_VERSION = 'qx-law-json-article-view-v1'
CHECKED_VIEW = 'qx-law-json-checked-view-v2'
SLUG = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
COMMIT = re.compile(r'[0-9a-f]{40}')


def _id(parts):
    return digest(canonical(parts).encode('utf8'))


def _sha(text):
    return digest(text.encode('utf8'))


def _unique_keys(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('JSON_DUPLICATE_KEY')
    return obj


def _parse(raw):
    return json.loads(raw, object_pairs_hook=_unique_keys)


def _keys_list(value):
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def load_document(raw):
    document = _parse(raw)
    if not isinstance(document, dict) or not isinstance(document.get('id'), str) or not SLUG.fullmatch(document['id']):
        raise ValueError('JSON_LAW_ID')
    if not isinstance(document.get('title'), str) or not document['title'].strip():
        raise ValueError('JSON_LAW_TITLE')
    ids, orders = set(), set()
    for key, count_key in [('sections', 'sectionCount'), ('articles', 'articleCount')]:
        entries = document.get(key)
        if not isinstance(entries, list) or type(document.get(count_key)) is not int or len(entries) != document[count_key]:
            raise ValueError('JSON_DOCUMENT_COUNT_MISMATCH')
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError('JSON_ENTRY_TYPE')
            identity, order = entry.get('id'), entry.get('order')
            if not isinstance(identity, str) or not identity.strip() or type(order) is not int or order < 0:
                raise ValueError('JSON_ENTRY_ID_OR_ORDER')
            if identity in ids or order in orders:
                raise ValueError('JSON_DUPLICATE_ID_OR_ORDER')
            ids.add(identity)
            orders.add(order)
            if not _keys_list(entry.get('path')):
                raise ValueError('JSON_SECTION_PATH')
            if key == 'sections':
                if type(entry.get('level')) is not int or entry['level'] < 1 or not isinstance(entry.get('title'), str):
                    raise ValueError('JSON_SECTION_INVALID')
            else:
                if not isinstance(entry.get('displayNumber'), str) or not 0 < len(entry['displayNumber'].strip()) <= 160:
                    raise ValueError('JSON_ARTICLE_LABEL')
                if not isinstance(entry.get('text'), str) or not entry['text'].strip():
                    raise ValueError('JSON_ARTICLE_EMPTY')
                if entry.get('articleNumber') is not None and type(entry['articleNumber']) is not int:
                    raise ValueError('JSON_ARTICLE_NUMBER')
    return document


def _ordered(document):
    return sorted(enumerate(document['articles']), key=lambda item: item[1]['order'])


def _line(article, code='A'):
    # Non-normative labels such as “全文” and uncorroborated upstream numbers are metadata.
    return article['displayNumber'] + ' ' + article['text'] if code == 'A' else article['text']


def _section_entry(section):
    return {'id':section['id'], 'text':section['title'], 'displayNumber':'', 'articleNumber':None,
            'path':section['path'], 'order':section['order'], 'level':section['level']}


def _layout_rows(document, plan):
    rows=list(enumerate(document['articles']))
    if plan and plan.get('include_sections'):
        rows.extend((~i,_section_entry(section)) for i,section in enumerate(document['sections']) if section['title'])
    return sorted(rows, key=lambda row:row[1]['order'])


def render_view(document, fields=None):
    plan = json.loads((fields or {}).get('json_structure') or 'null')
    return '\n'.join(_line(row, ('S' if i<0 else plan['codes'][i]) if plan else 'A')
                     for i,row in _layout_rows(document,plan))


def _entries(index_raw):
    rows = _parse(index_raw)
    if not isinstance(rows, list):
        raise ValueError('JSON_INDEX_FORMAT')
    result = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get('slug'), str) or not SLUG.fullmatch(row['slug']):
            raise ValueError('JSON_INDEX_SLUG')
        if row['slug'] in result:
            raise ValueError('JSON_INDEX_DUPLICATE_SLUG')
        result[row['slug']] = row
    return result


def _match_index(document, entry):
    if (document['id'], document['title']) != (entry['slug'], entry.get('title')):
        raise ValueError('JSON_INDEX_ID_OR_TITLE')
    for key in ('articleCount', 'sectionCount'):
        if type(entry.get(key)) is not int or entry[key] != document[key]:
            raise ValueError('JSON_INDEX_COUNT_MISMATCH')


def _record(document, source, index, commit, entry, view, plan=None):
    path = 'laws/' + document['id'] + '.json'
    candidates, _ = law_fields(Path(document['title'] + '.md'), '')
    # JSON views have their own versioning. Changes to the Markdown splitter do not apply.
    fields = {key: candidates[key] for key in (
        'filename_date_candidate', 'region_candidate', 'issuer_candidate', 'source_url', 'source_url_candidate',
        'effective_from', 'effective_to', 'legal_status', 'series_id', 'series_status')}
    fields.update(title=document['title'], filename=path.split('/')[-1], source_format='upstream_law_json',
                  view_kind='derived_article_text', repository=REPOSITORY, commit=commit, source_path=path,
                  index_source_id=index.source_id, index_sha256=index.sha256, reported_output_path=entry.get('outputPath'),
                  reported_source_paths=canonical(document['source']) if document.get('source') is not None else None,
                  license='CC0-1.0')
    for source_key, field in [('status', 'status'), ('officialId', 'official_id'), ('category', 'category'),
                              ('effectiveDate', 'effective_date'), ('promulgationDate', 'promulgation_date'),
                              ('issuingAuthority', 'issuing_authority')]:
        fields['reported_' + field] = document.get(source_key) or None
    version_parts = [VIEW_VERSION, REPOSITORY, commit, path, source.sha256, index.sha256]
    if plan is not None:
        fields['json_structure'] = canonical(plan)
        fields['json_view_version'] = CHECKED_VIEW
        version_parts = [CHECKED_VIEW, *version_parts[1:], _sha(fields['json_structure'])]
    return LibraryRecord(record_id=_id(['qx-library-v1', source.batch_id, source.sha256, 1]),
                         source_id=source.source_id, ordinal=1, kind='law_markdown', byte_start=0,
                         byte_end=source.size, raw_sha256=source.sha256, body_sha256=_sha(view),
                         version_id=_id(version_parts),
                         fields=fields, warnings=('source_reported_unverified', 'derived_json_view'),
                         body_status='body_present_unverified' if view else 'catalog_only')


def _pieces(document, plan):
    """Pure layout for checked-v2 and unsegmented v1 JSON. Offsets address the frozen view."""
    at, line = 0, 1
    for i, article in _layout_rows(document,plan):
        reported = article['displayNumber']
        code = ('S' if i<0 else plan['codes'][i]) if plan else 'A'
        prefix = reported + ' ' if code == 'A' else ''
        text = article['text']
        starts = [[0, reported if code == 'A' else None, code, None]]
        if plan and i>=0:
            starts.extend(plan.get('pieces', {}).get(str(i), ()))
        for j, (pos, label, kind, witness) in enumerate(starts):
            until = starts[j+1][0] if j+1<len(starts) else len(text)
            if not (0 <= pos < until <= len(text)):
                raise ValueError('JSON_SEGMENT_RANGE_INVALID')
            head = prefix if not j else ''
            start = at + (len(prefix) + pos if j else 0)
            value = head + text[pos:until]
            yield i, article, kind, label, start, line, pos, until, len(head), value, witness
            line += value.count('\n')
        at += len(prefix) + len(text) + 1
        line += 1


def _owner(owners, position):
    return next((name for start,name in reversed(owners) if start <= position), None)


def instrument_spans(record, fragments):
    plan=json.loads(record.fields.get('json_structure') or '{}')
    owners=plan.get('owners',())
    if not owners:return []
    end=max(f.end for f in fragments if f is not None)
    return [dict(start=start,end=owners[i+1][0] if i+1<len(owners) else end,title=name,role='instrument')
            for i,(start,name) in enumerate(owners)]


def _fragments(document, record):
    plan = json.loads(record.fields.get('json_structure') or 'null')
    entries = list(_pieces(document,plan))
    owners=(plan or {}).get('owners',())
    labels = Counter((_owner(owners,row[4]),row[3]) for row in entries if row[2] == 'A')
    for ordinal, (i, article, code, label, start, line, pos, until, head, value, witness) in enumerate(entries,1):
        end = start + len(value)
        text_hash = _sha(value)
        fragment = LibraryFragment(fragment_id=_id([record.record_id, record.version_id, start, end, text_hash]),
            record_id=record.record_id, version_id=record.version_id, ordinal=ordinal, start=start,
            end=end, line_start=line, line_end=line + value.count('\n'), text_sha256=text_hash,
            role={'A':'article_candidate','C':'contents_candidate','Q':'quoted_candidate'}.get(code,'paragraph'),
            article=label, ambiguous=bool(label and labels[(_owner(owners,start),label)] > 1))
        reported = article['displayNumber']
        match = ARTICLE.fullmatch(reported)
        main, sub = match.groups() if match else (None, None)
        pointer = f'/articles/{i}/text' if i>=0 else f'/sections/{~i}/title'
        proof = {'json_pointer': pointer, 'external_id': article['id'],
                 'article_sha256': _sha(article['text']), 'display_number': reported,
                 'main_number': _number(main) if main else None, 'sub_number': _number(sub) if sub else None,
                 'reported_article_number': article.get('articleNumber'), 'path': article['path'],
                 'order': article['order'], 'view_start': start, 'view_line_start': line,
                 'view_text_start': start + head, 'view_text_end': end}
        if plan:
            which=plan['proof_for'][i] if i>=0 and not pos else 0
            proof.update(structural_role=code, json_text_start=pos,json_text_end=until,
                         segment_sha256=_sha(article['text'][pos:until]), resolved_number=label,
                         number_reference=witness or (plan['references'][which-1] if which else None))
        yield fragment, proof


def _snapshot_bytes(snapshot, name, lock):
    info = lock.get('files', {}).get(name)
    if not isinstance(info, dict) or not re.fullmatch('[a-f0-9]{64}', str(info.get('sha256', ''))):
        raise ValueError('JSON_SNAPSHOT_FILE_NOT_PINNED')
    path = checked_path(snapshot / name)
    if not path.is_file():
        raise ValueError('JSON_FILE_MISSING')
    if path.stat().st_size > MAX_READ:
        raise ValueError('JSON_FILE_TOO_LARGE')
    raw = path.read_bytes()
    if digest(raw) != info['sha256']:
        raise ValueError('JSON_SNAPSHOT_HASH_MISMATCH')
    return raw


def import_snapshot(root: Path, snapshot_dir: Path, slugs=None, *, all_laws=False):
    """Register the selected laws or every law in the pinned index."""
    snapshot = checked_path(snapshot_dir)
    validate_locations(root, snapshot)
    lock = _parse(checked_path(snapshot / 'snapshot.json').read_bytes())
    if lock.get('repository') != REPOSITORY or not COMMIT.fullmatch(str(lock.get('commit', ''))):
        raise ValueError('JSON_SNAPSHOT_IDENTITY')
    commit = lock['commit']
    batch = 'law-dataset-' + commit
    if ((all_laws and slugs is not None) or (not all_laws and (not isinstance(slugs,(list,tuple)) or not slugs))):
        raise ValueError('JSON_EXPLICIT_SLUGS_REQUIRED')
    index_raw = _snapshot_bytes(snapshot, 'laws/index.json', lock)
    entries = _entries(index_raw)
    names = list(entries) if all_laws else list(dict.fromkeys(slugs))
    record_ids, issues, inserted = [], [], 0
    from .law_json_alignment import CorpusAlignment
    with writer_lock(root) as root, connection(root, writable=True) as db:
        check_budget(root, force=True)
        alignment = CorpusAlignment(root, db)
        db.execute('''CREATE TABLE IF NOT EXISTS json_law_articles(
            fragment_id TEXT PRIMARY KEY REFERENCES fragments(fragment_id), external_id TEXT NOT NULL,
            json_pointer TEXT NOT NULL, article_sha256 TEXT NOT NULL)''')
        index = _register_source_in_transaction(root, snapshot / 'laws/index.json', batch, 'law_json', db)
        if index.sha256 != digest(index_raw):
            raise ValueError('JSON_SNAPSHOT_HASH_MISMATCH')
        db.commit()
        for slug in names:
            try:
                if slug not in entries:
                    raise ValueError('JSON_SLUG_NOT_INDEXED')
                rel = 'laws/' + slug + '.json'
                raw = _snapshot_bytes(snapshot, rel, lock)
                document = load_document(raw)
                _match_index(document, entries[slug])
                source = _register_source_in_transaction(root, snapshot / rel, batch, 'law_json', db)
                if source.sha256 != digest(raw):
                    raise ValueError('JSON_SNAPSHOT_HASH_MISMATCH')
                plan = alignment.inspect(document, source.sha256)
                view = render_view(document, {'json_structure':canonical(plan)})
                record = _record(document, source, index, commit, entries[slug], view, plan)
                existing = db.execute('SELECT record_json FROM records WHERE record_id=?', (record.record_id,)).fetchone()
                prior_changed = bool(existing and LibraryRecord.model_validate_json(existing[0]) != record)
                if prior_changed:
                    prior = LibraryRecord.model_validate_json(existing[0])
                    old_plan = json.loads(prior.fields.get('json_structure') or 'null')
                    old_view = render_view(document, prior.fields)
                    if prior != _record(document, source, index, commit, entries[slug], old_view, old_plan):
                        raise ValueError('RECORD_REPLAY_MISMATCH')
                    db.execute('DELETE FROM json_law_articles WHERE fragment_id IN (SELECT fragment_id FROM fragments WHERE record_id=?)',(prior.record_id,))
                    db.execute('DELETE FROM fragments WHERE record_id=?',(prior.record_id,))
                    db.execute('UPDATE records SET record_json=? WHERE record_id=?',(record.model_dump_json(),prior.record_id))
                if not existing:
                    db.execute('INSERT INTO records VALUES(?,?,?,?,?)', (record.record_id, source.source_id,
                               1, source.sha256, record.model_dump_json()))
                if not existing or prior_changed:
                    for fragment, proof in _fragments(document, record):
                        db.execute('INSERT INTO fragments VALUES(?,?,?,?)', (fragment.fragment_id, record.record_id,
                                   fragment.ordinal, fragment.model_dump_json()))
                        db.execute('INSERT INTO json_law_articles VALUES(?,?,?,?)', (fragment.fragment_id,
                                   proof['external_id'], proof['json_pointer'], proof['article_sha256']))
                    db.execute("INSERT OR REPLACE INTO import_states VALUES(?,?,?,?,?)", (source.source_id, 2, source.size, '[]', 'complete'))
                db.commit()
                inserted += int(existing is None)
                record_ids.append(record.record_id)
            except (OSError, ValueError) as error:
                db.rollback()
                if str(error).startswith('LIBRARY_'):
                    raise
                issues.append({'slug': slug, 'reason': str(error)})
    return {'files': len(names), 'inserted': inserted, 'record_ids': record_ids, 'failed': len(issues), 'issues': issues}


def _source_bytes(root, source):
    if (source.kind != 'law_json' or source.asset_key != source.sha256 + '/original' or
            source.source_id != _id(['qx-library-source-v1', source.batch_id, source.kind, source.sha256])):
        raise ValueError('JSON_SOURCE_IDENTITY')
    return read_asset(root, source.source_id, 0, source.size)


def _verify(root, record, fragment, view):
    source = get_source(root, record.source_id)
    if source.kind != 'law_json':
        if record.fields.get('source_format') == 'upstream_law_json':
            raise ValueError('JSON_SOURCE_IDENTITY')
        return {}, ()
    commit = source.batch_id.removeprefix('law-dataset-')
    if source.batch_id != 'law-dataset-' + commit or not COMMIT.fullmatch(commit):
        raise ValueError('JSON_SOURCE_IDENTITY')
    doc = load_document(_source_bytes(root, source))
    index = get_source(root, record.fields.get('index_source_id'))
    if index.batch_id != source.batch_id:
        raise ValueError('JSON_INDEX_IDENTITY')
    entries = _entries(_source_bytes(root, index))
    if doc['id'] not in entries:
        raise ValueError('JSON_SLUG_NOT_INDEXED')
    _match_index(doc, entries[doc['id']])
    plan = json.loads(record.fields.get('json_structure') or 'null')
    body = render_view(doc, record.fields)
    expected = _record(doc, source, index, commit, entries[doc['id']], body, plan)
    if record != expected or (view is not None and view != body):
        raise ValueError('JSON_ORIGIN_MISMATCH')
    proof = {'repository': REPOSITORY, 'commit': commit, 'source_path': record.fields['source_path'],
             'file_sha256': source.sha256, 'source_format': 'upstream_law_json', 'view_kind': 'derived_article_text',
             'version_id': record.version_id, 'index_sha256': index.sha256, 'view_version': CHECKED_VIEW if plan else VIEW_VERSION}
    if plan:
        proof['structure'] = plan
    fragments = []
    found = fragment is None
    for item, origin in _fragments(doc, expected):
        fragments.append(item)
        if fragment is not None and item.fragment_id == fragment.fragment_id:
            if item != fragment or _sha(body[origin['view_text_start']:origin['view_text_end']]) != origin.get('segment_sha256', origin['article_sha256']):
                raise ValueError('JSON_POINTER_MISMATCH')
            with connection(root) as db:
                row = db.execute('SELECT external_id,json_pointer,article_sha256 FROM json_law_articles WHERE fragment_id=?',
                                 (fragment.fragment_id,)).fetchone()
            if row is None or tuple(row) != (origin['external_id'], origin['json_pointer'], origin['article_sha256']):
                raise ValueError('JSON_POINTER_MISMATCH')
            proof.update(origin)
            found = True
    if not found:
        raise ValueError('JSON_FRAGMENT_IDENTITY')
    return proof, tuple(fragments)


def verify_origin(root, record, fragment, view):
    """Check a pinned article against JSON bytes and the exact derived view."""
    return _verify(root, record, fragment, view)[0]


def provenance_for(root, record_id, fragment_id=None):
    record = get_record(root, record_id)
    fragment = None
    if fragment_id:
        with connection(root) as db:
            row = db.execute('SELECT fragment_json FROM fragments WHERE record_id=? AND fragment_id=?',
                             (record_id, fragment_id)).fetchone()
        if row is None:
            raise ValueError('JSON_FRAGMENT_IDENTITY')
        fragment = LibraryFragment.model_validate_json(row[0])
    return _verify(root, record, fragment, None)[0]


def checked_json_original(root, original, record_id, version_id, fragment_id):
    record = original.record
    actual_fragment = original.fragment.fragment_id if original.fragment else None
    if (record.record_id, record.version_id, actual_fragment) != (record_id, version_id, fragment_id):
        raise ValueError('LIBRARY_SOURCE_UNAVAILABLE')
    _, fragments = _verify(root, record, original.fragment, original.text)
    return original, fragments, record.fields, [record.fields['title'], Path(record.fields['source_path']).stem]


def verify_frozen_quote(raw: bytes, provenance: dict, ref) -> None:
    """Verify a saved v1 or v2 citation directly against its original JSON fields."""
    from ..assistant.citation_identity import citation_identity
    from ..domain import CitationRef

    ref = CitationRef.model_validate(ref.model_dump(mode='json') if isinstance(ref, CitationRef) else ref)
    file_hash = digest(raw)
    if not (file_hash == ref.raw_sha256 == ref.registered_source_sha256 == provenance.get('file_sha256')):
        raise ValueError('JSON_FROZEN_FILE_HASH')
    pointer = re.fullmatch(r'/(articles|sections)/(0|[1-9][0-9]*)/(text|title)', str(provenance.get('json_pointer', '')))
    view_version = provenance.get('view_version')
    if (not pointer or view_version not in ('qx-law-json-article-view-v1','qx-law-json-checked-view-v2') or
            (pointer[1],pointer[3]) not in {('articles','text'),('sections','title')} or
            pointer[1]=='sections' and view_version != 'qx-law-json-checked-view-v2'):
        raise ValueError('JSON_FROZEN_POINTER')
    document = _parse(raw)
    try:
        idx = int(pointer[2])
        i = idx if pointer[1]=='articles' else ~idx
        article = document['articles'][idx] if i>=0 else _section_entry(document['sections'][idx])
        label, text = article['displayNumber'], article['text']
        start, line = provenance['view_start'], provenance['view_line_start']
        commit, path = provenance['commit'], 'laws/' + document['id'] + '.json'
        index_hash = provenance['index_sha256']
    except (KeyError, IndexError, TypeError, OverflowError):
        raise ValueError('JSON_FROZEN_POINTER') from None
    if (type(start) is not int or start < 0 or type(line) is not int or line < 1 or
            not isinstance(commit, str) or not COMMIT.fullmatch(commit) or
            not isinstance(index_hash, str) or not re.fullmatch('[a-f0-9]{64}', index_hash)):
        raise ValueError('JSON_FROZEN_LOCATOR')
    checked = view_version == 'qx-law-json-checked-view-v2'
    code, resolved = 'A', label
    head = len(label) + 1
    value = label + ' ' + text
    if checked:
        structure = provenance.get('structure')
        if (not isinstance(structure, dict) or not isinstance(structure.get('codes'),str)
                or len(structure['codes']) != len(document['articles'])
                or not re.fullmatch(r'[AUCQP]*',structure['codes'])):
            raise ValueError('JSON_FROZEN_STRUCTURE')
        selected = next((row for row in _pieces(document,structure)
                         if row[0]==i and row[4]==start),None)
        if selected is None:
            raise ValueError('JSON_FROZEN_SEGMENT')
        _, _, code, resolved, _, actual_line, pos, until, head, value, witness = selected
        which = structure['proof_for'][i] if i>=0 and not pos else 0
        reference = witness or (structure['references'][which-1] if which else None)
        if (line != actual_line or provenance.get('structural_role') != code or
                provenance.get('json_text_start') != pos or provenance.get('json_text_end') != until or
                provenance.get('segment_sha256') != _sha(text[pos:until]) or
                provenance.get('resolved_number') != resolved or provenance.get('number_reference') != reference):
            raise ValueError('JSON_FROZEN_SEGMENT')
    end, batch = start + len(value), 'law-dataset-' + commit
    record_id = _id(['qx-library-v1', batch, file_hash, 1])
    parts = [view_version, REPOSITORY, commit, path, file_hash, index_hash]
    if checked:
        parts.append(_sha(canonical(structure)))
    version_id = _id(parts)
    fragment_id = _id([record_id, version_id, start, end, _sha(value)])
    numbering = ARTICLE.fullmatch(label)
    if (code == 'A' and not numbering or provenance.get('main_number') != (_number(numbering[1]) if numbering else None)
            or provenance.get('sub_number') != (_number(numbering[2]) if numbering and numbering[2] else None)):
        raise ValueError('JSON_FROZEN_NUMBER')
    title=(_owner(structure.get('owners',()),start) if checked else None) or document['title']
    if (provenance.get('repository') != REPOSITORY or provenance.get('source_path') != path or
            provenance.get('source_format') != 'upstream_law_json' or provenance.get('view_kind') != 'derived_article_text' or
            provenance.get('external_id') != article['id'] or provenance.get('article_sha256') != _sha(text) or
            provenance.get('display_number') != label or provenance.get('path') != article['path'] or
            provenance.get('order') != article['order'] or provenance.get('reported_article_number') != article.get('articleNumber') or
            provenance.get('view_text_start') != start + head or provenance.get('view_text_end') != end or
            provenance.get('version_id') != version_id or ref.title != title or
            ref.source_id != _id(['qx-library-source-v1', batch, 'law_json', file_hash]) or
            (ref.record_id, ref.version_id, ref.fragment_id, ref.article) != (record_id, version_id, fragment_id, resolved)):
        raise ValueError('JSON_FROZEN_LOCATOR')
    if not start <= ref.start < ref.end <= end:
        raise ValueError('JSON_FROZEN_RANGE')
    a, b = ref.start - start, ref.end - start
    if (value[a:b] != ref.quote or line + value.count('\n', 0, a) != ref.line_start or
            line + value.count('\n', 0, b - 1) != ref.line_end or
            ref.citation_id != citation_identity(ref.model_dump(mode='json'))):
        raise ValueError('JSON_FROZEN_QUOTE')

