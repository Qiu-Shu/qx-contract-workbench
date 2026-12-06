"""Import published guiding and gazette cases, preserving the upstream JSON and paragraph pointers."""
import json
from pathlib import Path
import re

from ..domain import LibraryRecord
from .assets import _register_source_in_transaction
from .catalog import canonical, checked_path, connection, digest, validate_locations, writer_lock
from .json_laws import COMMIT, REPOSITORY, _snapshot_bytes, _unique_keys

COLLECTIONS = {'guiding_cases': 'guiding-cases', 'gazette_cases': 'gazette-cases'}
SECTIONS = {
    'guiding_cases': [('title','案名'), ('issuedLine','发布说明'), ('keywords','关键词'),
                      ('gist','裁判要点'), ('facts','基本案情'), ('result','裁判结果'),
                      ('reasoning','裁判理由'), ('relatedLaws','相关法条')],
    'gazette_cases': [('title','案名'), ('caseNumber','案号'), ('court','法院'),
                      ('docType','文书类型'), ('summary','数据集摘要'), ('body','裁判原文')],
}

def _identity(parts):
    return digest(canonical(parts).encode())

def _document(raw, collection):
    doc = json.loads(raw, object_pairs_hook=_unique_keys)
    pattern = r'guiding-[0-9]+' if collection == 'guiding_cases' else r'gazette-[0-9]{4}-[0-9]{2}-[a-z0-9]+'
    if collection not in COLLECTIONS or not isinstance(doc, dict) or not re.fullmatch(pattern, str(doc.get('id', ''))):
        raise ValueError('PRECEDENT_SOURCE_ID')
    if not isinstance(doc.get('title'), str) or not doc['title'].strip():
        raise ValueError('PRECEDENT_TITLE')
    narrative = ('gist','facts','result','reasoning') if collection=='guiding_cases' else ('body',)
    if not any(isinstance(doc.get(k),list) and any(isinstance(s,str) and s.strip() for s in doc[k]) for k in narrative):
        raise ValueError('PRECEDENT_BODY_MISSING')
    return doc

def _view(doc, collection):
    text_parts, ranges = [], []
    start = 0
    for key, label in SECTIONS[collection]:
        value = doc.get(key)
        if value is None:
            continue
        entries = enumerate(value) if isinstance(value, list) else [(None, value)]
        for index, text in entries:
            if not isinstance(text, str):
                raise ValueError('PRECEDENT_TEXT_FIELD')
            if not text:
                continue
            pointer = '/' + key if index is None else f'/{key}/{index}'
            end = start + len(text)
            ranges.append(dict(label=label, pointer=pointer, start=start, end=end))
            text_parts.append(text)
            start = end + 1
    return '\n'.join(text_parts), ranges

def _fields(doc, collection, commit, manifest_sha):
    return dict(title=doc['title'], collection=collection, document_type=collection,
                source_path=f"{COLLECTIONS[collection]}/{doc['id']}.json", commit=commit,
                repository=REPOSITORY, manifest_sha256=manifest_sha, source_url=doc.get('sourceUrl'),
                case_no=doc.get('caseNumber') or None, court=doc.get('court') or None,
                number=str(doc['number']) if doc.get('number') is not None else None,
                issue_year=str(doc['issueYear']) if doc.get('issueYear') is not None else None,
                issue_number=str(doc['issueNo']) if doc.get('issueNo') is not None else None,
                published_at=doc.get('publishedAt'), category=doc.get('category'), license='CC0-1.0')

def search_names(fields):
    if fields['collection'] == 'guiding_cases':
        number = fields['number']
        return [f'指导案例{number}号', f'指导性案例{number}号', f'指导案例第{number}号', f'指导性案例第{number}号']
    aliases = [f"最高人民法院公报{fields['issue_year']}年第{fields['issue_number']}期"]
    if fields['case_no']:
        aliases.append(fields['case_no'])
    return aliases

def _version(fields, raw_sha):
    return _identity(['precedent-json-v1', REPOSITORY, fields['commit'], fields['source_path'], raw_sha, fields['manifest_sha256']])

def decode_precedent(raw, record):
    fields = record.fields
    collection = fields['collection']
    doc = _document(raw, collection)
    if (_fields(doc, collection, fields['commit'], fields['manifest_sha256']) != fields
            or _version(fields, digest(raw)) != record.version_id):
        raise ValueError('PRECEDENT_VERSION_MISMATCH')
    text, ranges = _view(doc, collection)
    return text, {'ranges':ranges}

def import_precedents(root, snapshot):
    snapshot = checked_path(snapshot)
    validate_locations(root, snapshot)
    lock = json.loads(checked_path(snapshot/'snapshot.json').read_bytes(), object_pairs_hook=_unique_keys)
    commit = lock.get('commit')
    if lock.get('repository') != REPOSITORY or not COMMIT.fullmatch(str(commit)):
        raise ValueError('PRECEDENT_SNAPSHOT_IDENTITY')
    counts = {}
    batch = 'law-dataset-'+commit
    with writer_lock(root), connection(root, writable=True) as db:
        for collection, dirname in COLLECTIONS.items():
            manifest_path = dirname+'/manifest.json'
            manifest_bytes = _snapshot_bytes(snapshot, manifest_path, lock)
            manifest = json.loads(manifest_bytes, object_pairs_hook=_unique_keys)
            source = _register_source_in_transaction(root, snapshot/manifest_path, batch, 'precedent_json', db)
            if source.sha256 != digest(manifest_bytes):
                raise ValueError('PRECEDENT_MANIFEST_MISMATCH')
            members = sorted(name for name in lock['files'] if name.startswith(dirname+'/') and name!=manifest_path)
            expected = manifest['caseCount'] if collection=='guiding_cases' else manifest['count']
            if type(expected) is not int or expected<=0 or len(members)!=expected:
                raise ValueError('PRECEDENT_SNAPSHOT_COUNT')
            listed = {r['file']:r for r in manifest['cases']} if collection=='guiding_cases' else {}
            if collection=='guiding_cases' and set(listed)!={Path(n).name for n in members}:
                raise ValueError('PRECEDENT_MANIFEST_MEMBERS')
            for name in members:
                if not re.fullmatch(r'[a-z-]+/[a-z0-9-]+\.json', name):
                    raise ValueError('PRECEDENT_SNAPSHOT_PATH')
                raw = _snapshot_bytes(snapshot, name, lock)
                doc = _document(raw, collection)
                title_row = listed.get(Path(name).name)
                if Path(name).stem!=doc['id'] or (title_row and (title_row['id'],title_row['title'])!=(doc['id'],doc['title'])):
                    raise ValueError('PRECEDENT_MANIFEST_TITLE')
                asset = _register_source_in_transaction(root, snapshot/name, batch, 'precedent_json', db)
                if digest(raw)!=asset.sha256:
                    raise ValueError('PRECEDENT_SOURCE_MISMATCH')
                fields = _fields(doc, collection, commit, source.sha256)
                text, _ = _view(doc, collection)
                record = LibraryRecord(record_id=_identity(['qx-library-v1',batch,asset.sha256,1]),
                    source_id=asset.source_id, ordinal=1, kind='precedent_json', byte_start=0, byte_end=asset.size,
                    raw_sha256=asset.sha256, body_sha256=digest(text.encode()), version_id=_version(fields,asset.sha256),
                    fields=fields, body_status='body_present_unverified')
                row=db.execute('SELECT record_json FROM records WHERE record_id=?',(record.record_id,)).fetchone()
                if row:
                    if LibraryRecord.model_validate_json(row[0]) != record:
                        raise ValueError('PRECEDENT_REPLAY_MISMATCH')
                else:
                    db.execute('INSERT INTO records VALUES(?,?,?,?,?)',(record.record_id,asset.source_id,1,asset.sha256,record.model_dump_json()))
                    db.execute('INSERT INTO import_states VALUES(?,?,?,?,?)',(asset.source_id,2,asset.size,'[]','complete'))
            counts[collection]=len(members)
    return counts
