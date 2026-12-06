from cn_contract.library.law_sections import _v3_boundaries


def headings(text):
    lines = text.splitlines(keepends=True)
    bounds = _v3_boundaries(lines, False)
    return [(offset, label) for offset, label, role in bounds if role == 'article_candidate']


def test_recover_numbered_conversion_and_split_heading_at_original_offsets():
    raw = '第一条 正文。\r\n2.  机关应当公布结果。\n3.  查明事项。\n第四\r\n\r\n条其他事项。\n第五条 终结。'
    assert headings(raw) == [(raw.index(needle), label) for needle, label in (
        ('第一条', '第一条'), ('2.', '第2条'), ('3.', '第3条'), ('第四', '第四条'), ('第五条', '第五条'))]


def test_ordinary_list_and_reference_table_are_not_articles():
    raw = ('第一条 下列情形：\n1. 甲。\n2. 乙。\n第二条 总结。\n'
           '| 原规定 | 处理 |\n| 3. 引文内容。 |\n第四条 其他。')
    assert [n for a,n in headings(raw)] == ['第一条','第二条','第四条']


def test_same_numbered_list_has_two_possible_locations():
    raw = '第一条 内容。\n2.  甲。\n2.  乙。\n第三条 正文。'
    assert [n for a,n in headings(raw)] == ['第一条','第三条']


def test_missing_character_requires_adjacent_number_evidence():
    raw = '第十二条 正文。\n笫十三条 保护权利。\n第十四条 正文。\n第十五\n适用。\n第十六条 正文。'
    assert [n for a,n in headings(raw)] == ['第十二条','第十三条','第十四条','第十五条','第十六条']


def test_opening_commencement_and_nested_items():
    raw = ('1. 为了保护环境。\n第二条 正文。\n3. 部门承担下列职责：\n1. 调查；\n'
           '2. 统计；\n3. 发布。\n4. 处理争议。\n第五条 正文。\n6. 本办法自公布之日起施行。')
    assert [n for a,n in headings(raw)] == ['第1条','第二条','第3条','第4条','第五条','第6条']
    assert not headings('1. 为了保护权益。\n2. 本意见自公布之日起施行。')


def test_inline_heading_needs_a_numbering_gap_and_rejects_a_reference():
    raw = '第一条 正文。\ue004 第二条\n注册信息。\n第一节 审查方式第三条审核资料。\n第四条 正文。'
    assert [n for a,n in headings(raw)] == ['第一条','第二条','第三条','第四条']
    raw = '第一条 事项。第二条规定的期限另行公布。\n第三条 正文。'
    assert [n for a,n in headings(raw)] == ['第一条','第三条']


def test_wholly_numbered_text_requires_official_version_and_range(monkeypatch):
    from hashlib import sha256
    from cn_contract.library import law_numbering_verified
    raw = '1. 为了保护公共利益。\n1. 统计。\n2. 出具结果。\n2. 本条例自公布之日起施行。'
    registry = {sha256(raw.encode()).hexdigest(): {'starts':(0,raw.rindex('2.'))}}
    monkeypatch.setattr(law_numbering_verified,'WHOLE_LIST_EDITIONS',registry)
    assert headings(raw) == [(0,'第1条'),(raw.rindex('2.'),'第2条')]
    assert not headings(raw.replace('保护','维护'))


def test_omitted_printed_label_is_restored_only_for_the_verified_source(monkeypatch):
    from hashlib import sha256
    from cn_contract.library import law_numbering_verified
    raw = '第一条 总则。\n保留的第二段原文。\n第三条 施行。'
    start = raw.index('保留')
    monkeypatch.setattr(law_numbering_verified, 'VERIFIED_MISSING_LABELS', {
        sha256(raw.encode()).hexdigest(): {start: ('第二条', 'https://example.org/official', 'verified')}
    })
    assert (start, '第二条') in headings(raw)
    assert (start, '第二条') not in headings(raw.replace('保留', '修改'))
