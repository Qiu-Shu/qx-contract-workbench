"""Pinned public law fixtures and two synthetic project scopes for the legal suite."""
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import shutil
import sys
from uuid import uuid4

from knowledge import KnowledgeStore
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


SAMPLE_HASHES = {'54a55e11e1f025e93c0a21863eaf800f1458feb7ebbc6218f66a09633cff4db5',
                 'e48561dc3f95abb2fae83abb7208a60637596ab75e220e3c403d571101edd829'}
SNAPSHOT = 'f48860eb19ffa7e40b5a9f914e1aebaa094cd676'


def _verified_corpus(public, expected):
    from cn_contract.library.catalog import connection
    from cn_contract.library.index import current_generation
    from cn_contract.library.assets import file_hash

    generation = current_generation(public)
    with connection(public) as db:
        actual = {r[0] for r in db.execute('SELECT raw_sha256 FROM records')}
    if not generation or generation['coverage']['records'] != len(expected) or actual != expected or any(
            file_hash(public / 'assets' / key / 'original') != key for key in expected):
        raise ValueError('Expected pinned public law corpus')
    return {'generation_id':generation['generation_id'], 'original_sha256':sorted(expected)}


def public_corpus(harness, include_amendment=False):
    area = harness.parent / '.local/legal-kb'
    if not include_amendment:
        public = area / 'json-sample-library'
        return public, _verified_corpus(public, SAMPLE_HASHES)

    from cn_contract.library.index import activate_generation, build_generation
    from cn_contract.library.json_laws import import_snapshot
    from cn_contract.library.law_sections import import_laws

    registry = json.loads((harness/'bridge/law_verified_sources.json').read_text(encoding='utf-8'))
    source = next(r['local_source'] for r in registry['relations'] if r['target'] == '中华人民共和国刑法第一百六十五条'
                  and r['relation'] == 'amends' and r['source_title'] == '中华人民共和国刑法修正案（十二）')
    expected = SAMPLE_HASHES | {source['file_sha256']}
    public = area / 'k10-public-amendment-library'
    if not public.exists():
        # Publish a complete shared fixture once. The original two-law generation remains reproducible.
        with TemporaryDirectory(dir=area, prefix='k10-amendment-build-') as scratch:
            staging = Path(scratch) / 'library'
            inputs = Path(scratch) / 'input'
            inputs.mkdir()
            member = inputs / Path(source['archive_member']).name
            shutil.copyfile(area/'archives/law-library/assets'/source['file_sha256']/'original', member)
            laws = import_snapshot(staging, area/'upstream'/SNAPSHOT, ['civil-code', 'criminal-law'])
            amendment = import_laws(staging, member.parent, 'zip-'+source['archive_sha256'], members=[member])
            if laws['failed'] or amendment['failed']:
                raise ValueError('Public amendment corpus import failed')
            activate_generation(staging, build_generation(staging))
            _verified_corpus(staging, expected)
            try:
                staging.rename(public)
            except OSError:
                if not public.exists():
                    raise
    return public, _verified_corpus(public, expected)


@asynccontextmanager
async def knowledge_client(harness, workspace, spec, case_id, public):
    if spec['route'] == 'kb':
        for owner, text in ((case_id, spec['material']), ('synthetic-foreign', '付款凭证 QX_OTHER_CASE_991')):
            kb = KnowledgeStore(workspace, project=owner)
            doc = str(uuid4())
            source = kb.store.root / 'documents' / doc / '合成摘录.txt'
            source.parent.mkdir(parents=True)
            source.write_text(text, encoding='utf8')
            kb.register(doc, source.name)
            kb.index(doc)
    params = StdioServerParameters(command=sys.executable, args=[str(harness/'bridge/knowledge_server.py'),
        '--workspace', str(workspace)], env={'QX_LEGACY_ROOT':str(harness/'legacy'),
        'QX_LAW_LIBRARY_ROOT':str(public), 'PYTHONIOENCODING':'utf8', 'PYTHONDONTWRITEBYTECODE':'1'})
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        yield client
