"""Offline control through the real search_law/read_law MCP tools, independent of the frozen model suite."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from lxml import html
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from legal_corpus import HARNESS, digest, file_hash, save_json
from legal_library_adapter import read_history


@asynccontextmanager
async def tool_client(library, workspace):
    params = StdioServerParameters(command=sys.executable, args=[str(HARNESS / 'bridge/knowledge_server.py'),
        '--workspace', str(workspace)], env={'QX_LAW_LIBRARY_ROOT': str(library), 'QX_LEGACY_ROOT': str(HARNESS / 'legacy'),
        'PYTHONIOENCODING': 'utf8', 'PYTHONDONTWRITEBYTECODE': '1'})
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        async def call(name, args):
            result = (await client.call_tool(name, args)).model_dump(mode='json', by_alias=True)
            assert not result['isError'], result['content']
            return result.get('structuredContent') or json.loads(result['content'][0]['text'])
        yield call


def compare_archive_and_publication(source, relation, archive, official):
    assert file_hash(archive) == source['archive_sha256']
    with ZipFile(archive) as packed:
        raw = packed.read(source['archive_member'])
    assert digest(raw) == source['file_sha256']
    archived = raw.decode('utf-8-sig')
    page = official.read_bytes()
    assert digest(page) == relation['official_snapshot_sha256']
    dom = html.fromstring(page.decode('utf8'))
    for span in source['ranges']:
        original = archived[span['start']:span['end']]
        assert digest(original.encode()) == span['text_sha256']
        paragraphs = []
        for i in span['official_evidence']:
            e = relation['evidence'][i]
            exact = page[e['official_byte_start']:e['official_byte_end']]
            assert digest(exact) == e['official_body_sha256']
            assert [s.strip() for s in dom.xpath(e['official_position'])] == [exact.decode()]
            paragraphs.append(exact.decode())
        published = '\n'.join(paragraphs)
        if span['comparison'] == 'exact':
            assert original == published
        else:
            assert span['comparison'] == 'normalized_whitespace_and_quotes'
            assert ''.join(original.split()).translate(str.maketrans('“”', '""')) == ''.join(published.split()).translate(str.maketrans('“”', '""'))
    return archived


async def control(args):
    registry = json.loads((HARNESS / 'bridge/law_verified_sources.json').read_bytes())
    relation, = [r for r in registry['relations'] if r['relation'] == 'amends']
    source = relation['local_source']
    archived = compare_archive_and_publication(source, relation, args.archive, args.official_snapshot)
    roots = (args.two_law_root, args.law_root)
    before = [file_hash(root / 'current.json') for root in roots]
    report = {'route':'stdio MCP search_law → read_law(old version) → read_law(related locator) → native receipt read_history',
              'model_calls':0, 'lawyer_review':False, 'official':{k:relation[k] for k in
                  ('official_url', 'official_snapshot_sha256', 'official_fetch_utc', 'evidence')},
              'archive_source':source, 'controls':[]}
    with TemporaryDirectory() as tmp:
        for root in roots:
            joint = root == args.law_root
            async with tool_client(root, tmp) as call:
                search = await call('search_law', dict(query='刑法第165条', limit=4, conduct_date='2024-02-29',
                    query_date='2026-11-30', region='全国', procedure_stage='审查起诉'))
                assert search['coverage']['records'] == (17184 if joint else 2)
                assert len(search['matches']) == (2 if joint else 1)
                case = dict(source_count=search['coverage']['records'], generation=search['generation_id'],
                            old_reads=[], amendment_reads=[], pinned_history_checks=0)
                for hit in search['matches']:
                    read = await call('read_law', hit['locator'])
                    old = read['receipt']
                    assert '董事、经理' in old['native_ref']['quote'] and '其他公司、企业' not in old['native_ref']['quote']
                    assert read['quality']['time_check'] == 'conduct_before_amendment'
                    assert read['quality']['applicability_status'] == read['quality']['legal_status'] == 'unverified'
                    assert read_history(root, old)['text'] == old['native_ref']['quote']
                    assert 'older_wording_incomplete_for_current_rule' in read['quality']['flags']
                    assert read['quality']['relations'][0]['effective_from'] == '2024-03-01'
                    case['pinned_history_checks'] += 1
                    case['old_reads'].append(old)
                    if not joint:
                        assert 'related_reads' not in read and 'missing_evidence' not in read
                        continue
                    assert [x['position'] for x in read['related_reads']] == ['第一项', '第八项']
                    if case['amendment_reads']:
                        assert case['locators'] == read['related_reads']
                        continue
                    case['locators'] = read['related_reads']
                    for candidate, span in zip(case['locators'], source['ranges']):
                        follow = await call('read_law', candidate['locator'])
                        receipt = follow['receipt']
                        quote = archived[span['start']:span['end']]
                        assert receipt['native_ref']['quote'] == quote
                        assert (receipt['coverage']['start'], receipt['coverage']['end']) == (span['start'], span['end'])
                        assert receipt['provenance']['file_sha256'] == source['file_sha256']
                        comparison = follow['quality']['official_comparison']
                        assert comparison['comparison'] == span['comparison']
                        assert comparison['official_position'].split(' / ') == [
                            relation['evidence'][i]['official_position'] for i in span['official_evidence']]
                        assert follow['quality']['context'] == old['quality']['context']
                        assert follow['quality']['applicability_status'] == follow['quality']['support_status'] == 'unverified'
                        assert read_history(root, receipt)['text'] == quote
                        case['pinned_history_checks'] += 1
                        case['amendment_reads'].append(receipt)
                    changed, date_clause = [r['native_ref']['quote'] for r in case['amendment_reads']]
                    assert '其他公司、企业的董事、监事、高级管理人员违反法律、行政法规规定' in changed
                    assert '致使公司、企业利益遭受重大损失' in changed
                    assert date_clause == '八、本修正案自2024年3月1日起施行。'
                on_date = await call('read_law', {**search['matches'][0]['locator'], 'conduct_date':'2024-03-01'})
                assert on_date['quality']['time_check'] == 'conduct_on_or_after_amendment'
                case['date_boundary_checks'] = ['2024-02-29', '2024-03-01']
                case['fact_date_reads'] = []
                for fact_date, time_check in [('2024-02-12', 'conduct_before_amendment'),
                                              ('2024-03-12', 'conduct_on_or_after_amendment')]:
                    for hit in search['matches']:
                        read = await call('read_law', {**hit['locator'], 'conduct_date':fact_date})
                        quality = read['quality']
                        assert quality['context'] == {**search['context'], 'conduct_date':fact_date}
                        assert quality['time_check'] == time_check
                        row = dict(old_citation=read['citation_label'], old_receipt_sha256=read['receipt']['receipt_sha256'],
                                   source_kind=read['receipt']['provenance']['source_kind'], context=quality['context'],
                                   time_check=quality['time_check'], effective_from=quality['relations'][0]['effective_from'],
                                   applicability=quality['applicability_status'], related_reads=[])
                        for link in read.get('related_reads', []):
                            item = await call('read_law', link['locator'])
                            assert item['quality']['context'] == quality['context']
                            assert read_history(root, item['receipt'])['text'] == item['receipt']['native_ref']['quote']
                            row['related_reads'].append(dict(position=link['position'], citation=item['citation_label'],
                                receipt_sha256=item['receipt']['receipt_sha256'], context=item['quality']['context']))
                        assert len(row['related_reads']) == (2 if joint else 0)
                        case['fact_date_reads'].append(row)
                report['controls'].append(case)
    assert before == [file_hash(root / 'current.json') for root in roots]
    report.update(active_manifests_before_after=before, passed=True)
    save_json(args.output, report)
    print([(x['source_count'], len(x['old_reads']), len(x['amendment_reads']), x['pinned_history_checks'])
           for x in report['controls']])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('law-root', 'two-law-root', 'archive', 'official-snapshot', 'output'):
        parser.add_argument('--' + option, required=True, type=Path)
    asyncio.run(control(parser.parse_args()))
