import copy

import pytest

from cn_contract.library.index import activate_generation, build_generation
from cn_contract.library.law_sections import import_laws
from legal_library_adapter import search_laws, read_law_range, read_history


def test_equivalent_editions_keep_unknown_dates_conflicts_and_duplicate_numbers_separate():
    from legal_library_adapter import _edition_rows, _link_equivalent_editions, _LawSpan
    ids=['upstream','local','old','another','ambiguous']
    spans={rid:_LawSpan(rid,'法名','法名',rid,0,None,'instrument') for rid in ids}
    names={'原法名':{'local':spans['local'],'old':spans['old']}}
    versions={rid:'latest' for rid in ids}
    reviews={}
    _link_equivalent_editions([
        ('upstream','latest','2018-03-11','["local"]'),('another','outdated','2018-03-11','["old"]')
    ],versions,spans,names,reviews)
    assert set(names['原法名'])=={'local','old','upstream'}
    assert set(reviews)=={'local','upstream'}
    def row(rid, ambiguous=False):
        return {'record_id':rid,'ambiguous':ambiguous}
    assert _edition_rows([row('local'),row('old'),row('upstream')],reviews)==[[row('local'),row('upstream')],[row('old')]]
    duplicated=[row('local',True),row('local',True),row('upstream')]
    assert _edition_rows(duplicated,reviews)==[[r] for r in duplicated]
    conflicting={}
    _link_equivalent_editions([('upstream','latest','2018-03-11','["local"]'),('another','latest','2024-05-03','["local"]')],
                             versions,spans,{},conflicting)
    assert not conflicting


def test_new_reads_bind_declared_context_regardless_of_flag_and_verify_history(law):
    import legal_library_adapter as adapter
    root, _ = law
    [hit] = search_laws(root, '刑法第17条之一')['matches']
    args = dict(hit['locator'], limit=18)
    old = read_law_range(root, **args)
    assert old == read_law_range(root, **args, bind_context=True)  # No declared context.

    def read(day, **extra):
        return read_law_range(root, **args, conduct_date=day, **extra)

    a, b = [read(day, bind_context=True) for day in ('2024-02-12', '2024-03-12')]
    assert a == read('2024-02-12') == read('2024-02-12', bind_context=False)
    assert b == read('2024-03-12') == read('2024-03-12', bind_context=False)
    assert len({a['citation_label'], b['citation_label'], old['citation_label']}) == 3
    assert read_law_range(root, **args, region=' ', procedure_stage='　') == old
    contexts = [{'query_date':'2024-02-12'}, {'region':'北京'}, {'procedure_stage':'北京'}]
    others = [read_law_range(root, **args, **ctx) for ctx in contexts]
    assert len({r['citation_label'] for r in [old, a, b, *others]}) == 6
    assert read_law_range(root, **args, region=' 北京 ', bind_context=False) == others[1]
    for row in others:
        assert read_history(root, row['receipt'])['quality']['context'] == row['quality']['context']
    assert a['receipt']['native_ref']['quote'] == b['receipt']['native_ref']['quote']
    for data in [a, b]:
        stamp = data['receipt']
        parsed = read_history(root, stamp)
        assert parsed['text'] == stamp['native_ref']['quote']
        assert parsed['quality']['context']['conduct_date'] == data['coverage']['next']['conduct_date']
        assert data['coverage']['next']['bind_context'] is True
        following = read_law_range(root, **data['coverage']['next'])
        assert following['receipt']['native_ref']['metadata']['context_sha256'] == stamp['native_ref']['metadata']['context_sha256']
    for context in [b['quality']['context'], None, {}, dict.fromkeys(a['quality']['context'])]:
        changed = copy.deepcopy(a['receipt'])
        changed['quality']['context'] = context
        changed.pop('receipt_sha256')
        changed['receipt_sha256'] = adapter._hash(changed)
        with pytest.raises(ValueError, match='CONTEXT'):
            read_history(root, changed)
    native = copy.deepcopy(a['receipt']['native_ref'])
    with pytest.raises(ValueError, match='CITATION_METADATA_INVALID'):
        adapter.d.CitationRef.model_validate({**native, 'kind': 'case_csv'})
    for invalid in [None, '', 'not-a-digest', 'A' * 64]:
        native['metadata']['context_sha256'] = invalid
        with pytest.raises(ValueError, match='CITATION_CONTEXT_INVALID'):
            adapter.d.CitationRef.model_validate(native)


def test_read_law_range_contract_and_recovery(law, monkeypatch):
    import asyncio
    import json
    from pathlib import Path
    from types import SimpleNamespace
    from mcp.server.mcpserver.exceptions import ToolError
    import knowledge_server

    root, _ = law
    monkeypatch.setattr(knowledge_server, 'library', SimpleNamespace(workspace=root.parent))
    monkeypatch.setenv('QX_LAW_LIBRARY_ROOT', str(root))
    [hit] = search_laws(root, '刑法第17条之一', conduct_date='2024-02-12')['matches']
    locator = {**hit['locator'], 'bind_context': True}

    async def check_wire():
        tool = next(t for t in await knowledge_server.mcp.list_tools() if t.name == 'read_law')
        catalog = Path(__file__).resolve().parents[1] / 'plugins/lazy-mcp/catalogs/qx_knowledge.json'
        lazy = next(t for t in json.loads(catalog.read_bytes())['tools'] if t['name'] == 'read_law')
        assert tool.input_schema == lazy['inputSchema'] and tool.description == lazy['description']
        params = tool.input_schema['properties']
        assert (params['limit']['type'], params['limit']['minimum'], params['limit']['maximum'], params['limit']['default']) == ('integer', 1, 1200, 1200)
        assert (params['offset']['type'], params['offset']['minimum'], params['offset']['default']) == ('integer', 0, 0)
        for limit in (0, 1201, 1600):
            with pytest.raises(ToolError) as exc:
                await knowledge_server.mcp.call_tool('read_law', {**locator, 'limit': limit})
            assert all(part in str(exc.value) for part in ('fragment_id', 'limit', '1200', '省略'))
        # The existing MCP int annotation accepts lossless integer coercion before the adapter.
        for offset, limit in [('0', '1200'), (0.0, 1200.0)]:
            result = await knowledge_server.mcp.call_tool('read_law', {**locator, 'offset': offset, 'limit': limit})
            assert not result.is_error

    asyncio.run(check_wire())
    for invalid in ({'limit': 1600}, {'limit': True}, {'offset': -1}):
        with pytest.raises(ValueError, match='fragment_id'):
            read_law_range(root, **{**locator, **invalid})
    raw = read_law_range(root, **locator)
    assert raw == read_law_range(root, **{**locator, 'limit': 1200})
    next_piece = read_law_range(root, **raw['coverage']['next'])
    for result in (raw, next_piece, read_law_range(root, **{**locator, 'limit': 1})):
        assert result['receipt']['native_ref']['fragment_id'] == locator['fragment_id']
        assert result['quality']['context']['conduct_date'] == '2024-02-12'
    with pytest.raises(ValueError, match=r'LAW_RANGE_INVALID.*coverage.next'):
        read_law_range(root, **{**locator, 'offset': 999999})


def test_copyable_citation_uses_exact_read_range_and_full_id(law):
    from knowledge_server import with_citation_lines
    root, _ = law
    found = search_laws(root, '刑法第165条')
    assert 'citation_line' not in with_citation_lines(found)
    row = with_citation_lines(read_law_range(root, **found['matches'][0]['locator']))
    quote = row['receipt']['native_ref']['quote'].strip('\r\n')
    assert row['citation_line'] == f"「{quote}」 {row['citation_label']}"
    ref = 'KB:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:1:abcdef123456:abcdef1234567890'
    def chunk(text):
        return {'receipt': {'kind':'kb'}, 'citation':ref, 'text':text}
    chunks = [chunk('原文含“内引号”。'), chunk('第一行\n第二行'), chunk('长' * 321)]
    assert with_citation_lines({'chunks':chunks})['chunks'][0]['citation_line'] == f'「原文含“内引号”。」 {ref}'
    assert all('citation_line' not in c for c in chunks[1:])


def test_multiline_law_offers_only_unique_literal_visible_lines_and_pairs_each_date(tmp_path):
    from knowledge_server import with_citation_lines
    src = tmp_path / 'source'
    src.mkdir()
    law_text = ('第一条 本文保留原件的"直引号"。\r\n\r\n"第二段文本也保留引号。"\r\n'
                '重复原句。\r\n重复原句。\r\n\r\n含有[伪链接](https://example.invalid)。\r\n'
                '有隐藏\u202e方向标记。\r\n原文「引号」内另有标记。\r\n第二条 文本结束。')
    (src / '合成核验法.md').write_bytes(law_text.encode())
    root = tmp_path / 'library'
    import_laws(root, src, 'citation-fixture')
    activate_generation(root, build_generation(root))
    hit, = search_laws(root, '合成核验法第一条')['matches']
    ids = []
    for day in ('2024-02-12', '2024-03-12'):
        result = read_law_range(root, **hit['locator'], conduct_date=day)
        original = copy.deepcopy(result['receipt'])
        row = with_citation_lines(result)
        ref = row['citation_label']
        ids.append(ref)
        origin = read_history(root, original)['text']
        assert row['receipt'] == original
        assert row['citation_context'] == {'conduct_date':day, 'reference':ref}
        assert 'citation_line' not in row
        lines = ['第一条 本文保留原件的"直引号"。','"第二段文本也保留引号。"']
        assert row['citation_lines'] == [f'「{line}」 {ref}' for line in lines]
        for line in lines:
            assert line in origin and origin.index(line) == origin.rindex(line)
    assert ids[0] != ids[1]
    clipped = read_law_range(root, **hit['locator'], limit=law_text.index('第二段文本') + 3)
    clipped_lines = with_citation_lines(clipped)['citation_lines']
    assert len(clipped_lines) == 1 and '第一条' in clipped_lines[0]
    no_date = read_law_range(root, **hit['locator'])
    assert 'citation_context' not in with_citation_lines(copy.deepcopy(no_date))
    assert 'citation_lines' not in with_citation_lines(search_laws(root, '合成核验法第一条'))
    no_date['receipt']['receipt_sha256'] = '0' * 64
    assert 'citation_lines' not in with_citation_lines(no_date)


@pytest.fixture()
def law(tmp_path):
    folder = tmp_path / 'sources'
    folder.mkdir()
    (folder / '中华人民共和国刑法_20201226.md').write_text(
        '第一百六十五条　国有公司、企业的董事、经理利用职务便利。\n'
        '第十七条之一　' + '抵押担保时效。' * 275 + '尾部例外。\n', encoding='utf-8')
    root = tmp_path / 'library'
    import_laws(root, folder, 'zip-test')
    activate_generation(root, build_generation(root))
    return root, folder


def test_repeated_article_labels_expose_distinct_source_lines_and_openings(tmp_path):
    source, root = tmp_path / 'input', tmp_path / 'library'
    source.mkdir()
    (source / '同号示例条例.md').write_text('第一条 初始条文。\n第二条 甲项内容。\n第二条 乙项内容。\n第三条 其他。', encoding='utf-8')
    import_laws(root, source, 'duplicate-label-fixture')
    activate_generation(root, build_generation(root))
    matches = search_laws(root, '同号示例条例第二条')['matches']
    assert [(h['source_line'], h['opening']) for h in matches] == [(2,'第二条 甲项内容。'), (3,'第二条 乙项内容。')]
    for hit in matches:
        row = read_law_range(root, **hit['locator'])
        assert 'ambiguous_article' in row['quality']['flags']
        assert row['receipt']['native_ref']['line_start'] == hit['source_line']
        assert row['receipt']['native_ref']['quote'].strip() == hit['opening']


def test_desktop_browses_same_version_across_article_boundaries(law):
    root, folder = law
    hit = search_laws(root, '刑法第165条')['matches'][0]
    locator = hit['locator']
    assert read_law_range(root, **locator)['coverage']['next'] is None
    quotes = []
    locator = {**locator, 'continue_document': True}
    while locator:
        row = read_law_range(root, **locator)
        ref = row['receipt']['native_ref']
        assert ref['record_id'] == hit['locator']['record_id']
        quotes.append(ref['quote'])
        locator = row['coverage']['next']
    assert ''.join(quotes).encode() == next(folder.glob('*.md')).read_bytes()


def test_older_generation_without_article_index_remains_readable(law):
    import json
    import sqlite3
    from contextlib import closing
    from cn_contract.library.assets import file_hash
    from cn_contract.library.index import current_generation, generation_path
    root, _ = law
    manifest = current_generation(root)
    generation = manifest['generation_id']
    path = generation_path(root, generation) / 'search.sqlite'
    with closing(sqlite3.connect(path)) as db:
        db.execute('DROP INDEX ix_units_law_article')
    manifest.update(index_mtime_ns=path.stat().st_mtime_ns, index_bytes=path.stat().st_size, index_sha256=file_hash(path))
    path.with_name('manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
    activate_generation(root, generation)
    before = path.read_bytes()
    [hit] = search_laws(root, '刑法第165条')['matches']
    row = read_law_range(root, **hit['locator'])
    assert read_history(root, row['receipt'])['text'].startswith('第一百六十五条')
    assert path.read_bytes() == before


def test_exact_search_read_and_history(law):
    root, folder = law
    result = search_laws(root, '刑法第17条之一')
    assert result['state'] == 'ready' and len(result['matches']) == 1
    item = result['matches'][0]
    assert item['article'] == '第十七条之一' and 'receipt' not in item
    first = read_law_range(root, **item['locator'])
    assert first['receipt']['native_ref']['quote'].startswith('第十七条之一')
    assert first['coverage']['next']
    last = read_law_range(root, **first['coverage']['next'])
    assert '尾部例外' in last['receipt']['native_ref']['quote']
    assert last['coverage']['start'] == first['coverage']['end']
    assert not last['coverage']['next']
    receipt = first['receipt']
    (folder / '中华人民共和国刑法_20241201.md').write_text('第十七条之一　新文本。', encoding='utf-8')
    import_laws(root, folder, 'zip-test')
    activate_generation(root, build_generation(root))
    with pytest.raises(ValueError, match='STALE'):
        read_law_range(root, **item['locator'])
    versions = search_laws(root, '刑法第十七条之一', conduct_date='2024-02-12')['matches']
    assert len(versions) == 2
    short = [read_law_range(root, **r['locator'], limit=5)['receipt'] for r in versions]
    assert len({r['native_ref']['quote'] for r in short}) == 1
    assert len({r['native_ref']['version_id'] for r in short}) == 2
    assert len({r['native_ref']['citation_id'] for r in short}) == 2
    for r in short:
        assert read_history(root, r)['text'] == r['native_ref']['quote']
    assert read_history(root, receipt)['text'] == receipt['native_ref']['quote']
    from cn_contract.assistant.citation_identity import citation_identity
    from legal_library_adapter import _hash

    damaged = copy.deepcopy(receipt)
    damaged['native_ref']['record_id'] = 'e' * 64
    damaged['native_ref']['citation_id'] = citation_identity(damaged['native_ref'])
    damaged.pop('receipt_sha256')
    damaged['receipt_sha256'] = _hash(damaged)
    with pytest.raises(ValueError, match='HISTORY_QUOTE_CHANGED'):
        read_history(root, damaged)
    fake = copy.deepcopy(receipt)
    fake['native_ref']['start'] += 1
    with pytest.raises(ValueError):
        read_history(root, fake)
    (root / 'assets' / receipt['native_ref']['raw_sha256'] / 'original').write_bytes(b'lost')
    with pytest.raises(ValueError):
        read_history(root, receipt)


def test_amendment_and_query_context(law):
    root, _ = law
    result = search_laws(root, '刑法第165条', conduct_date='2020-01-02',
                         query_date='2026-11-30', region='上海', procedure_stage='审查起诉')
    item = result['matches'][0]
    assert result['context']['conduct_date'] != result['context']['query_date']
    read = read_law_range(root, **item['locator'])
    assert read['quality']['relations'][0]['effective_from'] == '2024-03-01'
    assert read['quality']['time_check'] == 'conduct_before_amendment'
    for date, expected in [(None, 'conduct_date_required'), ('2024-03-01', 'conduct_on_or_after_amendment')]:
        candidate, = search_laws(root, '刑法第165条', conduct_date=date)['matches']
        assert read_law_range(root, **candidate['locator'])['quality']['time_check'] == expected
    assert read['quality']['legal_status'] == 'unverified'
    assert read['receipt']['native_ref']['support_status'] == 'unverified'
    assert search_laws(root, '刑法第999条')['matches'] == []
    assert search_laws(root.parent / 'missing', '担保')['state'] == 'not_configured'



def test_registered_relations_are_selected_by_title_and_article(tmp_path):
    folder, root = tmp_path / 'source', tmp_path / 'library'
    folder.mkdir()
    (folder / '中华人民共和国民法典.md').write_text(
        '第一千零四十二条　合成测试片段。\n第一千二百六十条　合成测试片段。', encoding='utf-8')
    (folder / '最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释(一).md').write_text(
        '第一条　合成测试片段。', encoding='utf-8')
    import_laws(root, folder, 'relation-test')
    activate_generation(root, build_generation(root))
    for query, expected in [('民法典第1042条', {'interprets', 'transitional'}),
                            ('民法典第1260条', {'repeals', 'transitional'}),
                            ('最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）第一条', {'interprets'})]:
        [candidate] = search_laws(root, query)['matches']
        evidence = read_law_range(root, **candidate['locator'])
        assert {r['relation'] for r in evidence['quality']['relations']} == expected
        assert evidence['quality']['applicability_status'] == 'unverified'
        assert evidence['quality']['official_comparison'] is None
    absent = search_laws(root, '合同法第1条')
    assert absent['matches'] == []
    [source] = absent['related_sources']
    assert source['relation'] == 'repeals' and source['source_title'] == '中华人民共和国民法典'


def test_amendment_links_require_pinned_source_and_exact_ranges(law, monkeypatch):
    import legal_library_adapter as adapter
    from cn_contract.library.catalog import digest
    root, _ = law
    amendment = '合成条款一。\n第二段。\n合成日期。'
    data = amendment.encode()
    folder = root.parent / 'amendment'
    folder.mkdir()
    path = folder / '中华人民共和国刑法修正案（十二）.md'
    path.write_bytes(data)
    registry = copy.deepcopy(adapter._registry())
    relation = next(r for r in registry['relations'] if r['relation'] == 'amends')
    pin = relation['local_source']
    pin['file_sha256'] = digest(data)
    pin['archive_sha256'] = 'a' * 64
    for span, original in zip(pin['ranges'], ('合成条款一。\n第二段。', '合成日期。')):
        span.update(start=amendment.index(original), end=amendment.index(original) + len(original),
                    text_sha256=digest(original.encode()))
    monkeypatch.setattr(adapter, '_registry', lambda: registry)

    def old(**options):
        hit, = search_laws(root, '刑法第165条', conduct_date='2024-03-01')['matches']
        return read_law_range(root, **hit['locator'], **options)

    import_laws(root, folder, 'unrelated-batch')
    activate_generation(root, build_generation(root))
    assert 'related_reads' not in old()
    # Provenance matters even when the comparison bytes are identical.
    import_laws(root, folder, 'zip-' + pin['archive_sha256'])
    activate_generation(root, build_generation(root))
    read = old()
    assert 'related_reads' not in read['receipt']
    links = read['related_reads']
    assert [r['position'] for r in links] == ['第一项', '第八项']
    for followup in old(bind_context=True)['related_reads']:
        assert followup['locator']['bind_context'] is True
        assert read_law_range(root, **followup['locator'])['receipt']['native_ref']['metadata']['context_sha256']
    for link, span in zip(links, pin['ranges']):
        args = link['locator']
        result = read_law_range(root, **args)
        assert result['quality']['context']['conduct_date'] == '2024-03-01'
        assert read_history(root, result['receipt'])['text'] == amendment[span['start']:span['end']]
        assert result['quality']['official_comparison']['official_position'].split(' / ') == [
            relation['evidence'][i]['official_position'] for i in span['official_evidence']]
        assert result['quality']['legal_status'] == result['quality']['support_status'] == 'unverified'
        assert read_law_range(root, **{**args, 'limit':1})['quality']['official_comparison'] is None

    pin['ranges'][1]['text_sha256'] = 'b' * 64
    assert 'related_reads' not in old() and old()['missing_evidence']
    with pytest.raises(ValueError, match='SNAPSHOT_MISMATCH'):
        read_law_range(root, **links[1]['locator'])
    (root / 'assets' / pin['file_sha256'] / 'original').write_bytes(b'damaged')
    assert old()['state'] == 'read' and old()['missing_evidence']
    with pytest.raises(ValueError):
        read_law_range(root, **links[0]['locator'])


def test_excerpt_request_comes_only_from_an_immutable_read(law):
    from knowledge_server import with_citation_lines
    root, _ = law
    result = search_laws(root, '刑法第165条')
    assert 'excerpt_request' not in with_citation_lines(result)
    row = with_citation_lines(read_law_range(root, **result['matches'][0]['locator']))
    assert row['excerpt_request'] == '【摘录:' + row['receipt']['receipt_sha256'][-12:] + '】'
    ref = 'KB:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:1:abcdef123456:abcdef1234567890'
    kb = dict(citation=ref, text='两行。\n第二行。',receipt=dict(kind='kb',citation=ref,snapshot_sha256='a'*64))
    assert with_citation_lines(kb)['excerpt_request'] == '【摘录:aaaaaaaaaaaa】'
    assert 'citation_line' not in kb
    assert 'excerpt_request' not in with_citation_lines(dict(text='目录', citation=ref))
