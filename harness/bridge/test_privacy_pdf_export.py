from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import sys

import pypdfium2 as pdfium
import pytest
from PIL import ImageChops, Image, ImageDraw, ImageFont

from privacy import finalize_review, prepare_upload
from test_privacy import native_pdf


def check_output(path, expected):
    pages = []
    with pdfium.PdfDocument(path) as doc:
        assert doc.count_attachments() == 0
        for index in range(len(doc)):
            with closing(doc[index]) as page, closing(page.get_textpage()) as text:
                assert all(obj.type == pdfium.raw.FPDF_PAGEOBJ_TEXT for obj in page.get_objects())
                with closing(page.render(scale=1.5)) as bitmap:
                    image = bitmap.to_pil().convert('L')
                    assert ImageChops.difference(image, Image.new('L', image.size, 255)).getbbox()
                pages.append((page.get_size(), text.get_text_bounded()))
    assert ''.join(''.join(text.split()) for _, text in pages) == ''.join(expected.split())
    return pages


def test_reviewed_mixed_native_scanned_pdf_keeps_page_and_line_positions(tmp_path):
    from privacy_pdf_export import write_reviewed_pdf
    source = tmp_path / '合同.pdf'
    scan = BytesIO()
    image = Image.new('RGB', (1100, 220), 'white')
    ImageDraw.Draw(image).text((60, 70), '13900139000', fill='black', font=ImageFont.load_default(size=48))
    image.save(scan, format='PDF')
    with pdfium.PdfDocument(native_pdf()) as doc, pdfium.PdfDocument(scan.getvalue()) as second:
        doc.import_pages(second)
        doc.save(source)
    result = prepare_upload(str(source), str(tmp_path / 'vault'), review=True)
    assert result['status'] == 'ready', result
    review_path = Path(result['review_path'])
    review = json.loads(review_path.read_text(encoding='utf-8'))
    assert '13700137000' in review['original_text'] and '13900139000' in review['original_text']
    output = tmp_path / '复核.pdf'
    assert write_reviewed_pdf(review_path.parent / 'original.pdf', review['original_text'],
                              review['safe_text'], output) == 'layout'
    pages = check_output(output, review['safe_text'])
    assert len(pages) == 2 and pages[0][0] == (600, 300)
    assert all('【脱敏-' in text for _, text in pages)
    with pdfium.PdfDocument(output) as doc, closing(doc[0]) as page, closing(page.get_textpage()) as text:
        left, bottom, _, _ = text.get_charbox(0)
        assert abs(left - 30) < 12 and abs(bottom - 240) < 8


def test_free_edit_reflows_only_reviewed_chinese_across_pages(tmp_path):
    from privacy_pdf_export import write_reviewed_pdf
    source = tmp_path / 'source.pdf'
    source.write_bytes(native_pdf())
    reviewed = '\n'.join(f'第{i}条 复核后保留的公开条件，甲乙双方签字。' for i in range(80))
    output = tmp_path / 'reviewed.pdf'
    assert write_reviewed_pdf(source, '13700137000', reviewed, output) == 'reflow'
    pages = check_output(output, reviewed)
    assert len(pages) >= 2


def test_table_cell_edit_keeps_second_column_and_only_recreates_grid_lines(tmp_path):
    import privacy_pdf_export as export
    source = tmp_path / 'table.pdf'
    lines = [(40, 240, 12, 180, 'Name'), (260, 240, 12, 180, 'Amount'),
             (40, 210, 12, 180, 'Alex'), (260, 210, 12, 180, '100.00 USD')]
    grid = [(30, y, 470, y) for y in (200, 230, 260)] + [(x, 200, x, 260) for x in (30, 250, 470)]
    # Independent source decoration is outside the grid.
    source.write_bytes(export._write([((500, 300), lines, [*grid, (15, 20, 70, 55)])], None))
    with pdfium.PdfDocument(source) as doc, closing(doc[0]) as page, closing(page.get_textpage()) as text:
        original = text.get_text_bounded()
    assert 'Alex 100.00 USD' in original
    reviewed = original.replace('Alex', '【已复核姓名】')
    output = tmp_path / 'table-result.pdf'
    assert export.write_reviewed_pdf(source, original, reviewed, output) == 'layout'
    with pdfium.PdfDocument(output) as doc, closing(doc[0]) as page, closing(page.get_textpage()) as text:
        with closing(text.search('100.00')) as search:
            index, _ = search.get_next()
            assert 257 <= text.get_charbox(index)[0] <= 265
        assert 'Alex' not in text.get_text_bounded()
        edges = [obj.get_bounds() for obj in page.get_objects() if obj.type == pdfium.raw.FPDF_PAGEOBJ_PATH]
        assert edges and all(bottom > 190 for _, bottom, _, _ in edges)
        with closing(page.render(scale=1.5)) as bitmap:
            assert bitmap.to_pil().convert('L').getextrema()[0] < 60


@pytest.mark.skipif(sys.platform != 'win32', reason='Windows system symbol font')
def test_pdf_preserves_checked_and_unchecked_symbols_without_copying_private_parts(tmp_path):
    source = tmp_path / '合成附件.pdf'
    with pdfium.PdfDocument(native_pdf()) as original:
        original.new_attachment('原始名单.txt').set_data(b'PRIVATE_CONTACTS')
        original.save(source)
    before = source.read_bytes()
    vault = tmp_path / 'vault'
    result = prepare_upload(str(source), str(vault), review=True)
    review = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    edited = '☑已核验 ☐待核验 ☒不适用\n联系人☎：' + review['safe_text'] + '\n支付金额 ￥1024.00'
    final = finalize_review(str(vault), review['document_id'], review['review_token'],
                            edited, export_format='pdf')
    assert final['status'] == 'ready', final
    output = Path(final['safe_path'])
    pages = check_output(output, edited)
    assert len(pages) == 1 and '13700137000' not in pages[0][1]
    with pdfium.PdfDocument(output) as doc, closing(doc[0]) as page, closing(page.get_textpage()) as text:
        with closing(page.render(scale=2)) as bitmap:
            image = bitmap.to_pil().convert('L')
            icons = []
            for symbol in '☑☐☒':
                with closing(text.search(symbol)) as search:
                    index, _ = search.get_next()
                l, b, r, t = text.get_charbox(index)
                icon = image.crop((2*l, image.height - 2*t, 2*r, image.height - 2*b))
                assert icon.getextrema()[0] < 128
                icons.append(icon.resize((16, 16)).tobytes())
            assert len(set(icons)) == 3
    assert source.read_bytes() == before


def test_pdf_rejects_source_and_alias_destinations(tmp_path):
    from privacy_pdf_export import write_reviewed_pdf
    source = tmp_path / '原件.pdf'
    source.write_bytes(native_pdf())
    alias = tmp_path / '同一文件.pdf'
    alias.hardlink_to(source)
    for dest in (source, alias):
        with pytest.raises(ValueError, match='新文件'):
            write_reviewed_pdf(source, '13700137000', '复核稿', dest)
    assert source.read_bytes() == native_pdf()


def test_unrenderable_edit_does_not_leave_a_partial_pdf(tmp_path):
    source = tmp_path / '原件.pdf'
    source.write_bytes(native_pdf())
    vault = tmp_path / 'vault'
    result = prepare_upload(str(source), str(vault), review=True)
    review = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    failed = finalize_review(str(vault), review['document_id'], review['review_token'],
                             '不支持的字符\U0010ffff', export_format='pdf')
    assert failed['error_code'] == 'EXPORT_FAILED' and not list((vault / 'exports').iterdir())
    assert source.read_bytes() == native_pdf()
