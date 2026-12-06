from contextlib import closing
from io import BytesIO
import json
from pathlib import Path

import pypdfium2 as pdfium
from PIL import ImageChops, Image, ImageDraw, ImageFont

from privacy import prepare_upload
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
