"""Synthetic OOXML tests: originals, history, precise edits and complete templates."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

from docx import Document
from lxml import etree as ET
import pytest

import docx_delivery as api

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
NS = {'w': W}


def package(path):
    with ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def xml(parts, name='word/document.xml'):
    return ET.fromstring(parts[name])


@pytest.fixture
def source(tmp_path):
    path = tmp_path / 'source.docx'
    doc = Document()
    p = doc.add_paragraph()
    p.add_run('支付A&').bold = True
    p.add_run('B款项').italic = True
    doc.add_paragraph('支付A&B款项')
    doc.add_paragraph('重复重复')
    doc.add_table(rows=1, cols=1).cell(0, 0).text = '表格金额待核'
    doc.add_paragraph('历史文字')
    doc.add_paragraph('既有批注段落')
    doc.save(path)
    parts = package(path)
    root = xml(parts)
    paragraphs = root.xpath('.//w:body//w:p', namespaces=NS)
    history = paragraphs[-2]
    run = history[0]
    revision = ET.Element(f'{{{W}}}ins', {f'{{{W}}}id': '98', f'{{{W}}}author': '前审阅人'})
    history.remove(run)
    revision.append(run)
    history.append(revision)
    p = paragraphs[-1]
    p.insert(0, ET.Element(f'{{{W}}}commentRangeStart', {f'{{{W}}}id': '42'}))
    p.append(ET.Element(f'{{{W}}}commentRangeEnd', {f'{{{W}}}id': '42'}))
    ref = ET.SubElement(p, f'{{{W}}}r')
    ET.SubElement(ref, f'{{{W}}}commentReference', {f'{{{W}}}id': '42'})
    comments = ET.Element(f'{{{W}}}comments', nsmap={'w': W})
    comment = ET.SubElement(comments, f'{{{W}}}comment', {f'{{{W}}}id': '42', f'{{{W}}}author': '前审阅人'})
    ET.SubElement(ET.SubElement(ET.SubElement(comment, f'{{{W}}}p'), f'{{{W}}}r'), f'{{{W}}}t').text = '原有批注&原样保留'
    parts['word/comments.xml'] = ET.tostring(comments)
    parts['word/document.xml'] = ET.tostring(root)
    rels = xml(parts, 'word/_rels/document.xml.rels')
    ET.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                  Id='rIdComments', Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments', Target='comments.xml')
    parts['word/_rels/document.xml.rels'] = ET.tostring(rels)
    types = xml(parts, '[Content_Types].xml')
    ET.SubElement(types, '{http://schemas.openxmlformats.org/package/2006/content-types}Override',
                  PartName='/word/comments.xml', ContentType='application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml')
    parts['[Content_Types].xml'] = ET.tostring(types)
    with ZipFile(path, 'w', ZIP_DEFLATED) as archive:
        for name, data in parts.items(): archive.writestr(name, data)
    return path


def test_cross_run_exact_paragraph_keeps_original_history_and_xml(source):
    before = source.read_bytes()
    inspected = api.inspect_docx(source.parent, source.name)
    assert inspected == api.inspect_docx(source.parent, source.name)
    ps = inspected['paragraphs']
    result = api.write_review_docx(source.parent, source.name, 'review.docx', [
        {'paragraph_id': ps[0]['paragraph_id'], 'old': 'A&B', 'new': '<新金额>&待核', 'comment': '核对<原件>&金额'},
        {'paragraph_id': ps[3]['paragraph_id'], 'old': '待核', 'new': '已核'},
    ], author='测试律师', source_sha256=inspected['source_sha256'], mode='tracked_changes')
    assert result['status'] == 'draft' and result['applied'] == 2 and result['failed'] == 0
    assert source.read_bytes() == before
    parts = package(result['path'])
    for name, data in parts.items():
        if name.endswith(('.xml', '.rels')): ET.fromstring(data)
    root = xml(parts)
    paragraphs = root.xpath('.//w:body//w:p', namespaces=NS)
    assert ''.join(paragraphs[1].xpath('.//w:t/text()', namespaces=NS)) == '支付A&B款项'
    assert paragraphs[0].xpath('.//w:delText/text()', namespaces=NS) == ['A&', 'B']
    assert '<新金额>&待核' in paragraphs[0].xpath('.//w:ins//w:t/text()', namespaces=NS)
    assert root.xpath('.//w:ins[@w:id="98"]', namespaces=NS)
    comments = xml(parts, 'word/comments.xml')
    assert comments.xpath('.//w:comment[@w:id="42"]//w:t/text()', namespaces=NS) == ['原有批注&原样保留']
    ids = comments.xpath('./w:comment/@w:id', namespaces=NS)
    assert len(ids) == len(set(ids)) == 2 and int(ids[-1]) > 98
    original = package(source)
    changed = {'word/document.xml', 'word/comments.xml', 'word/settings.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'}
    assert all(data == parts[name] for name, data in original.items() if name not in changed)


def test_rejected_edits_are_reported_with_suggestions_and_no_false_success(source):
    ps = api.inspect_docx(source.parent, source.name)['paragraphs']
    result = api.write_review_docx(source.parent, source.name, 'review.docx', [
        {'paragraph_id': ps[2]['paragraph_id'], 'old': '重复', 'new': '唯一'},
        {'paragraph_id': ps[4]['paragraph_id'], 'old': '历史', 'new': '更新'},
        {'paragraph_id': 'missing', 'old': '支付', 'new': '不应写入'},
    ])
    assert result['status'] == 'not_written' and result['applied'] == 0 and result['failed'] == 3
    assert 'path' not in result and all(x['reason'] and x['edit']['new'] for x in result['results'])
    assert not (source.parent / 'drafts' / 'review.docx').exists()


def test_comment_only_multiple_edits_and_nonoverwrite(source):
    p = api.inspect_docx(source.parent, source.name)['paragraphs'][0]
    edits = [{'paragraph_id': p['paragraph_id'], 'old': '支付', 'new': '应付'},
             {'paragraph_id': p['paragraph_id'], 'old': '款项', 'comment': '请核实。'}]
    one = api.write_review_docx(source.parent, source.name, 'review.docx', edits)
    saved = Path(one['path']).read_bytes()
    two = api.write_review_docx(source.parent, source.name, 'review.docx', edits)
    assert one['applied'] == two['applied'] == 2 and one['path'] != two['path']
    assert Path(one['path']).read_bytes() == saved
    with pytest.raises(ValueError): api.write_review_docx(source.parent, source.name, '../bad.docx', edits)
    with pytest.raises(ValueError): api.write_review_docx(source.parent, source.name, 'x.docx', edits, source_sha256='0'*64)


def test_existing_comment_anchor_survives_edit_inside_it_and_partial_status(source):
    p = api.inspect_docx(source.parent, source.name)['paragraphs'][-1]
    result = api.write_review_docx(source.parent, source.name, 'inside.docx', [
        {'paragraph_id': p['paragraph_id'], 'old': '批注', 'new': '审阅', 'comment': '新注释'},
        {'paragraph_id': p['paragraph_id'], 'old': '不存在', 'new': '不会出现'},
    ], mode='tracked_changes')
    root = xml(package(result['path']))
    assert result['status'] == 'partial' and result['applied'] == result['failed'] == 1
    for marker in ('commentRangeStart', 'commentRangeEnd', 'commentReference'):
        assert len(root.xpath(f'.//w:{marker}[@w:id="42"]', namespaces=NS)) == 1
    assert root.xpath('.//w:ins//w:t[text()="审阅"]', namespaces=NS)


def test_overlap_and_crossing_old_comment_boundary_are_explicit_failures(source):
    ps = api.inspect_docx(source.parent, source.name)['paragraphs']
    result = api.write_review_docx(source.parent, source.name, 'overlap.docx', [
        {'paragraph_id': ps[0]['paragraph_id'], 'old': '支付A', 'new': '甲'},
        {'paragraph_id': ps[0]['paragraph_id'], 'old': 'A&B', 'new': '乙'},
    ])
    assert result['applied'] == 0 and result['failed'] == 2
    parts = package(source); root = xml(parts); p = root.xpath('.//w:body//w:p', namespaces=NS)[0]
    p.insert(1, ET.Element(f'{{{W}}}commentRangeStart', {f'{{{W}}}id': '42'}))
    parts['word/document.xml'] = ET.tostring(root)
    with ZipFile(source, 'w', ZIP_DEFLATED) as archive:
        for name, data in parts.items(): archive.writestr(name, data)
    before = source.read_bytes()
    p = api.inspect_docx(source.parent, source.name)['paragraphs'][0]
    result = api.write_review_docx(source.parent, source.name, 'boundary.docx', [
        {'paragraph_id': p['paragraph_id'], 'old': 'A&B', 'new': '丙'},
    ])
    assert result['failed'] == 1 and result['status'] == 'not_written' and source.read_bytes() == before


def test_multiple_text_nodes_preserve_tabs_linebreaks_and_format(tmp_path):
    source = tmp_path / 'tokens.docx'; doc = Document()
    p = doc.add_paragraph(); run = p.add_run('前缀'); run.bold = True
    run.add_tab(); run.add_text('跨节点'); run.add_break(); run.add_text('尾部')
    doc.save(source)
    paragraph = api.inspect_docx(tmp_path, source.name)['paragraphs'][0]
    assert paragraph['text'] == '前缀\t跨节点\n尾部'
    result = api.write_review_docx(tmp_path, source.name, 'tokens-review.docx', [
        {'paragraph_id': paragraph['paragraph_id'], 'old': '节点', 'new': '替换&<值>'},
    ], mode='tracked_changes')
    root = xml(package(result['path']))
    assert root.xpath('.//w:tab', namespaces=NS) and root.xpath('.//w:br', namespaces=NS)
    assert root.xpath('.//w:ins/w:r/w:rPr/w:b', namespaces=NS)
    assert root.xpath('.//w:delText/text()', namespaces=NS) == ['节点']
    assert '尾部' in root.xpath('.//w:t/text()', namespaces=NS)


def test_three_disjoint_replacements_in_same_run_keep_all_new_text(tmp_path):
    source = tmp_path / 'same-run.docx'; doc = Document(); doc.add_paragraph('左侧 中间 右侧'); doc.save(source)
    p = api.inspect_docx(tmp_path, source.name)['paragraphs'][0]
    result = api.write_review_docx(tmp_path, source.name, 'same-run-review.docx', [
        {'paragraph_id': p['paragraph_id'], 'old': '左侧', 'new': '左侧增加很多字'},
        {'paragraph_id': p['paragraph_id'], 'old': '中间', 'new': '中'},
        {'paragraph_id': p['paragraph_id'], 'old': '右侧', 'new': '右侧替换', 'comment': '保留批注'},
    ], mode='tracked_changes')
    root = xml(package(result['path']))
    assert result['applied'] == 3 and result['failed'] == 0
    assert ''.join(root.xpath('.//w:body//w:t/text()', namespaces=NS)) == '左侧增加很多字 中 右侧替换'


def test_memory_admission_is_dynamic_and_original_stays_available(source, monkeypatch):
    import reader
    before = source.read_bytes()
    monkeypatch.setattr(reader, 'available_memory', lambda: 1024)
    with pytest.raises(ValueError, match='内存'):
        api.inspect_docx(source.parent, source.name)
    assert source.read_bytes() == before
    monkeypatch.setattr(reader, 'available_memory', lambda: 4 * 1024**3)
    assert api.inspect_docx(source.parent, source.name)['paragraphs']


def test_default_review_adds_comments_without_changing_contract_text(source):
    original = source.read_bytes()
    before = xml(package(source))
    paragraphs = api.inspect_docx(source.parent, source.name)['paragraphs']
    result = api.write_review_docx(source.parent, source.name, '批注合同.docx', [
        {'paragraph_id': paragraphs[0]['paragraph_id'], 'old': 'A&B', 'new': '双方确认的款项', 'comment': '原文缺少付款条件。'},
        {'paragraph_id': paragraphs[3]['paragraph_id'], 'old': '待核', 'new': '', 'comment': '需确认是否删除占位文字。'},
    ])
    after = xml(package(result['path']))
    assert result['mode'] == 'comments' and result['applied'] == 2
    assert source.read_bytes() == original
    assert before.xpath('.//w:t/text()', namespaces=NS) != []
    assert ''.join(before.xpath('.//w:t/text()', namespaces=NS)) == ''.join(after.xpath('.//w:t/text()', namespaces=NS))
    assert len(before.xpath('.//w:ins|.//w:del', namespaces=NS)) == len(after.xpath('.//w:ins|.//w:del', namespaces=NS))
    comments = xml(package(result['path']), 'word/comments.xml')
    text = ''.join(comments.xpath('.//w:t/text()', namespaces=NS))
    assert all(t in text for t in ('原有批注&原样保留', '原文缺少付款条件', '双方确认的款项', '建议删除', '待核'))


def test_comment_only_and_unknown_mode(source):
    p = api.inspect_docx(source.parent, source.name)['paragraphs'][0]
    edit = {'paragraph_id': p['paragraph_id'], 'old': 'A&B', 'comment': '请核对具体计价范围。'}
    result = api.write_review_docx(source.parent, source.name, '备注.docx', [edit])
    assert result['applied'] == 1 and result['mode'] == 'comments'
    with pytest.raises(ValueError, match='mode'):
        api.write_review_docx(source.parent, source.name, '错误.docx', [edit], mode='overwrite')


def all_text(path):
    parts = package(path)
    return '\n'.join(''.join(ET.fromstring(data).itertext()) for name, data in parts.items() if name.endswith('.xml'))


def test_template_details_show_array_fields_before_drafting(tmp_path):
    for template_id in ('complaint-sales', 'evidence-table'):
        item, = api.list_templates(template_id=template_id)['templates']
        if item['kind'] == 'complaint':
            for field in ('parties', 'claims', 'facts'):
                assert item['field_types'][field] == '非空字符串数组'
            data = {'parties': ['原告甲', '被告乙'], 'claims': ['支付101元'], 'facts': ['付款待核']}
            with pytest.raises(ValueError, match='parties'):
                api.generate_template_document(tmp_path, template_id, '错类型.docx', {**data, 'parties': '甲和乙'})
        else:
            assert '对象数组' in item['field_types']['evidence'] and 'name' in item['field_types']['evidence']
            data = {'evidence': [{'name':'签收单'}]}
        output = api.generate_template_document(tmp_path, template_id, template_id+'.docx', data)
        assert ('1. 支付101元' if 'claims' in data else '签收单') in all_text(output['path'])


def test_every_template_keeps_all_long_items_without_source_examples(tmp_path):
    templates = [t for t in api.list_templates()['templates'] if t['kind'] in ('complaint', 'evidence')]
    assert {t['id'] for t in templates} == {
        'complaint-loan', 'complaint-inheritance', 'complaint-sales', 'complaint-service',
        'evidence-table', 'evidence-sales', 'evidence-construction'}
    claims = [f'第{i}项诉请：' + '长项仍应完整保留。'*40 for i in range(1, 9)]
    facts = [f'事实第{i}项：' + '根据测试材料记录事实。'*30 for i in range(1, 9)]
    evidence = [{'name': f'合成证据{i}', 'content': '逐项证据内容。'*35,
                 'purpose': f'证明目的{i}', 'source': f'合成来源{i}'} for i in range(1, 13)]
    for template in templates:
        data = {'parties': ['原告：合成甲。', '被告：合成乙。'], 'claims': claims, 'facts': facts,
                'court': '测试法院', 'signature': '合成甲', 'date': '2026年11月3日'} if template['kind'] == 'complaint' else {'evidence': evidence, 'submitter': '合成甲'}
        result = api.generate_template_document(tmp_path, template['id'], template['id']+'.docx', data)
        text = all_text(result['path'])
        assert all(item in text for item in (claims+facts if template['kind'] == 'complaint' else [e['name'] for e in evidence]))
        assert all(marker not in text for marker in ['张某某', '李某某', '××', '1-18', '2 / 2', '加计50%', 'lexie', 'DoubleOX'])
        assert result['template_source']['sha256'] and result['status'] == 'draft'
        styles = xml(package(result['path']), 'word/styles.xml')
        assert not styles.xpath('./w:style[@w:styleId="Title"]/w:pPr/w:pBdr', namespaces=NS)
        if template['id'] == 'evidence-table':
            doc = Document(result['path'])
            assert len(doc.tables[0].rows) == 13
            assert doc.tables[0].rows[-1].cells[3].text == '待编页'
            assert all(row._tr.find(f'{{{W}}}trPr/{{{W}}}cantSplit') is not None for row in doc.tables[0].rows[1:])
    with pytest.raises(ValueError): api.generate_template_document(tmp_path, 'complaint-sales', 'missing.docx', {'claims': []})
    with pytest.raises(ValueError): api.generate_template_document(tmp_path, 'evidence-table', 'bad.docx', {'evidence': [{'name': '甲'}, None]})


def test_contract_catalog_and_rendering_for_a_new_workspace(tmp_path):
    expected = {'finance-special', 'finance-engagement', 'diligence-mandate', 'diligence-service',
                'pe-confidentiality', 'diligence-agreement', 'corporate-joint-venture', 'arbitration-agreement'}
    templates = api.list_templates(kind='contract')['templates']
    assert {t['id'] for t in templates} == {'contract-' + name for name in expected}
    for item in templates:
        assert api.list_templates(template_id=item['id'])['templates'] == [item]
        data = {key: f'合成{i}项 & 确认' for i, key in enumerate(item['input_fields'])}
        result = api.generate_template_document(tmp_path, item['id'], '文书.docx', data, author='合成承办人')
        doc = Document(result['path'])
        assert doc.core_properties.author == '合成承办人'
        assert result['source_sha256'] == item['source']['sha256'] and result['status'] == 'draft'
        body = all_text(result['path'])
        assert all(value in body for value in data.values()) and '{{' not in body
        for invalid in [{}, {**data, next(iter(data)): '   '}, {**data, '额外字段': '测试'}]:
            with pytest.raises(ValueError, match='字段'):
                api.generate_template_document(tmp_path, item['id'], '无效.docx', invalid)
    assert len(list((tmp_path / 'drafts').glob('*.docx'))) == len(templates)


def test_confirmed_return_trigger_replaces_template_default_while_duration_only_calls_keep_it(tmp_path):
    template, = api.list_templates(template_id='contract-pe-confidentiality')['templates']
    fields={field:'合成确认值' for field in template['input_fields']}
    default='甲方书面要求或项目洽谈终止后'
    for i,(term,expected,uses_default) in enumerate((
        ('七个工作日',default+'七个工作日内',True),
        ('10日内',default+'10日内',True),
        ('终止评估之日起七个工作日内','终止评估之日起七个工作日内',False),
        ('七个工作日（自投资方退出磋商之日起算）','七个工作日（自投资方退出磋商之日起算）',False),
    )):
        confidentiality='自资料室关闭之日起三年' if i else '三年'
        result=api.generate_template_document(tmp_path,template['id'],f'条款{i}.docx',
                                              {**fields,'退出办理期限':term,'一般保密期间':confidentiality})
        body=all_text(result['path'])
        assert expected in body and (default in body)==uses_default
        assert '内内' not in body
        assert ('自每次披露之日起' in body)==(i==0)
        assert (confidentiality if i else '自每次披露之日起三年') in body
    auto=api.generate_template_document(tmp_path,template['id'],'待发签.docx',
                                        {**fields,'退出办理期限':'退出磋商后七个工作日内'},defer_formalities=True)
    assert any('固定条款' in warning and '口头' in warning and '备份' in warning for warning in auto['warnings'])


def test_contract_asset_must_match_the_catalog_version(tmp_path, monkeypatch):
    import json
    import shutil
    catalog = tmp_path / 'application' / 'templates'
    assets = catalog / 'contracts'
    assets.mkdir(parents=True)
    original = api.list_templates(kind='contract')['templates'][0]
    (catalog / 'catalog.json').write_text('{"templates":[]}', encoding='utf-8')
    (assets / 'catalog.json').write_text(json.dumps({'templates': [original]}), encoding='utf-8')
    path = assets / original['asset']
    shutil.copyfile(api.MANIFEST.parent / 'contracts' / original['asset'], path)
    doc = Document(path)
    doc.add_paragraph('合成变更')
    doc.save(path)
    monkeypatch.setattr(api, 'MANIFEST', catalog / 'catalog.json')
    workspace = tmp_path / 'case'
    workspace.mkdir()
    with pytest.raises(ValueError, match='模板版本变化'):
        api.generate_template_document(workspace, original['id'], '结果.docx',
                                       dict.fromkeys(original['input_fields'], '合成内容'))
    assert not (workspace / 'drafts' / '结果.docx').exists()


def test_practice_forms_are_searchable_and_require_confirmed_fields(tmp_path):
    listing = api.list_templates(kind='practice', query='共同诉讼代表人')['templates']
    summary = next(t for t in listing if t['id'] == 'practice-representative')
    assert 'input_fields' not in summary
    form, = api.list_templates(template_id=summary['id'])['templates']
    values = {key: '本案值' + str(n) for n, key in enumerate(form['input_fields'])}
    result = api.generate_template_document(tmp_path, form['id'], '代表人证明.docx', values)
    assert result['source_sha256'] == form['source']['sha256']
    assert all(v in all_text(result['path']) for v in values.values())
    with pytest.raises(ValueError, match='字段'):
        api.generate_template_document(tmp_path, form['id'], '缺项.docx', {})


def test_every_practice_catalog_field_is_renderable():
    from custom_word_template import _prepare
    import json
    directory = api.MANIFEST.parent / 'practice'
    forms = json.loads((directory / 'catalog.json').read_text(encoding='utf-8'))['templates']
    for form in forms:
        assert all(key.isidentifier() for key in form['input_fields']), form['id']
        _, _, env = _prepare(directory / form['asset'])
        assert env.variables == set(form['input_fields']), form['id']

@pytest.mark.parametrize('count',[1,3])
@pytest.mark.parametrize('form_id',['practice-evidence','practice-evidence-map'])
def test_evidence_detail_rows_keep_their_corresponding_cells(tmp_path, form_id, count):
    form, = api.list_templates(template_id=form_id)['templates']
    columns = form['repeat_table']['columns']
    fields = {k: '本案确认事项' for k in form['repeat_table']['document_fields']}
    rows = [{col: f'{i}号{col} <核对&登记>' for col in columns} for i in range(count)]
    data = {**fields, '明细': rows}
    result = api.generate_template_document(tmp_path,form_id,'清单.docx',data)
    table = Document(result['path']).tables[0]
    assert [[c.text for c in row.cells] for row in table.rows] == [columns, *[[r[c] for c in columns] for r in rows]]
    assert result['counts']['rows'] == count
    with pytest.raises(ValueError, match='明细'):
        api.generate_template_document(tmp_path,form_id,'缺项.docx',{**fields,'明细':[{}]})


def test_task_lookup_exposes_all_draft_types_without_needing_their_names():
    task = '对方在仲裁裁决约定的付款期限后仍未履行，请替我方向法院要回裁决确定的钱。'
    catalog = api.list_templates(task=task)['templates']
    assert len({item['id'] for item in catalog}) == 138
    assert 'proc-arbitral-award-enforcement' in [item['id'] for item in catalog[:8]]
    assert all('input_fields' not in item and 'source' not in item for item in catalog)
    assert len(api.list_templates(task='整理本案', kind='contract')['templates']) == 8
    detail, = api.list_templates(template_id='proc-arbitral-award-enforcement')['templates']
    assert '提交日期' in detail['deferrable_fields']
    assert '执行余额与计算' not in detail['deferrable_fields']
    assert any('仲裁机构' in line and '作出' in line and '裁决编号及日期' in line for line in detail['field_layout'])


def test_award_field_is_validated_before_writing_a_registered_word(tmp_path):
    form, = api.list_templates(template_id='proc-arbitral-award-enforcement')['templates']
    facts = dict.fromkeys(form['input_fields'], '已读案卷事实')
    facts.update(仲裁机构='栖松仲裁委员会', 裁决编号及日期='（2031）栖仲裁字第179号，栖松仲裁委员会2031年8月25日作出')
    with pytest.raises(ValueError, match='裁决编号及日期'):
        api.generate_template_document(tmp_path,form['id'],'草稿.docx',facts,defer_formalities=True)
    assert not list(tmp_path.rglob('*.docx'))
    facts['裁决编号及日期']='（2031）栖仲裁字第179号裁决（2031年8月25日）'
    result=api.generate_template_document(tmp_path,form['id'],'草稿.docx',facts,defer_formalities=True,
                                          draft_origin_date='2031年12月5日')
    assert '栖松仲裁委员会作出（2031）栖仲裁字第179号裁决' in all_text(result['path'])
    assert '经办底稿日期：2031年12月5日' in Document(result['path']).core_properties.comments
    with ZipFile(result['path']) as archive:
        assert '2031年12月5日' not in archive.read('word/document.xml').decode('utf-8')


def test_lazy_server_advertises_the_drafting_workflow_in_the_model_system_context():
    import json
    from server import mcp
    catalog = api.MANIFEST.parents[2] / 'plugins/lazy-mcp/catalogs/qx_materials.json'
    advertised = json.loads(catalog.read_text(encoding='utf8'))['instructions']
    assert advertised == mcp.instructions
    for operation in ('list_document_templates(task=', 'current_case_id', 'read_case_material',
                      'generate_document_from_template(defer_formalities=true)', 'present'):
        assert operation in advertised


def test_field_visit_word_provides_printable_item_rows_and_unsigned_dates_only_for_the_requested_workflow(tmp_path):
    from docx import Document
    form, = api.list_templates(template_id='dd-solar')['templates']
    fields = {k:'本案核对事项' for k in form['input_fields']}
    fields['现场记录及补件'] = ('【待补件】1.权证复印件；2.结构核验意见；3.配电室资料。核实结论填写区及签名日期。\n'
                         '需补交的资料（逐项勾注）\n□ 承租人书面施工同意　□ 工程单位承载核验意见\n'
                         '□ 电网接入意见　□ 其他：＿＿＿＿')
    def render(name, auto, purpose, fmt=form, data=fields):
        receipt=api.generate_template_document(tmp_path,fmt['id'],name+'.docx',data,defer_formalities=auto,field_record=purpose)
        return Document(receipt['path'])
    doc=render('现场核查',True,'legal_engineering')
    records=[t for t in doc.tables if t.cell(0,0).text=='核对事项']
    assert records
    entries=[r for table in records for r in table.rows[1:]]
    assert {'权证复印件','结构核验意见','配电室资料','租赁及授权',
            '承租人书面施工同意','工程单位承载核验意见','电网接入意见'}.issubset({r.cells[0].text for r in entries})
    assert all(r.height.cm>=1.4 and r.cells[-1].text=='' and '□' in r.cells[1].text for r in entries)
    assert sum(r.cells[0].text=='' for r in entries)>=2
    signature=doc.tables[-1]
    assert [c.text for c in signature.rows[0].cells]==['签署角色','本人签名','实际签署日期']
    assert [r.cells[0].text for r in signature.rows[1:]]==['法务核对人','总工复核人']
    assert all(not r.cells[1].text and not r.cells[2].text for r in signature.rows[1:])
    assert not render('旧严格填写',False,'legal_engineering').tables
    assert not render('普通自动核查稿',True,None).tables
    other,=api.list_templates(template_id='proc-arbitration-claim')['templates']
    assert not render('其他文种',True,'legal_engineering',other,{k:'合成资料' for k in other['input_fields']}).tables


def test_automatic_draft_defers_signature_date_but_requires_actual_claim(tmp_path):
    form, = api.list_templates(template_id='proc-arbitral-award-enforcement')['templates']
    facts = {k: '本案记录载明的事项' for k in form['input_fields'] if k != '提交日期'}
    with pytest.raises(ValueError, match='提交日期'):
        api.generate_template_document(tmp_path,form['id'],'严格.docx',facts)
    for missing in ('', '【执行余额与计算待补】', '未提供'):
        with pytest.raises(ValueError, match='执行余额与计算'):
            api.generate_template_document(tmp_path,form['id'],'缺金额.docx',
                                           {**facts, '执行余额与计算':missing},defer_formalities=True)
    assert not list(tmp_path.rglob('*.docx'))
    result = api.generate_template_document(tmp_path,form['id'],'执行草稿.docx',facts,defer_formalities=True)
    assert result['deferred_fields'] == ['提交日期'] and result['warnings']
    assert '【提交日期待补】' in all_text(result['path'])
    assert '提交日期' not in facts
