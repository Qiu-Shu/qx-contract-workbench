"""Rebuild a PDF exclusively from reviewed text. No original PDF objects are copied."""
import ctypes
from contextlib import closing, ExitStack
from difflib import SequenceMatcher
from io import BytesIO
from itertools import groupby
import json
from pathlib import Path
import re
import sqlite3
import unicodedata

import pypdfium2 as pdfium
from pypdfium2 import raw
from PIL import ImageFont

from material_scan import source_layout


def _tables(page):
    """Use only the cells of a rectangular grid; never copy source paths."""
    vector_page = page.filter(lambda obj: obj['object_type'] in {'line', 'rect'})
    grids = []
    for table in vector_page.find_tables():
        if len(table.rows) < 2 or len(table.columns) < 2 or len(table.cells) > 4096:
            continue
        for row in table.rows:
            if all(row.cells):
                grids.append([(l, page.height - b, r, page.height - t) for l, t, r, b in row.cells])
    return grids


def _native_rows(page, grids):
    rows = []
    ox, oy, _, _ = page.get_bbox()
    with closing(page.get_textpage()) as text:
        position = 0
        grid_rows = []
        for boxes in grids:
            fields = [(text.get_text_bounded(*box).strip(), box) for box in boxes]
            nonempty = [(value, box) for value, box in fields if value]
            if nonempty:
                grid_rows.append(nonempty)
        for line in text.get_text_bounded().splitlines():
            if not line.strip():
                continue
            slots = []
            fields = [(value, None) for value in _cells(line)]
            for ri, row in enumerate(grid_rows):
                if ' '.join(value for value, _ in row) == ' '.join(line.split()):
                    fields = grid_rows.pop(ri)
                    break
            for cell, box in fields:
                with closing(text.search(cell, index=position, match_case=True)) as search:
                    occurrence = search.get_next()
                if occurrence is None:
                    raise ValueError('原页文字无法定位')
                start, length = occurrence
                position = start + length
                x, y = ctypes.c_double(), ctypes.c_double()
                if (abs(raw.FPDFText_GetCharAngle(text, start)) > 0.02
                        or not raw.FPDFText_GetCharOrigin(text, start, x, y)):
                    raise ValueError('原页文字方向不支持原位输出')
                size = raw.FPDFText_GetFontSize(text, start)
                if box and not (box[0] <= x.value <= box[2] and box[1] <= y.value <= box[3]):
                    raise ValueError('表格文字位置无法核对')
                slots.append((x.value - ox, y.value - oy, size, box[2] - 2 if box else None, cell))
            rows.append((line, slots))
    return rows


def _cells(line):
    return re.split(r'\t+| {2,}', line.strip())


def _reviewed_cells(original, reviewed, cells):
    if len(cells) == 1:
        return [reviewed.strip()]
    # Preserve only separators that survive the review. If an edit joins cells, reflow.
    blocks = SequenceMatcher(None, original, reviewed, autojunk=False).get_matching_blocks()
    ends = []
    pos = 0
    for value in cells[:-1]:
        start = original.find(value, pos)
        if start < 0:
            return []
        pos = start + len(value)
        if pos >= len(original) or not original[pos].isspace():
            return []
        end = next((b + pos - a for a, b, n in blocks if a <= pos < a + n), None)
        if end is None:
            return []
        ends.append(end)
    return [reviewed[a:b].strip() for a, b in zip([0, *ends], [*ends, len(reviewed)])]


def _ocr_rows(source):
    index = source.parent / '.qx-materials' / 'index.sqlite'
    if not index.is_file():
        return {}
    by_page = {}
    with closing(sqlite3.connect(index.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        chunks = db.execute('SELECT page,location,text FROM chunks WHERE path=? AND location LIKE ? '
                            'ORDER BY ordinal', (source.name, '%:ocr-row:%'))
        for number, location, text in chunks:
            parsed = source_layout({'location': location})
            if not parsed:
                raise ValueError('扫描文字缺少位置')
            match, info = parsed
            rows = by_page.setdefault(number, [])
            if int(match[4]) == 0:
                rows.append([text, info])
            else:
                rows[-1][0] += text
    return by_page


def _scan_slots(info, text, width, height):
    if info.get('rotation_degrees') or set(info.get('flags', ())) & {
            'uncertain_geometry', 'overlapping_geometry', 'sideways_geometry'}:
        raise ValueError('扫描位置未经确认')
    iw, ih = info['image_size']
    slots = []
    values = text.split('\t')
    if len(values) != len(info['boxes']):
        raise ValueError('扫描栏数与文字不符')
    for box, value in zip(info['boxes'], values):
        xs, ys = zip(*box)
        left, bottom = min(xs) * width / iw, height - max(ys) * height / ih
        size = (max(ys) - min(ys)) * height / ih
        slots.append((left, bottom + size * .12, size * .88, None, value))
    return slots


def _lines(text):
    return unicodedata.normalize('NFC', text).splitlines()


def _page_layout(document, source, original, reviewed, vector):
    sizes, rows, borders = [], [], []
    scanned = _ocr_rows(source)
    for index in range(len(document)):
        with closing(document[index]) as page:
            width, height = page.get_size()
            sizes.append((width, height))
            if page.get_rotation():
                return None
            grid = _tables(vector.pages[index]) if (page.get_bbox()[:2] == (0, 0)
                                                    and any(o.type == raw.FPDF_PAGEOBJ_PATH for o in page.get_objects(max_depth=1))) else []
            borders.append(sorted({edge for row in grid for l, b, r, t in row for edge in
                                   ((l,b,r,b), (l,t,r,t), (l,b,l,t), (r,b,r,t))}))
            page_rows = _native_rows(page, grid)
            for text, info in scanned.get(index + 1, []):
                page_rows.append((text, _scan_slots(info, text, width, height)))
            rows.extend((index, text, slots) for text, slots in page_rows)
    original_lines, reviewed_lines = _lines(original), reviewed.splitlines()
    if len(original_lines) != len(reviewed_lines) or any(
            bool(before.strip()) != bool(after.strip()) for before, after in zip(original_lines, reviewed_lines)):
        return None
    if [line for line in original_lines if line.strip()] != [
            unicodedata.normalize('NFC', text) for _, text, _ in rows]:
        return None
    pages = [(size, [], grid) for size, grid in zip(sizes, borders)]
    for (index, before, slots), line in zip(rows, (ln for ln in reviewed_lines if ln.strip())):
        width, height = sizes[index]
        values = _reviewed_cells(before, line, [slot[4] for slot in slots])
        if len(slots) != len(values):
            return None
        for i, ((x, y, size, edge, _), value) in enumerate(zip(slots, values)):
            if not (0 <= x < width and 0 <= y < height and 1 <= size <= height):
                return None
            right = edge or (slots[i + 1][0] - 2 if i + 1 < len(slots) else width)
            if right <= x:
                return None
            pages[index][1].append((x, y, size, right - x, value))
    return pages


def _missing(face, characters):
    missing = face.getmask('\U0010ffff', mode='L')
    def supported(ch):
        glyph = face.getmask(ch, mode='L')
        return glyph.getbbox() and (glyph.size != missing.size or bytes(glyph) != bytes(missing))
    return {ch for ch in characters if not supported(ch)}


def _fonts(text):
    if text.isascii():
        yield None, ImageFont.load_default(size=64), None
    # Pillow resolves these filenames in the system font directories on each platform.
    characters = {ch for ch in text if not ch.isspace()}
    for name in ('simhei.ttf', 'simsun.ttc', 'PingFang.ttc', 'STHeiti Medium.ttc',
                 'Songti.ttc', 'NotoSansCJK-Regular.ttc', 'NotoSansSC-Regular.ttf',
                 'NotoSansSC-VF.ttf', 'Arial Unicode.ttf', 'DejaVuSans.ttf'):
        try:
            face = ImageFont.truetype(name, 64)
        except OSError:
            continue
        missing = _missing(face, characters)
        if not missing:
            yield Path(face.path), face, None
            continue
        # Windows forms often combine Chinese text with checked and unchecked boxes.
        try:
            symbols = ImageFont.truetype('seguisym.ttf', 64)
        except OSError:
            continue
        if not _missing(symbols, missing):
            yield Path(face.path), face, (Path(symbols.path), missing)


def _wrapped(text, face, max_width):
    for line in text.expandtabs(4).splitlines():
        if not line:
            yield ''
        while line:
            low, high = 1, min(256, len(line))
            while low < high:
                mid = (low + high + 1) // 2
                if face.getlength(line[:mid]) <= max_width:
                    low = mid
                else:
                    high = mid - 1
            yield line[:low]
            line = line[low:]


def _flow(size, text, face):
    width, height = size
    if not (216 <= width <= 1600 and 250 <= height <= 2000):
        width, height = 595, 842
    margin, pts, leading = 36, 11, 16
    pages = []
    y = 0
    for line in _wrapped(text, face, (width - 2 * margin) * 64 / pts):
        if y < margin:
            pages.append(((width, height), [], []))
            y = height - margin - pts
        if line.strip():
            pages[-1][1].append((margin, y, pts, width - 2 * margin, line))
        y -= leading
    return pages


def _font(doc, path):
    if path is None:
        return pdfium.PdfFont.load_standard(doc, 'Helvetica')
    data = path.read_bytes()
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    handle = raw.FPDFText_LoadFont(doc, buffer, len(data), raw.FPDF_FONT_TRUETYPE, 1)
    if handle:
        return pdfium.PdfFont(handle, needs_free=True)


def _place_line(doc, page, height, fonts, symbols, line):
    x, y, pts, available, value = line
    parts = groupby(value, symbols.__contains__) if symbols else [(False, value)]
    runs, advance, extent = [], 0, 0
    for use_symbol, chars in parts:
        font = fonts[use_symbol]
        run = ''.join(chars) if symbols else value
        encoded = run.encode('utf-16-le') + b'\x00\x00'
        string = (ctypes.c_ushort * (len(encoded) // 2)).from_buffer_copy(encoded)
        obj = pdfium.PdfObject(raw.FPDFPageObj_CreateTextObj(doc, font, pts))
        if not raw.FPDFText_SetText(obj, string):
            return False
        page.insert_obj(obj)
        _, bottom, right, top = obj.get_bounds()
        if y + bottom < -.5 or y + top > height + .5:
            return False
        runs.append((advance, obj))
        extent = max(extent, advance + right)
        if symbols:
            # Ink bounds omit trailing spaces. Advance by the actual font widths.
            width = ctypes.c_float()
            for ch in run:
                if not raw.FPDFFont_GetGlyphWidth(font, ord(ch), pts, width):
                    return False
                advance += width.value
    scale = min(1, available / max(extent, 1))
    if scale < .7:
        return False
    for offset, obj in runs:
        obj.set_matrix(pdfium.PdfMatrix(scale, 0, 0, 1, x + offset * scale, y))
    return True


def _write(pages, font_path, fallback=None):
    with pdfium.PdfDocument.new() as doc:
        with ExitStack() as stack:
            fonts = []
            for path in ([font_path, fallback[0]] if fallback else [font_path]):
                font = _font(doc, path)
                if not font:
                    return None
                fonts.append(stack.enter_context(closing(font)))
            for (width, height), lines, borders in pages:
                with closing(doc.new_page(width, height)) as page:
                    for x0, y0, x1, y1 in borders:
                        path = pdfium.PdfObject(raw.FPDFPageObj_CreateNewPath(x0, y0))
                        raw.FPDFPath_LineTo(path, x1, y1)
                        raw.FPDFPageObj_SetStrokeWidth(path, .6)
                        raw.FPDFPageObj_SetStrokeColor(path, 60, 60, 60, 255)
                        raw.FPDFPath_SetDrawMode(path, raw.FPDF_FILLMODE_NONE, 1)
                        page.insert_obj(path)
                    for line in lines:
                        if not _place_line(doc, page, height, fonts, fallback and fallback[1], line):
                            return None
                    page.gen_content()
            dest = BytesIO()
            doc.save(dest)
            return dest.getvalue()


def _readback(data):
    words = []
    with pdfium.PdfDocument(data) as document:
        for i in range(len(document)):
            with closing(document[i]) as page, closing(page.get_textpage()) as textpage:
                words.extend(textpage.get_text_bounded().split())
    return ''.join(words)


def write_reviewed_pdf(source: Path, original_text: str, reviewed_text: str, destination: Path) -> str:
    """Keep verified page/line anchors or paginate the reviewed text in a clean PDF."""
    import pdfplumber
    from pdfminer.pdfexceptions import PDFException
    from pdfplumber.utils.exceptions import PdfminerException
    source, destination = Path(source), Path(destination)
    if source.resolve() == destination.resolve() or destination.exists() and destination.samefile(source):
        raise ValueError('请将脱敏副本写入新文件。')
    with pdfium.PdfDocument(source) as doc:
        size = doc.get_page_size(0)
        try:
            with pdfplumber.open(source) as vector:
                layout = _page_layout(doc, source, original_text, reviewed_text, vector)
        except (ValueError, TypeError, IndexError, KeyError, ZeroDivisionError, sqlite3.Error,
                pdfium.PdfiumError, PdfminerException, PDFException):
            layout = None
    required = ''.join(reviewed_text.split())
    if not required or '\x00' in reviewed_text:
        raise ValueError('PDF 导出需要有效的复核文字。')
    for font_path, face, fallback in _fonts(reviewed_text):
        for mode in ('layout', 'reflow'):
            pages = layout if mode == 'layout' else _flow(size, reviewed_text, face)
            if pages is None:
                continue
            data = _write(pages, font_path, fallback)
            if data and _readback(data) == required:
                destination.write_bytes(data)
                return mode
    raise ValueError('本机字体未能完整绘制和验证复核文字。请安装覆盖这些字符的字体后重试。')
