"""Read published cases from the local law library without turning them into statutory authorities."""
import re
from contextlib import closing
import sqlite3
from urllib.parse import urlsplit

from cn_contract.domain import LibraryQuery
from cn_contract.library.catalog import canonical, digest
from cn_contract.library.index import current_generation, generation_path
from cn_contract.library.precedents import COLLECTIONS
from cn_contract.library.service import read_original, search
from cn_contract.ops.file_paths import sqlite_readonly_uri


def _source_url(fields):
    url = fields.get('source_url') or ''
    parsed = urlsplit(url)
    if (parsed.scheme in {'http','https'} and not parsed.username and not parsed.password
            and parsed.hostname in {'court.gov.cn','www.court.gov.cn','gongbao.court.gov.cn'}):
        return url
    return None


def search_precedents(root, query, collection, limit=8, cursor=None):
    if collection not in COLLECTIONS:
        raise ValueError('UNKNOWN_PRECEDENT_COLLECTION')
    if not isinstance(query,str) or len(query)>200 or type(limit) is not int or not 1<=limit<=50:
        raise ValueError('PRECEDENT_QUERY_INVALID')
    if root is None:
        return dict(state='not_configured',matches=[],next_cursor=None)
    page = search(root, LibraryQuery(text=query.strip(), kind='precedent_json', document_type=collection, limit=limit, cursor=cursor))
    matches = []
    for hit in page.hits:
        matches.append(dict(title=hit.title, collection=collection, source_url=_source_url(hit.fields),
            number=hit.fields.get('number'), case_no=hit.fields.get('case_no'), court=hit.fields.get('court'),
            published_at=hit.fields.get('published_at'), issue_year=hit.fields.get('issue_year'),
            issue_number=hit.fields.get('issue_number'), snippet=hit.snippet,
            locator=dict(generation_id=page.generation_id,record_id=hit.record_id,version_id=hit.version_id,start=max(0,(hit.match_start or 0)-60))))
    return dict(state=page.state, matches=matches, next_cursor=page.next_cursor)


def read_precedent_range(root, generation_id, record_id, version_id, start=0, limit=1800):
    if root is None:
        return dict(state='not_configured')
    if not all(isinstance(v,str) and re.fullmatch('[0-9a-f]{64}',v) for v in (record_id,version_id)):
        raise ValueError('PRECEDENT_LOCATOR_INVALID')
    if type(start) is not int or type(limit) is not int or start<0 or not 1<=limit<=12000:
        raise ValueError('PRECEDENT_RANGE_INVALID')
    manifest=current_generation(root)
    if not manifest or manifest['generation_id']!=generation_id:
        raise ValueError('STALE_GENERATION')
    dbpath=generation_path(root, generation_id)/'search.sqlite'
    with closing(sqlite3.connect(sqlite_readonly_uri(dbpath),uri=True)) as db:
        row=db.execute("SELECT 1 FROM units WHERE unit_id=? AND version_id=? AND kind='precedent_json'",(record_id,version_id)).fetchone()
        if not row:
            raise ValueError('NOT_A_PUBLIC_PRECEDENT')
    source=read_original(root,record_id,version_id)
    text=source.text
    if start>=len(text):
        raise ValueError('PRECEDENT_RANGE_INVALID')
    end=min(len(text),start+limit)
    passages=[]
    for row in source.raw_fields['ranges']:
        a,b=max(start,row['start']),min(end,row['end'])
        if a<b:
            passages.append(dict(label=row['label'],pointer=row['pointer'],start=a,end=b,
                value_start=a-row['start'],value_end=b-row['start'],text=text[a:b]))
    fields=source.record.fields
    if (source.source.kind!='precedent_json' or source.source.batch_id!='law-dataset-'+fields['commit']
            or source.source.sha256!=source.record.raw_sha256):
        raise ValueError('PRECEDENT_SOURCE_MISMATCH')
    quote=text[start:end]
    quote_sha=digest(quote.encode())
    receipt=dict(version_id=version_id,record_id=record_id,source_sha256=source.source.sha256,
        source_path=fields['source_path'],commit=fields['commit'],collection=fields['collection'],
        start=start,end=end,quote_sha256=quote_sha)
    return dict(state='read', title=fields['title'], collection=fields['collection'], text=quote,
        number=fields.get('number'), case_no=fields.get('case_no'), court=fields.get('court'),
        published_at=fields.get('published_at'), issue_year=fields.get('issue_year'), issue_number=fields.get('issue_number'),
        source_url=_source_url(fields), source_path=fields['source_path'], source_sha256=source.source.sha256,
        commit=fields['commit'], coverage=dict(start=start,end=end,next=dict(
            generation_id=generation_id,record_id=record_id,version_id=version_id,start=end) if end<len(text) else None),
        citation_label='CASE:'+digest(canonical(receipt).encode()), receipt=receipt, passages=passages)
