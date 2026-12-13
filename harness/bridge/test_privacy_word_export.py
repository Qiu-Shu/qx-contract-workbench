from pathlib import Path
from zipfile import ZipFile
import json

from docx import Document
from docx.enum.text import WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm

import privacy
from privacy_word_export import write_reviewed_word


def test_reviewed_word_preserves_form_layout_and_only_delivers_confirmed_text(tmp_path):
    source = tmp_path / 'source.docx'
    doc = Document()
    doc.core_properties.author = '秘密作者'
    doc.sections[0].page_width = Cm(21)
    p = doc.add_paragraph('姓名：')
    p.add_run('李').bold = True
    p.add_run('明').bold = True
    doc.add_paragraph('签字：').add_run('       ').underline = True
    row = doc.add_table(rows=1, cols=2).rows[0]
    row.cells[0].text = '联系电话'
    row.cells[1].text = '13800138000'
    doc.save(source)
    original_bytes = source.read_bytes()
    vault = tmp_path / 'vault'
    result = privacy.prepare_upload(str(source), str(vault), review=True)
    review = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    approved = review['safe_text'].replace('联系电话', '联系方式')
    final = privacy.finalize_review(str(vault), review['document_id'], review['review_token'], approved)
    published = Path(final['safe_path']).read_text(encoding='utf-8')
    target = tmp_path / 'copy.docx'
    assert write_reviewed_word(source, review['original_text'], published, target) == 'layout'
    clean = Document(target)
    assert clean.sections[0].page_width == doc.sections[0].page_width
    assert clean.paragraphs[0].paragraph_format.space_after.pt == 10
    assert clean.paragraphs[0].runs[0].font.size.pt == 11
    assert clean.paragraphs[0].runs[0].font.name == 'Cambria'
    assert clean.paragraphs[1].runs[-1].underline
    assert [cell.text for cell in clean.tables[0].rows[0].cells] == approved.split('\n')[-1].split('\t')
    assert '\n'.join([p.text for p in clean.paragraphs] +
                     ['\t'.join(c.text for c in clean.tables[0].rows[0].cells)]) == approved
    with ZipFile(target) as package:
        assert all(name.startswith('word/') or name in {'[Content_Types].xml', '_rels/.rels'} for name in package.namelist())
        xml = b''.join(package.read(part) for part in package.namelist())
        for secret in ('秘密作者', '李明', '13800138000', '联系电话'):
            assert secret.encode() not in xml
    assert source.read_bytes() == original_bytes


def test_word_reflows_only_reviewed_text_when_source_has_different_structure(tmp_path):
    source = tmp_path / 'source.docx'
    doc = Document()
    doc.add_paragraph('内部原件')
    doc.save(source)
    target = tmp_path / 'clean.docx'
    reviewed = '重新编辑的第一段\n\n第二段\t附注'
    assert write_reviewed_word(source, '内部原件', reviewed, target) == 'reflow'
    assert '\n'.join(p.text for p in Document(target).paragraphs) == reviewed


def test_word_export_drops_other_stories_revisions_and_source_metadata(tmp_path):
    source = tmp_path / 'original.docx'
    doc = Document()
    doc.sections[0].header.paragraphs[0].text = '隐藏页眉'
    doc.sections[0].footer.paragraphs[0].text = '隐藏页脚'
    run = doc.add_paragraph().add_run('保留的段落')
    doc.add_comment(run, '内部批注', author='私人作者')
    deleted = OxmlElement('w:del')
    deleted.set(qn('w:author'), '修订作者')
    deleted_run = OxmlElement('w:r')
    deleted_value = OxmlElement('w:delText')
    deleted_value.text = '已删除秘密'
    deleted_run.append(deleted_value)
    deleted.append(deleted_run)
    run._r.getparent().append(deleted)
    doc.save(source)
    target = tmp_path / 'clean.docx'
    assert write_reviewed_word(source, '保留的段落', '核准的段落', target) == 'layout'
    with ZipFile(target) as package:
        assert set(package.namelist()) == {'word/document.xml', '[Content_Types].xml', '_rels/.rels'}
        xml = package.read('word/document.xml').decode()
        assert all(value not in xml for value in ('隐藏页眉', '隐藏页脚', '内部批注', '私人作者', '修订作者', '已删除秘密', '保留的段落'))
    assert Document(target).paragraphs[0].text == '核准的段落'


def test_word_export_retains_page_breaks_without_counting_them_as_reviewed_words(tmp_path):
    source = tmp_path / 'pages.docx'
    doc = Document()
    doc.add_paragraph('第一页').add_run().add_break(WD_BREAK.PAGE)
    doc.add_page_break()
    doc.add_paragraph('下一页')
    doc.save(source)
    target = tmp_path / 'clean.docx'
    assert write_reviewed_word(source, '第一页\n\n下一页', '第一页\n\n核准文字', target) == 'layout'
    assert len(Document(target)._element.xpath('.//w:br[@w:type="page"]')) == 2


def test_word_reflows_manual_addition_in_hidden_vertical_merge_continuation(tmp_path):
    source = tmp_path / '合成表格.docx'
    doc = Document()
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).merge(table.cell(1, 0)).text = '款项'
    table.cell(0, 1).text = '第一期30%'
    table.cell(1, 1).text = '第二期70%'
    doc.save(source)
    before = source.read_bytes()
    vault = tmp_path / 'vault'
    result = privacy.prepare_upload(str(source), str(vault), review=True)
    preview = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    approved = preview['safe_text']
    assert approved == '款项\t第一期30%\n\t第二期70%'

    def export(text):
        return privacy.finalize_review(str(vault), preview['document_id'], preview['review_token'],
                                       text, export_format='docx')

    same = export(approved)
    assert same['layout'] == 'layout'
    assert Document(same['safe_path']).tables[0].cell(1, 0).text == '款项'
    edited = approved.replace('\n\t', '\n复核加注\t')
    changed = export(edited)
    assert changed['layout'] == 'reflow'
    assert '\n'.join(p.text for p in Document(changed['safe_path']).paragraphs) == edited
    assert source.read_bytes() == before
