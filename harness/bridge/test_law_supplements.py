"""Regression for omitted annexes and an archived official edition."""
import hashlib
import json
from io import BytesIO
from zipfile import ZipFile
import pytest

from cn_contract.library.index import activate_generation, build_generation
from cn_contract.library.law_sections import import_laws, iter_fragments
from cn_contract.library.portability import copy_library
from legal_library_adapter import read_law_range, search_laws

def test_image_only_pdf_cannot_be_registered_as_searchable_text():
    from contextlib import closing
    import pypdfium2 as pdfium
    from cn_contract.library.supplements import official_pdf_text
    data = BytesIO()
    with closing(pdfium.PdfDocument.new()) as pdf:
        pdf.new_page(300, 400).close()
        pdf.save(data)
    with pytest.raises(ValueError, match='LAW_PDF_TEXT_MISSING'):
        official_pdf_text(data.getvalue())

def test_verified_word_main_story_identifies_pagination_shapes():
    from cn_contract.library.supplements import official_word_text
    def document(box):
        raw=BytesIO()
        with ZipFile(raw,'w') as z:
            z.writestr('word/document.xml',f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>{box}</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r><w:r><w:t>第八条</w:t><w:tab/><w:t>本条正文。</w:t></w:r></w:p><w:bookmarkEnd w:id="1"/><w:sectPr/></w:body></w:document>')
        return raw.getvalue()
    assert official_word_text(document('— 3 —'),'official_docx_main_story')=='第八条\t本条正文。'
    with pytest.raises(ValueError,match='UNSUPPORTED'):
        official_word_text(document('图示内的正文'),'official_docx_main_story')

def test_archived_government_publication_uses_only_its_article_body():
    from cn_contract.library.supplements import official_html_text
    html='<p>导航</p><div id="zoom"><p>示例条例</p><p>第一条　<span>完整句。</span></p></div><p>页脚</p>'.encode()
    assert official_html_text(html)=='示例条例\n第一条　完整句。'
    gazette='<div class="news_cont_d_wrap"><p>第一条 总则。</p><ol><li><p>第二条 适用范围。</p></li></ol></div>'.encode()
    assert official_html_text(gazette)=='第一条 总则。\n第二条 适用范围。'
    heading='<h1><span>示例条例</span></h1>'.encode()
    assert official_html_text(heading+gazette,'official_html_heading_paragraphs')=='示例条例\n第一条 总则。\n第二条 适用范围。'
    with pytest.raises(ValueError,match='HEADING'):
        official_html_text(heading+heading+gazette,'official_html_heading_paragraphs')
    ministry='<div class="article"><div>示例条例</div><br/>第一条 内容。\x00<br/><font>免责声明：本网站法规文本来源于第三方。</font></div>'.encode()
    assert official_html_text(ministry,'official_html_linebreaks')=='示例条例\n第一条 内容。'
    with pytest.raises(ValueError):
        official_html_text(html+html)

def test_omitted_annex_and_official_edition_survive_restore(tmp_path):
    originals, db = tmp_path / 'source', tmp_path / 'library'
    originals.mkdir()
    raw = '第一条 正文。\n附件：合成示意图（略）'.encode()
    (originals / '合成条例_20250101.md').write_bytes(raw)
    import_laws(db, originals, 'fixture')
    activate_generation(db, build_generation(db))
    source = hashlib.sha256(raw).hexdigest()
    pdf = b'%PDF-1.4 synthetic test file'
    filehash = hashlib.sha256(pdf).hexdigest()
    official = db / 'supplements'
    official.mkdir()
    (official / (filehash+'.pdf')).write_bytes(pdf)
    item = {'id':'a'*32,'title':'合成条例','published':'2025-01-01','format':'pdf','sha256':filehash,'embedded_media':0}
    item['annex_sources'] = [{'publisher':'原发布机关','scope':'附件一','url':'https://www.gov.cn/gongbao/test.htm'}]
    (official / 'editions.json').write_text(json.dumps({source:item}),encoding='utf-8')
    for library in (db, tmp_path/'restored'):
        if library != db:
            copy_library(db, library)
            assert (library/'supplements'/(filehash+'.pdf')).read_bytes() == pdf
        hit, = search_laws(library,'合成条例第一条')['matches']
        result = read_law_range(library, **hit['locator'])
        assert result['quality']['missing_attachment_count'] == 1
        assert result['quality']['legal_status'] == 'unverified'
        assert result['quality']['official_edition']['sha256'] == filehash
        assert result['quality']['official_edition']['annex_sources'] == item['annex_sources']
        assert result['quality']['official_edition']['url'] == 'https://flk.npc.gov.cn/detail?id='+'a'*32
        assert result['receipt']['native_ref']['quote'] == '第一条 正文。\n'
        locator = hit['locator']
        appendix, = (f for f in iter_fragments(library, locator['record_id']) if f.article is None)
        attached = read_law_range(library, **{**locator, 'fragment_id': appendix.fragment_id, 'offset': 0})
        assert attached['quality']['instrument_role'] == 'support'
        assert attached['receipt']['native_ref']['quote'] == '附件：合成示意图（略）'

