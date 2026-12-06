import pytest

from cn_contract.library.index import build_generation, activate_generation
from cn_contract.library.law_sections import import_laws
from legal_library_adapter import search_laws, read_law_range, read_history


@pytest.fixture()
def catalog(tmp_path):
    sources, root = tmp_path / 'texts', tmp_path / 'library'
    sources.mkdir()
    # One occurrence crosses split_law's 4,000-character boundary exactly.
    text = '第一条　'.ljust(3998, '甲') + '抵押担保需要登记。'
    (sources / '四川省合成条例_20220101.md').write_text(text, encoding='utf-8')
    (sources / '云南省合成条例.md').write_text('第一条　土地抵押。\n关于《合成条例（草案）》的说明\n'
                                           '审议时提出不同意见。![无法定位图](missing.png)', encoding='utf-8')
    import_laws(root, sources, 'fictional')
    activate_generation(root, build_generation(root))
    return root


def test_cross_fragment_candidate_and_both_receipts(catalog):
    result = search_laws(catalog, '抵押担保', region='广东省')
    item, = result['matches']
    assert item['region_candidate'] == '四川省' and item['region_check'] == 'different_candidate'
    left = read_law_range(catalog, **item['locator'])
    right = read_law_range(catalog, **item['continuation_locator'])
    assert left['quality']['region_check'] == 'different_candidate'
    assert (left['receipt']['native_ref']['quote'] + right['receipt']['native_ref']['quote']).endswith('抵押担保需要登记。')
    assert left['coverage']['end'] == right['coverage']['start']


@pytest.mark.parametrize(('region', 'expected'), [
    ('四川省成都市', 'candidate_only'), ('四川', 'candidate_only'), ('成都市', 'unknown')])
def test_region_candidates_preserve_uncertainty(catalog, region, expected):
    [hit] = search_laws(catalog, '四川省合成条例第一条', region=region)['matches'][:1]
    assert hit['region_check'] == expected
    assert read_law_range(catalog, **hit['locator'])['quality']['region_check'] == expected


def test_draft_role_and_missing_visual(catalog):
    result = search_laws(catalog, '云南省合成条例第一条')
    first = read_law_range(catalog, **result['matches'][0]['locator'])
    assert first['quality']['missing_attachment_count'] == 1
    assert '审议时' not in first['receipt']['native_ref']['quote']
    assert first['coverage']['next']
    second = read_law_range(catalog, **first['coverage']['next'])
    assert '审议时' in second['receipt']['native_ref']['quote']
    assert 'draft_review_material' in second['quality']['flags']


@pytest.fixture
def numbered_catalog(tmp_path):
    sources, root = tmp_path / 'numbered', tmp_path / 'library'
    sources.mkdir()
    for date, text in [('20220101','旧文'), ('20230101','第二来源文本')]:
        (sources / f'中华人民共和国合成测试法_{date}.md').write_text(
            '第十七条　正文。\n第十七条之一　附号。\n第一百六十五条　'+text+'。', encoding='utf-8')
    (sources / '合成对照法.md').write_text('第一百六十五条　另法同条号码。', encoding='utf-8')
    (sources / '合成公约.md').write_text('第一百六十五条　独立公约条文。', encoding='utf-8')
    (sources / '最高人民法院关于适用《合成测试法》的解释(一).md').write_text('第一条　解释适用范围。', encoding='utf-8')
    import_laws(root, sources, 'numbered')
    activate_generation(root, build_generation(root))
    return root


@pytest.mark.parametrize('query', [
    '合成测试法第165条 非法经营同类营业罪',
    '《中华人民共和国合成测试法》第一百六十五条非法经营同类营业罪',
    '非法经营同类营业罪 合成测试法 第１６５条',
    '合成测试法 非法经营同类营业罪 第一百六十五条',
    '非法经营同类营业罪 第165条 《合成测试法》',
    '非法经营同类营业罪《合成测试法》第165条',
])
def test_named_article_stays_bound_to_law_and_versions(numbered_catalog, query):
    def identity(result):
        return [(h['title'], h['article'], h['version_id'], h['locator']) for h in result['matches']]
    plain = search_laws(numbered_catalog, '合成测试法第165条')
    assert len(plain['matches']) == 2
    result = search_laws(numbered_catalog, query)
    assert identity(result) == identity(plain)
    assert '附加词' in result['notice']
    first = search_laws(numbered_catalog, query, limit=1)
    second = search_laws(numbered_catalog, query, limit=1, cursor=first['next_cursor'])
    assert identity(first) + identity(second) == identity(plain)


def test_wrong_law_competing_targets_and_added_article(numbered_catalog):
    assert not search_laws(numbered_catalog, '不存在法第165条 旧文')['matches']
    assert not search_laws(numbered_catalog, '不存在公约第165条 旧文')['matches']
    [treaty] = search_laws(numbered_catalog, '合成公约第165条 独立')['matches']
    assert treaty['title'] == '合成公约'
    for query in ['合成测试法第165条 合成对照法', '《合成测试法》第17条 合成对照法第165条']:
        with pytest.raises(ValueError, match='分别检索'):
            search_laws(numbered_catalog, query)
    added = search_laws(numbered_catalog, '合成测试法 第17条之一 附号')
    assert len(added['matches']) == 2
    assert all(h['article']=='第十七条之一' for h in added['matches'])


def test_digit_sequence_does_not_resolve_to_last_digit(numbered_catalog):
    matches = search_laws(numbered_catalog, '合成测试法 第一六五条 罪名')['matches']
    assert len(matches) == 2 and {h['article'] for h in matches} == {'第一百六十五条'}


def test_nested_law_name_is_part_of_the_interpretation_title(numbered_catalog):
    title = '最高人民法院关于适用《合成测试法》的解释(一)'
    for query in [title+'第一条', '适用范围 '+title+'第1条', title+'第1条 适用范围']:
        [hit] = search_laws(numbered_catalog, query)['matches']
        assert hit['title'] == title and hit['article'] == '第一条'
    with pytest.raises(ValueError, match='分别检索'):
        search_laws(numbered_catalog, title+'第1条 《合成对照法》')


def test_build_interruption_keeps_published_generation(catalog, monkeypatch):
    from cn_contract.library import index

    root = catalog
    old = index.current_generation(root)['generation_id']
    before = {p.name for p in (root / 'generations').iterdir()}
    budget = index.check_budget

    def exhausted(path, *, force=False):
        if not force:
            raise ValueError('LIBRARY_DISK_BUDGET')
        return budget(path, force=True)

    monkeypatch.setattr(index, 'check_budget', exhausted)
    with pytest.raises(ValueError, match='DISK_BUDGET'):
        build_generation(root, batch_size=1)
    pending, = {p.name for p in (root / 'generations').iterdir()} - before
    assert index.current_generation(root)['generation_id'] == old
    assert search_laws(root, '抵押')['matches']
    monkeypatch.setattr(index, 'check_budget', budget)
    assert build_generation(root, resume=pending, batch_size=1) == pending
    activate_generation(root, pending)
    assert index.current_generation(root)['generation_id'] == pending



def test_unbuilt_generation_and_timed_out_search_are_distinct(catalog, monkeypatch):
    from cn_contract.library import service
    from cn_contract.library.catalog import ensure_root

    pending = ensure_root(catalog.parent / 'pending', create=True)
    assert search_laws(pending, '抵押')['state'] == 'not_ready'
    empty = search_laws(catalog, '无此合成内容')
    assert empty['state'] == 'ready' and empty['matches'] == []

    def timed_out(*args):
        raise TimeoutError()

    monkeypatch.setattr(service, '_candidate_rows', timed_out)
    interrupted = search_laws(catalog, '抵押')
    assert interrupted['state'] == 'timeout' and interrupted['matches'] == []

def test_interpretation_with_article_numbers_in_its_name(tmp_path):
    folder, root = tmp_path / 'source', tmp_path / 'library'
    folder.mkdir()
    title = '合成机关关于《合成法》第十条、第十一条的批复'
    for date in ('20180101', '20240101'):
        (folder / f'{title}_{date}.md').write_text(f'第一条　合成批复正文（{date}）。', encoding='utf-8')
    (folder / '合成法.md').write_text('第十条　基础法规。\n第十一条　另一条。', encoding='utf-8')
    import_laws(root, folder, 'title-route')
    activate_generation(root, build_generation(root))
    for query in (title, '《'+title+'》', title.replace('《合成法》', '合成法')):
        first = search_laws(root, query, limit=1)
        second = search_laws(root, query, limit=1, cursor=first['next_cursor'])
        rows = first['matches'] + second['matches']
        assert [r['title'] for r in rows] == [title, title]
        assert len({r['version_id'] for r in rows}) == 2
        assert all('合成批复正文' in read_law_range(root, **r['locator'])['receipt']['native_ref']['quote'] for r in rows)
    for query in (title+'第一条', '《'+title+'》第１条', '适用范围 '+title+'第1条'):
        rows = search_laws(root, query)['matches']
        assert len(rows)==2 and all(r['title']==title and r['article']=='第一条' for r in rows)
    assert search_laws(root, title+'第十一条')['matches'] == []
    with pytest.raises(ValueError, match='分别检索'):
        search_laws(root, title+'第1条 《合成法》')

@pytest.mark.parametrize('encoding', ['utf-8', 'utf-8-sig'])
def test_filename_and_printed_heading_mismatch_is_provenance(tmp_path, monkeypatch, encoding):
    import hashlib
    import legal_library_adapter as adapter
    sources, root = tmp_path / 'texts', tmp_path / 'library'
    sources.mkdir()
    text = '乙市水务条例\n第一条　乙市合成条文。'
    raw = text.encode(encoding)
    (sources / '甲市会议条例.md').write_bytes(raw)
    import_laws(root, sources, 'misfiled')
    activate_generation(root, build_generation(root))
    review = {'filename_title': '甲市会议条例', 'heading': '乙市水务条例', 'status': 'misfiled'}
    registry = dict(adapter._registry(), source_titles={hashlib.sha256(raw).hexdigest():review})
    monkeypatch.setattr(adapter, '_registry', lambda: registry)
    for query in ('甲市会议条例','甲市会议条例第一条'):
        result = search_laws(root, query)
        assert result['matches'] == [] and '乙市水务条例' in result['notice']
    for query in ('乙市水务条例','乙市水务条例第一条','合成条文'):
        [hit] = search_laws(root, query)['matches'][:1]
        assert hit['title'] == '乙市水务条例' and '甲市会议条例' in hit['source_title_note']
        res = read_law_range(root, **hit['locator'])
        assert res['receipt']['native_ref']['title'] == hit['title']
        assert res['quality']['source_title_note'] == hit['source_title_note']

def test_same_number_in_different_instruments_is_scoped(tmp_path):
    sources, root = tmp_path / 'src', tmp_path / 'law'
    sources.mkdir()
    (sources / '合成甲条例.md').write_text(
        '合成甲条例\n（2020年通过）\n第一条 甲案。\n第二条 甲尾。\n'
        '合成乙条例\n（2021年通过）\n第一条 乙案。\n第二条 乙尾。', encoding='utf8')
    (sources / '合成丙条例.md').write_text(
        '承办公告\n（2020年通过）\n公告事项。\n合成丙条例\n（2021年通过）\n第一条 丙案。', encoding='utf8')
    import_laws(root, sources, 'collection')
    activate_generation(root, build_generation(root))
    for name,word in [('合成甲条例','甲案'),('合成乙条例','乙案'),('合成丙条例','丙案')]:
        [header] = search_laws(root, name)['matches']
        assert read_law_range(root, **header['locator'])['title'] == name
        [hit] = search_laws(root, name+'第一条')['matches']
        res = read_law_range(root, **hit['locator'])
        assert res['receipt']['native_ref']['title'] == name and word in res['receipt']['native_ref']['quote']
    [last] = search_laws(root,'合成甲条例第二条')['matches']
    assert read_law_range(root, **last['locator'], continue_document=True)['coverage']['next'] is None
    assert search_laws(root, '甲尾 合成乙条例')['matches'] == []
    same_law = search_laws(root, '甲案 甲尾')['matches']
    assert same_law and {h['title'] for h in same_law} == {'合成甲条例'}


def test_named_article_excludes_reference_tables_and_contents(tmp_path):
    sources, root = tmp_path / 'sources', tmp_path / 'law'
    sources.mkdir()
    (sources / '合成调整决定.md').write_text(
        '合成调整决定\n| 原规定 | 调整事项 |\n| 第四条 转引其他法规 | 调整事项 |', encoding='utf8')
    (sources / '合成目录条例.md').write_text(
        '合成目录条例\n目 录\n第四条 标题节选', encoding='utf8')
    import_laws(root, sources, 'references')
    activate_generation(root, build_generation(root))
    for title, phrase, role in [('合成调整决定', '转引其他法规', 'quoted_candidate'),
                                ('合成目录条例', '标题节选', 'contents_candidate')]:
        assert search_laws(root, title + '第四条')['matches'] == []
        assert any(hit['title'] == title and hit['role'] == role
                   for hit in search_laws(root, phrase)['matches'])


def test_source_bound_notice_for_missing_number(catalog, monkeypatch):
    import legal_library_adapter as adapter
    hit = search_laws(catalog, '四川省合成条例')['matches'][0]
    saved = read_law_range(catalog, **hit['locator'])['receipt']
    source_hash = saved['provenance']['file_sha256']
    note = dict(article='第二条', note='本版本原文未标第二条。', official_url='https://example.invalid/law')
    registry = dict(adapter._registry(), source_numbering={source_hash:[note]})
    monkeypatch.setattr(adapter, '_registry', lambda: registry)
    adapter._catalog_titles.cache_clear()
    source = search_laws(catalog, '四川省合成条例')['matches'][0]
    assert read_law_range(catalog, **source['locator'])['quality']['source_title_note'] == note['note']
    result = search_laws(catalog, '四川省合成条例第2条')
    assert result['matches'] == [] and result['notice'] == note['note'] and result['numbering_notes']==[note]
    assert 'numbering_notes' not in search_laws(catalog,'云南省合成条例第2条')


def test_complete_copy_of_the_same_edition_ranks_first_only_for_affected_articles(tmp_path, monkeypatch):
    import legal_library_adapter as adapter
    root = tmp_path / 'library'
    for batch in ('a','b'):
        folder = tmp_path / batch
        folder.mkdir()
        (folder / '合成条例_20101010.md').write_text(
            f'第一条 资料{batch}。\n第二条 第二处{batch}。',encoding='utf-8')
        import_laws(root,folder,batch)
    activate_generation(root,build_generation(root))
    before = search_laws(root,'合成条例第一条')['matches']
    damaged, complete = [h['locator']['record_id'] for h in before]
    source = read_law_range(root,**before[0]['locator'])['receipt']['provenance']['file_sha256']
    note = dict(articles=['第一条'],note='优先完整同版。',official_record_id=complete)
    registry = dict(adapter._registry(),source_content_notes={source:note})
    monkeypatch.setattr(adapter,'_registry',lambda:registry)
    adapter._catalog_titles.cache_clear()
    first = search_laws(root,'合成条例第1条',limit=1)
    second = search_laws(root,'合成条例第1条',limit=1,cursor=first['next_cursor'])
    assert first['matches'][0]['locator']['record_id'] == complete
    assert second['matches'][0]['locator']['record_id'] == damaged
    assert [h['locator']['record_id'] for h in search_laws(root,'合成条例第二条')['matches']]==[damaged,complete]
    note['misnumbered_in_archive'] = ['第二条']
    adapter._catalog_titles.cache_clear()
    second_article = search_laws(root, '合成条例第二条')['matches']
    assert [h['locator']['record_id'] for h in second_article] == [complete]
    assert len(search_laws(root, '合成条例')['matches']) == 2


def test_article_citations_end_before_the_following_chapter_and_document_reads_continue(tmp_path):
    sources, root = tmp_path/'source', tmp_path/'catalog'
    sources.mkdir()
    body=('第一条 条文引用本法第七章。\n第七章规定的条件继续适用。\n\n'
          '第四章 监督管理\n第一节 实施程序\n\n第二条 其他规定。\n## 附则\n第三条 本法自公布之日起施行。')
    (sources/'合成法规_20220101.md').write_bytes(body.encode())
    import_laws(root,sources,'chapter-fixture')
    activate_generation(root,build_generation(root))
    hit,=search_laws(root,'合成法规第一条')['matches']
    loc=hit['locator']
    cut=body.index('第四章')
    for browse in (False,True):
        read=read_law_range(root,**loc,continue_document=browse)
        assert read['receipt']['native_ref']['quote']==body[:cut]
        assert bool(read['coverage']['next'])==browse
    section=read_law_range(root,**read['coverage']['next'])
    assert section['receipt']['native_ref']['quote']==body[cut:body.index('第二条')]
    assert section['receipt']['native_ref']['article'] is None
    assert section['receipt']['native_ref']['fragment_role'] == 'paragraph'
    assert read_history(root, section['receipt'])['text'] == body[cut:body.index('第二条')]
    second=read_law_range(root,**section['coverage']['next'])
    assert second['receipt']['native_ref']['quote']=='第二条 其他规定。\n'


def test_article_suffix_distinguishes_conversion_markup_from_references_and_lists():
    from cn_contract.library.law_article_text import chapter_suffix_start

    preface = '目录\n第三章 防治与保护\n第一条 前文。\n'
    provision = '第二条 本条正文。\n'
    start = len(preface)
    for heading in ('[第三章]{.smallcaps} 防治与保护', '[第三章](#_Toc12) 防治与保护',
                    '## 建（构）筑物和其他设施容貌管理', '第五章 社会各方面应当履行的责任',
                    '3. 防治与保护', '第四章\n防治与保护\n第一节 适用范围'):
        text = preface + provision + heading
        assert chapter_suffix_start(text, start, len(text)) == start + len(provision)
    for tail in ('第三章规定的条件继续适用', '4. 防治与保护', '3. 防治和保护',
                 '## 当事人必须遵守本条规定。', '| 第三章 | 执法依据 |'):
        text = preface + provision + tail
        assert chapter_suffix_start(text, start, len(text)) is None
    text = '第一条 应当掌握以下章节：\n第三章 防治与保护'
    assert chapter_suffix_start(text, 0, len(text)) is None
    text = '1. 总 则\n第一条 保护水源。\n2. 水源保护\n第二条 其他规定。\n3. 法律责任\n第三条 依法追究责任。'
    first, second = text.index('第一条'), text.index('第二条')
    assert chapter_suffix_start(text, first, second) == text.index('2. 水源')
    text = text.replace('2. 水源保护', '6. 水源保护')
    assert chapter_suffix_start(text, first, second) is None
