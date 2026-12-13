"""Synthetic contract opinion output: safety, completeness and original protection."""
from html.parser import HTMLParser
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

from docx import Document
from lxml import etree as ET
import pytest

import contract_opinion as api
from business_store import CaseStore
from reader import parse


class Markup(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.tags = []; self.links = []; self.text = []
        self.feed(text)

    def handle_starttag(self, tag, attributes):
        self.tags.append(tag)
        if tag == 'a': self.links.append(dict(attributes))

    def handle_data(self, data):
        self.text.append(data)


def test_all_user_text_is_escaped_but_explicit_https_link_is_clickable(tmp_path):
    attack = '<script>alert("甲&乙")</script><img src=x onerror=alert(1)>'
    result = api.write_contract_opinion(tmp_path, '合成意见.html', attack, attack, [{
        'heading': attack, 'paragraphs': [attack],
        'table': {'headers': [attack, '原条款', '风险', '建议'], 'rows': [[attack, '甲', '乙', '丙']]},
        'references': [{'label': attack, 'url': 'https://example.org/law?x=1&y=2'}],
        'subsections': [{'heading': '替换条款🙂', 'paragraphs': [attack]}],
    }])
    content = Path(result['html_path']).read_text(encoding='utf-8'); parsed = Markup(content)
    assert result['status'] == 'draft' and 'script' not in parsed.tags and 'img' not in parsed.tags
    assert parsed.links[0]['href'] == 'https://example.org/law?x=1&y=2'
    assert '&lt;script&gt;' in content and 'Content-Security-Policy' in content
    assert ''.join(parsed.text).count(attack) >= 7
    doc = Document(result['word_path'])
    assert doc.paragraphs[0].text == attack
    with ZipFile(result['word_path']) as archive:
        for name in archive.namelist():
            if name.endswith(('.xml', '.rels')): ET.fromstring(archive.read(name))
        rels = ET.fromstring(archive.read('word/_rels/document.xml.rels'))
        assert any(rel.get('Target') == 'https://example.org/law?x=1&y=2' for rel in rels)


@pytest.mark.parametrize('url', ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>',
                                  'file:///C:/private.txt', '//example.org', 'https://example.org/\nattack',
                                  'https://example.org/"onmouseover="alert(1)', 'https://user:secret@example.org'])
def test_unsafe_references_fail_before_any_files_are_written(tmp_path, url):
    with pytest.raises(ValueError):
        api.write_contract_opinion(tmp_path, 'bad', '合成审查意见', '', [{
            'heading': '依据', 'references': [{'label': '来源', 'url': url}],
        }])
    assert not list(tmp_path.rglob('*.html')) and not list(tmp_path.rglob('*.docx'))


def test_all_long_unicode_sections_rows_and_subsections_survive(tmp_path):
    long = '第α项🧾意见：应核对原件，不加入未经证实的结论。\n'*300
    rows = [[f'风险{i}', f'第{i}条', '合成风险说明', long if i == 19 else f'第{i}项建议'] for i in range(20)]
    sections = [{'heading': f'章节{i}', 'paragraphs': [f'自由章节{i}，事实仅供测试。']} for i in range(25)]
    sections.append({'heading': '风险表', 'paragraphs': [long],
                     'table': {'headers': ['级别', '条款', '意见', '建议'], 'rows': rows},
                     'subsections': [{'heading': '替换条款A', 'paragraphs': [long]},
                                     {'heading': '替换条款B', 'paragraphs': ['最后一项不会遗漏。']}],
                     'references': [{'label': '合成来源α', 'url': 'http://example.org/reference'}]})
    result = api.write_contract_opinion(tmp_path, '完整意见.docx', '合成合同审查意见', 'Unicode与长文本排版测试', sections)
    html = Markup(Path(result['html_path']).read_text(encoding='utf-8'))
    assert ''.join(html.text).count(long) == 3 and '最后一项不会遗漏。' in ''.join(html.text)
    doc = Document(result['word_path']); body = '\n'.join(p.text for p in doc.paragraphs)
    assert body.count(long) == 2 and all(f'自由章节{i}，事实仅供测试。' in body for i in range(25))
    assert len(doc.tables[0].rows) == 21 and doc.tables[0].rows[-1].cells[3].text == long
    ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
    assert doc.tables[0].rows[0]._tr.xpath('./w:trPr/w:tblHeader')
    assert doc.tables[0].rows[1]._tr.xpath('./w:trPr/w:cantSplit')
    assert not doc.tables[0].rows[-1]._tr.xpath('./w:trPr/w:cantSplit')
    assert result['counts'] == {'sections': 28, 'paragraphs': 28, 'tables': 1, 'rows': 20, 'references': 1}


def test_existing_files_and_same_name_outputs_are_never_overwritten(tmp_path):
    drafts = tmp_path / 'drafts'; drafts.mkdir()
    originals = {drafts/'意见.docx': b'original Word', drafts/'意见.html': b'original HTML'}
    for path, data in originals.items(): path.write_bytes(data)
    one = api.write_contract_opinion(tmp_path, '意见', '合成', '', [])
    saved = {Path(one[key]): Path(one[key]).read_bytes() for key in ('html_path', 'word_path')}
    two = api.write_contract_opinion(tmp_path, '意见.html', '另一次合成', '', [])
    assert one['html_path'] != two['html_path'] and one['word_path'] != two['word_path']
    assert all(path.read_bytes() == data for path, data in (originals | saved).items())
    for name in ('../escape', 'folder/name', 'CON', ''):
        with pytest.raises(ValueError): api.write_contract_opinion(tmp_path, name, '标题', '', [])


def test_mismatched_table_cells_and_invalid_xml_text_are_not_silently_dropped(tmp_path):
    with pytest.raises(ValueError):
        api.write_contract_opinion(tmp_path, 'bad', '标题', '', [{'table': {'headers': ['甲', '乙'], 'rows': [['一格']]}}])
    with pytest.raises(ValueError):
        api.write_contract_opinion(tmp_path, 'bad', '标题', '', [{'paragraphs': ['控制字符\x00不得丢失']}])
    assert not list(tmp_path.rglob('*.docx'))


def opinion_text(result):
    word = Document(result['word_path'])
    html = Markup(Path(result['html_path']).read_text(encoding='utf-8'))
    return '\n'.join(p.text for p in word.paragraphs), ''.join(html.text)


def test_independent_rewrite_is_visibly_unchecked_in_both_formats(tmp_path):
    result = api.write_contract_opinion(tmp_path, '意见', '付款意见', sections=[{'paragraphs': ['预付款改为50%。']}])
    assert result['status'] == 'draft' and 'note_versions' not in result
    for body in opinion_text(result):
        assert '未核草稿' in body and '预付款改为50%。' in body


def test_saved_opinion_requires_the_archived_text_behind_each_matched_quote(tmp_path):
    cases = CaseStore(tmp_path)
    case = cases.create('合成原件变动')['id']
    source = tmp_path / '订单.txt'
    text = '预付款按合同总价60%支付。'
    source.write_text(text, encoding='utf8')
    cases.store.register(source.name)
    parse(cases.store, source.name)
    cases.link_materials(case, [source.name])
    note = cases.add_note(case, 'contract_review', text, citations=[
        dict(path=source.name, exact_quote=text, start=0, end=len(text))])
    assert note['citations'][0]['status'] == 'matched'
    request = dict(note_id=note['id'], content_sha256=note['content_sha256'], meta={'qxProject':case})
    result = api.write_contract_opinion(tmp_path, '归档意见', **request)
    assert all(body.count(text) == 2 for body in opinion_text(result))
    with cases.db() as db:
        db.execute('UPDATE legal_material_chunks SET text=?', ('预付款按合同总价50%支付。',))
    with pytest.raises(ValueError, match='原文位置'):
        api.write_contract_opinion(tmp_path, '不可核实', **request)
    assert not list(tmp_path.rglob('不可核实.*'))


def test_card_and_both_saved_formats_use_the_same_record_and_original_after_reimport(tmp_path, monkeypatch):
    import business_server as legal
    import server
    from mcp.server.mcpserver.exceptions import ToolError

    cases = CaseStore(tmp_path)
    monkeypatch.setattr(server, 'store', cases.store)
    monkeypatch.setattr(legal, 'cases', cases)
    case = cases.create('合成采购订单')['id']
    other = cases.create('另一案件')['id']
    context = SimpleNamespace(request_context=SimpleNamespace(meta={'qxProject': case}))
    source = tmp_path / '采购订单.docx'
    quote = '预付款按合同总价的60%支付。'

    def import_order(text):
        doc = Document()
        doc.add_paragraph(text)
        doc.save(source)
        cases.store.register(source.name)
        parse(cases.store, source.name)
        cases.link_materials(case, [source.name])

    import_order(quote)
    read = cases.read_material(case, source.name, issue_receipts=True)
    ref = dict(path=source.name, quote=quote, read_id=read['chunks'][0]['read_id'])
    content = '已保存意见：' + quote + '\n' + '合成材料。' * 850 + '\n结尾仍为60%。'
    args = dict(case_id=case, kind='contract_review', content=content, citations=[ref], request_id='同次请求')
    cases.add_note(**args)  # Simulate a committed save with the reply lost before the caller saw it.
    reopened = CaseStore(tmp_path)
    note = reopened.add_note(**args)
    assert reopened.get(case)['total_notes'] == 1
    assert note['content_sha256'] == sha256(content.encode()).hexdigest()
    assert reopened.read_note(case, note['id'])['content_sha256'] == note['content_sha256']
    with pytest.raises(ValueError, match='同一请求'):
        reopened.add_note(**dict(args, content='预付款50%。'))

    request = dict(filename='付款意见', note_id=note['id'], content_sha256=note['content_sha256'])
    for override in [dict(title='50%'), dict(subtitle='50%'), dict(sections=[{'paragraphs':['预付款50%。']}]),
                     dict(content_sha256='0'*64), dict(note_id=''), dict(content_sha256='')]:
        with pytest.raises(ToolError):
            server.write_contract_opinion(**{**request, **override}, ctx=context)
    for owner in (None, other):
        with pytest.raises(ToolError):
            server.write_contract_opinion(**request, ctx=SimpleNamespace(request_context=SimpleNamespace(meta={'qxProject':owner})))
    assert not (tmp_path/'drafts').exists()
    draft = server.write_contract_opinion('备选', '另拟', [{'paragraphs': ['预付款50%。']}], ctx=context)
    assert draft['status'] == 'draft' and draft['case_id'] == case
    assert all(draft[key]['relative_path'].startswith(f'drafts/{case}/') for key in ('word','html'))

    import_order('新版改为50%。')
    with monkeypatch.context() as failure:
        def full_disk(*args):
            raise OSError('full disk')
        failure.setattr(api, '_publish_html', full_disk)
        with pytest.raises(ToolError, match='磁盘'):
            server.write_contract_opinion(**request, ctx=context)
        assert not list(tmp_path.rglob('付款意见.*'))
    result = server.write_contract_opinion(**request, ctx=context)
    expected = {k:note[k] for k in ('id','kind','content_sha256','citations','warnings','source')}
    card = legal.export_case(case, note_ids=[note['id']], expected_note=expected)
    assert result['status'] == 'saved_review' and result['case_id'] == card['case_id'] == case
    assert result['note_versions'] == card['note_versions'] == [{'id':note['id'],'sha256':note['content_sha256']}]
    assert result['citations'] == card['citations'] == note['citations']
    assert result['citations'][0]['sha256'] == read['sha256']
    for file in (result['word'], result['html'], card):
        assert file['relative_path'].startswith(f'drafts/{case}/')
        assert sha256(Path(file['path']).read_bytes()).hexdigest() == file['sha256']
    for body in (*opinion_text(result), '\n'.join(p.text for p in Document(card['path']).paragraphs)):
        assert '已保存意见：' + quote in body and '结尾仍为60%。' in body and '50%' not in body
        assert source.name in body and 'Word 正文第 1 段' in body and '原始稿' in body and '版本 1' in body
        assert 'SHA-256' not in body and read['sha256'] not in body and read['chunks'][0]['location'] not in body
    assert reopened.get(case)['total_notes'] == 1

    edited = reopened.add_note(case, 'contract_review', '预付款50%。', supersedes=note['id'],
                               citations=[dict(ref, claim='预付款50%。')])
    assert edited['verification'] == 'unverified' and edited['id'] != note['id']
    with pytest.raises(ToolError):
        server.write_contract_opinion(**request, ctx=context)
