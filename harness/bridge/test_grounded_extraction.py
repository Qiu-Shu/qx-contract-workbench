"""Synthetic case-scoped grounding; no model or network."""
import pytest
from business_store import CaseStore
from reader import parse
from grounded_extraction import ground_case_extractions


@pytest.fixture
def evidence(tmp_path):
    cases = CaseStore(tmp_path)
    cid = cases.create('虚构甲案')['id']
    path = tmp_path / '合同.txt'
    path.write_text('虚构合同：价款35000元。交货后付款。重复。重复。ABC。', encoding='utf-8')
    cases.store.register(path.name)
    parse(cases.store, path.name)
    cases.link_materials(cid, [path.name])
    sha = cases.read_material(cid, path.name)['sha256']
    return cases, cid, path, sha


def test_compact_reference_roundtrips_only_the_read_case_span(evidence):
    cases, cid, path, sha = evidence
    items = [{'label': '价款', 'quote': '价款35000元', 'claim': '支付价款35000元'}]
    def ground():
        return ground_case_extractions(cases, cid, path.name, sha, 0, items)['extractions'][0]
    assert 'quote_ref' not in ground()
    cases.read_material(cid, path.name, issue_receipts=True)
    row = ground()
    compact = {'quote_ref': row['quote_ref'], 'claim': row['claim']}
    last = compact['quote_ref'][-1]
    damaged = {**compact, 'quote_ref':compact['quote_ref'][:-1] + ('1' if last=='0' else '0')}
    saved = cases.add_note(cid, 'contract_review', '复核价款', citations=[compact, damaged])
    valid, invalid = CaseStore(path.parent).read_note(cid, saved['id'])['citations']
    assert valid['status']=='matched' and invalid['status']=='unverified'
    assert all(valid[k]==row[k] for k in ['path','chunk','start','end','quote','claim','sha256','version'])
    for contrary in ({'exact_quote':'另一本合同的金额'}, {'chunk':False}, {'revision_mode':'original'}):
        note = cases.add_note(cid,'contract_review','复核',citations=[{**compact, **contrary}])
        assert note['citations'][0]['status']=='unverified'
    other = cases.create('另一案')['id']
    cases.link_materials(other, [path.name])
    assert cases.add_note(other,'contract_review','复核',citations=[compact])['citations'][0]['status']=='unverified'
    path.write_text('材料换版',encoding='utf8')
    assert cases.add_note(cid,'contract_review','复核',citations=[compact])['citations'][0]['status']=='unverified'


def test_exact_chinese_quote_retains_source_and_does_not_create_fact(evidence):
    cases, cid, path, sha = evidence
    result = ground_case_extractions(cases, cid, path.name, sha, 0,
                                    [{'label': '价款', 'quote': '价款35000元'}])
    row = result['extractions'][0]
    assert row['status'] == 'matched' and row['quote'] == '价款35000元'
    assert row['sha256'] == sha and row['chunk'] == 0
    text = cases.read_material(cid, path.name)['chunks'][0]['text']
    assert text[row['start']:row['end']] == row['quote']
    assert result['case_id'] == cid and not result['legal_verified']
    assert not cases.get(cid)['notes']


def test_missing_ambiguous_and_case_changed_quotes_not_accepted(evidence):
    cases, cid, path, sha = evidence
    result = ground_case_extractions(cases, cid, path.name, sha, 0, [
        {'label': '金额', 'quote': '价款36000元'},
        {'label': '重复', 'quote': '重复'},
        {'label': '大小写', 'quote': 'abc'}])
    assert [r['status'] for r in result['extractions']] == ['unmatched', 'ambiguous', 'unmatched']
    assert all(r['start'] is None and r['end'] is None for r in result['extractions'])
    note = cases.add_note(cid, 'inference', '摘录定位待核，不能作为已核实事实。',
                          citations=result['extractions'])
    assert all(c['status'] != 'matched' for c in note['citations'])


def test_other_case_stale_hash_and_missing_chunk_rejected(evidence):
    cases, cid, path, sha = evidence
    items = [{'label': '价款', 'quote': '价款35000元'}]
    other = cases.create('虚构乙案')['id']
    with pytest.raises(ValueError): ground_case_extractions(cases, other, path.name, sha, 0, items)
    with pytest.raises(ValueError): ground_case_extractions(cases, cid, path.name, '0'*64, 0, items)
    with pytest.raises(ValueError): ground_case_extractions(cases, cid, path.name, sha, 999, items)
    path.write_text('修改后的材料', encoding='utf-8')
    with pytest.raises(ValueError): ground_case_extractions(cases, cid, path.name, sha, 0, items)


def test_invalid_input_is_bounded(evidence):
    cases, cid, path, sha = evidence
    for items in ([], [{'label': 'x', 'quote': ''}], [{'label': 'x', 'quote': 'x'}]*31,
                  [{'label': 'x', 'quote': 'x', 'attributes': {'已证实': True}}]):
        with pytest.raises(ValueError): ground_case_extractions(cases, cid, path.name, sha, 0, items)


@pytest.mark.parametrize('suffix', ['.txt', '.docx', '.pdf'])
def test_contract_literal_cjk_and_complete_numbers_survive_archiving(tmp_path, suffix):
    from docx import Document
    from test_privacy import native_pdf
    text = '甲方必须按期分段交付款项并完成施工。费率140%。补贴负52%。差额− 62.50%。金额1,038元。折扣为70 ‱。'
    path = tmp_path / ('合同'+suffix)
    cases = CaseStore(tmp_path)
    if suffix == '.txt':
        path.write_text(text, encoding='utf8')
    elif suffix == '.docx':
        doc = Document()
        doc.add_paragraph(text)
        doc.save(path)
    else:
        path.write_bytes(native_pdf())
    cases.store.register(path.name)
    parse(cases.store, path.name)
    if suffix == '.pdf':
        with cases.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=?', (text, path.name))
    cid = cases.create('完整数值引文')['id']
    cases.link_materials(cid, [path.name])
    view = cases.read_material(cid, path.name)
    chunk = view['chunks'][0]
    source = chunk['text']
    valid = ['按期分段交付', '140%', '负52%', '− 62.50%', '1,038元', '70 ‱']
    invalid = ['40%', '52%', '62.50%', '50%', '038元', '70', '费率14']
    items = [{'label':'原文', 'quote':q, 'claim':q} for q in valid+invalid]
    rows = ground_case_extractions(cases, cid, path.name, view['sha256'], chunk['ordinal'], items)['extractions']
    assert [r['status'] for r in rows] == ['matched']*len(valid) + ['unmatched']*len(invalid)
    assert all(source[r['start']:r['end']] == r['quote'] for r in rows[:len(valid)])
    citations = []
    for q in valid+invalid:
        a = source.index(q)
        base = {'path':path.name, 'quote':q, 'claim':q, 'chunk':chunk['ordinal']}
        citations.extend([base, {**base, 'start':a, 'end':a+len(q)}])
    note = cases.add_note(cid, 'contract_review', '归档原文与边界复核', citations=citations)
    assert [r['status'] for r in cases.read_note(cid, note['id'])['citations']] == (
        ['matched']*(2*len(valid)) + ['unverified']*(2*len(invalid)))
    legacy = ground_case_extractions(cases, cid, path.name, view['sha256'], chunk['ordinal'],
                                     [{'label':'普通摘录','quote':'按期分段交付'}])
    assert legacy['extractions'][0]['status'] == 'unmatched'


@pytest.mark.parametrize('count', [31, 75, 100])
def test_every_submitted_contract_claim_gets_a_result_in_order(evidence, count):
    cases, cid, path, sha = evidence
    items = [{'label': str(i), 'claim':'交货后付款', 'quote':'交货后付款'} for i in range(count)]
    items[-1].update(quote='重复', claim='重复')
    result = ground_case_extractions(cases, cid, path.name, sha, 0, items)
    assert [r['label'] for r in result['extractions']] == [str(i) for i in range(count)]
    assert [r['status'] for r in result['extractions']] == ['matched']*(count-1) + ['ambiguous']
    assert result['extractions'][-1]['claim_check']['status'] == 'source_unlocated'


def test_invalid_or_over_limit_contract_batch_does_not_succeed_partially(evidence):
    cases, cid, path, sha = evidence
    item = {'label': '付款', 'claim': '交货后付款', 'quote': '交货后付款'}
    with pytest.raises(ValueError, match='100'):
        ground_case_extractions(cases, cid, path.name, sha, 0, [item]*101)
    with pytest.raises(ValueError, match='quote'):
        ground_case_extractions(cases, cid, path.name, sha, 0, [item]*74 + [{**item, 'quote': ''}])


def test_claim_does_not_inherit_quote_location_as_proof(evidence):
    cases, cid, path, sha = evidence
    items = [
        {'label':'价款', 'quote':'价款35000元', 'claim':'价款35000元'},
        {'label':'付款', 'quote':'交货后付款', 'claim':'交货后3日内支付合同价款的20％'},
        {'label':'付款', 'quote':'交货后付款', 'claim':'交货并且验收合格后付款'},
        {'label':'错引', 'quote':'价款36000元', 'claim':'价款36000元'},
        {'label':'歧义', 'quote':'重复', 'claim':'重复'},
        {'label':'相似金额', 'quote':'价款35000元', 'claim':'价款5000元'},
    ]
    result = ground_case_extractions(cases, cid, path.name, sha, 0, items)
    assert [r['status'] for r in result['extractions']] == ['matched']*3+['unmatched','ambiguous','matched']
    assert [r['claim_check']['status'] for r in result['extractions']] == [
        'quote_repeated','needs_review','needs_review','source_unlocated','source_unlocated','needs_review']
    assert result['extractions'][1]['claim_check']['missing_literals'] == ['3日','20%']
    assert result['extractions'][5]['claim_check']['missing_literals'] == ['5000元']
    assert not result['legal_verified']


def test_pdf_layout_location_roundtrips_to_exact_source_and_respects_boundaries(tmp_path):
    from test_privacy import native_pdf
    cases = CaseStore(tmp_path)
    cid = cases.create('虚构排版案')['id']
    p = tmp_path / '排版.pdf'
    p.write_bytes(native_pdf())
    cases.store.register(p.name)
    parse(cases.store, p.name)
    cases.link_materials(cid, [p.name])
    view = cases.read_material(cid, p.name)
    chunk = view['chunks'][0]['ordinal']
    text = '送货后\n 付款。支付\n费用。支付费用。解除\n\n合同。金额1\n0元。'
    with cases.store.db() as db:
        db.execute('UPDATE chunks SET text=? WHERE path=? AND ordinal=?',(text,p.name,chunk))
    def locate(q):
        return ground_case_extractions(cases,cid,p.name,view['sha256'],chunk,
                                       [{'label':'条款','quote':q,'claim':q}])['extractions'][0]
    located = locate('送货后付款。')
    assert located['status'] == 'matched'
    assert located['quote'] == text[located['start']:located['end']] == '送货后\n 付款。'
    assert located['claim_check']['status'] == 'quote_repeated'
    assert locate('支付费用')['status'] == 'ambiguous'
    assert locate('解除合同')['status'] == locate('金额10元')['status'] == 'unmatched'
    assert locate('送货前付款')['status'] == 'unmatched'


def test_printed_page_number_does_not_sign_the_following_clause_number():
    from grounded_extraction import whole_contract_number
    sentence='12. 买方应确认清单。'
    for page,expected in [('- 6 -\r\n',True),('— 23 —\n',True),('价款为 -\n',False),
                          ('- 6 - ',False),('调整幅度为负\n',False)]:
        assert whole_contract_number(page+sentence,len(page),len(page+sentence)) is expected
    for text,needle in [('- 6 -\n12.50元','12.50元'),('折扣为-10%','10%'),('金额12.15','15'),('50％','50')]:
        at=text.index(needle)
        assert not whole_contract_number(text,at,at+len(needle))


def test_pdf_wrapped_enumeration_preserves_every_marker_and_each_source_location():
    from grounded_extraction import contract_quote_spans
    original = '设备移交须 —\r\n(a) 检查；\r\n(b) 封存。'
    quote = '设备移交须 —(a) 检查；(b) 封存。'
    extract = lambda value, needle: list(contract_quote_spans(value,needle,pdf=True))
    assert extract(original,quote)==[(0,len(original))]
    duplicate=original+'\n'+original
    assert extract(duplicate,quote)==[(0,len(original)),(len(original)+1,len(duplicate))]
    for wrong in [quote.replace('；','，'),quote.replace('—',''),quote.replace('(a)',''),
                  quote.replace('(b)','(c)'),quote.replace('检查','检査')]:
        assert not extract(original,wrong)
    assert not extract(original.replace('—\r\n','—\r\n\r\n'),quote)
    assert not extract(original.replace('—\r\n','—\r\n— 9 —\r\n'),quote)
    assert not extract('金额为100 —\r\n(20 元)。','金额为100 —(20 元)。')
    assert not extract('交给 A；\r\n(B户)','交给 A；(B户)')


def test_pdf_single_wrap_between_wide_closing_and_opening_marks():
    from grounded_extraction import _pdf_line_text
    text = '《进场表》\r\n（附件二）。【甲】\n【乙】。'
    flat, offsets = _pdf_line_text(text)
    assert flat == '《进场表》（附件二）。【甲】【乙】。'
    assert ''.join(text[i] for i in offsets) == flat
    for separate in ('（甲）\n\n（乙）', 'a)\n(b', '金额1\n0元', '】\n)'):
        assert _pdf_line_text(separate)[0] == separate


def test_sparse_pdf_style_ordinals_are_not_treated_as_page_offsets(evidence):
    cases, cid, path, sha = evidence
    # PDF reader uses page*1000000+local ordinal, not contiguous row numbers.
    with cases.store.db() as db:
        db.execute('UPDATE chunks SET ordinal=1000000,page=1,location=? WHERE path=?',
                   ('第1页', path.name))
    result = ground_case_extractions(cases, cid, path.name, sha, 1000000,
                                    [{'label': '金额', 'quote': '价款35000元'}])
    assert result['extractions'][0]['status'] == 'matched'
    assert result['extractions'][0]['page'] == 1
    assert result['extractions'][0]['chunk'] == 1000000


def test_unlocated_claim_points_to_other_chunk_only_in_linked_file(tmp_path):
    cases = CaseStore(tmp_path)
    cid = cases.create('错片段')['id']
    other = cases.create('另案')['id']
    target = '尾款应于收货后支付。'
    foreign = '佣金应于签约后支付。'
    for name, text, owner in [('本案.txt', '首段。' * 1500 + target, cid), ('另案.txt', foreign, other)]:
        (tmp_path / name).write_text(text, encoding='utf8')
        cases.store.register(name)
        parse(cases.store, name)
        cases.link_materials(owner, [name])
    view = cases.read_material(cid, '本案.txt')
    first, second = view['chunks']
    items = [{'label':'付款','claim':q,'quote':q} for q in (target, foreign)]
    rows = ground_case_extractions(cases,cid,'本案.txt',view['sha256'],first['ordinal'],items)['extractions']
    assert rows[0]['candidate_chunks'] == [{'chunk':second['ordinal'], 'page':second['page'], 'read_start':1}]
    assert rows[0]['status'] == 'unmatched' and rows[0]['start'] is None
    assert rows[0]['claim_check']['status'] == 'source_unlocated'
    assert rows[1]['candidate_chunks'] == [] and '待核' in rows[1]['next_action']
    read = cases.read_material(cid,'本案.txt',start=rows[0]['candidate_chunks'][0]['read_start'],limit=1)
    assert target in read['chunks'][0]['text']
    fixed = ground_case_extractions(cases,cid,'本案.txt',view['sha256'],read['chunks'][0]['ordinal'],items[:1])
    assert fixed['extractions'][0]['status'] == 'matched'


def test_other_chunk_hints_keep_sparse_word_revision_view(tmp_path):
    from docx import Document
    from docx.oxml import OxmlElement
    cases = CaseStore(tmp_path)
    cid = cases.create('双视图')['id']
    path = tmp_path / '修订合同.docx'
    document = Document()
    document.add_paragraph('双方签署。')
    clause = document.add_paragraph()
    before, after = '原稿交货后付款。', '修订验收后付款。'
    for tag, line in [('del', before), ('ins', after)]:
        change = OxmlElement('w:' + tag)
        run = OxmlElement('w:r')
        node = OxmlElement('w:delText' if tag == 'del' else 'w:t')
        node.text = line
        run.append(node); change.append(run); clause._p.append(change)
    document.save(path)
    cases.link_materials(cid, [path.name])
    for mode in ('original','accepted_view'):
        parse(cases.store,path.name,revision_mode=mode)
    with cases.store.db() as db:
        db.execute('UPDATE word_revision_chunks SET ordinal=ordinal+400 WHERE ordinal>0')
    for mode, actual, other in [('original', before, after), ('accepted_view', after, before)]:
        view = cases.read_material(cid,path.name,revision_mode=mode,issue_receipts=True)
        first, second = view['chunks']
        rows = ground_case_extractions(cases,cid,path.name,view['sha256'],first['ordinal'],
            [{'label':'约定','claim':q,'quote':q} for q in (actual,other)],revision_mode=mode)['extractions']
        assert second['ordinal'] >= 400
        assert rows[0]['candidate_chunks'] == [{'chunk':second['ordinal'],'page':second['page'],'read_start':1}]
        assert rows[1]['candidate_chunks'] == []
        selected = ground_case_extractions(cases,cid,path.name,view['sha256'],second['ordinal'],
            [{'label':'约定','claim':actual,'quote':actual}],revision_mode=mode)['extractions'][0]
        note = cases.add_note(cid,'contract_review',actual,citations=[{'quote_ref':selected['quote_ref'],'claim':actual}])
        archived = cases.read_note(cid,note['id'])['citations'][0]
        assert (archived['status'],archived['revision_mode'],archived['quote'])==('matched',mode,actual)


def test_real_pdf_reader_roundtrip_retains_page(tmp_path):
    from test_privacy import native_pdf
    cases = CaseStore(tmp_path)
    cid = cases.create('合成PDF案')['id']
    source = tmp_path / '合成.pdf'
    source.write_bytes(native_pdf())
    cases.store.register(source.name)
    parse(cases.store, source.name)
    cases.link_materials(cid, [source.name])
    view = cases.read_material(cid, source.name)
    chunk = view['chunks'][0]
    assert chunk['ordinal'] == 1000000
    result = ground_case_extractions(cases, cid, source.name, view['sha256'], chunk['ordinal'],
                                    [{'label': '合成号码', 'quote': '13700137000'}])
    row = result['extractions'][0]
    assert row['status'] == 'matched' and row['page'] == 1
    saved = cases.add_note(cid, 'inference', '材料载有合成号码，归属待核。', citations=[row])
    assert saved['citations'][0]['status'] == 'matched' and saved['review_status'] == 'unverified'
