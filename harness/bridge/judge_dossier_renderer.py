# -*- coding: utf-8 -*-
"""
法官背调与开庭提纲生成器

用法：
    python judge_dossier_renderer.py 内容稿.json 输出文件.docx

依赖：python-docx（pip install python-docx）

内容稿为 JSON，结构见 references/format.md。
表格结构与尺寸在成稿前校验。正文、引文与来源地址按输入保留。
"""

from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tempfile

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

SONG = "宋体"
HEI = "黑体"
GRAY = RGBColor(0x59, 0x59, 0x59)
BLACK = RGBColor(0x1A, 0x1A, 0x1A)
PAGE_W = 15.8  # 版心宽度，单位厘米


def run_font(run, font=SONG, size=12, bold=False, color=BLACK):
    run.font.name = font
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.append(rFonts)
    rFonts.set(qn("w:eastAsia"), font)
    rFonts.set(qn("w:ascii"), font)
    rFonts.set(qn("w:hAnsi"), font)


class Builder(object):
    def __init__(self):
        self.doc = Document()
        sec = self.doc.sections[0]
        sec.page_width = Cm(21.0)
        sec.page_height = Cm(29.7)
        sec.top_margin = Cm(2.6)
        sec.bottom_margin = Cm(2.4)
        sec.left_margin = Cm(2.6)
        sec.right_margin = Cm(2.6)
        self.sec = sec

        st = self.doc.styles["Normal"]
        st.font.name = SONG
        st.font.size = Pt(12)
        st.font.color.rgb = BLACK
        st.element.rPr.rFonts.set(qn("w:eastAsia"), SONG)
        st.paragraph_format.line_spacing = 1.5
        st.paragraph_format.space_before = Pt(0)
        st.paragraph_format.space_after = Pt(0)

        self._footer_page_number()

    # ---------- 页脚 ----------
    def _footer_page_number(self):
        p = self.sec.footer.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run()
        run_font(run, SONG, 9, False, GRAY)
        f1 = OxmlElement("w:fldChar"); f1.set(qn("w:fldCharType"), "begin")
        it = OxmlElement("w:instrText"); it.set(qn("xml:space"), "preserve"); it.text = " PAGE "
        f2 = OxmlElement("w:fldChar"); f2.set(qn("w:fldCharType"), "end")
        run._r.append(f1); run._r.append(it); run._r.append(f2)

    # ---------- 区块 ----------
    def title(self, text):
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(6)
        p.paragraph_format.space_after = Pt(6)
        p.paragraph_format.line_spacing = 1.2
        run_font(p.add_run(text), SONG, 24, True)

    def subtitle(self, text):
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.line_spacing = 1.2
        run_font(p.add_run(text), SONG, 10.5, False, GRAY)
        pPr = p._element.get_or_add_pPr()
        pbdr = OxmlElement("w:pBdr")
        bottom = OxmlElement("w:bottom")
        bottom.set(qn("w:val"), "single")
        bottom.set(qn("w:sz"), "6")
        bottom.set(qn("w:space"), "6")
        bottom.set(qn("w:color"), "BFBFBF")
        pbdr.append(bottom)
        pPr.append(pbdr)

    def h1(self, text):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(15)
        p.paragraph_format.space_after = Pt(5)
        p.paragraph_format.line_spacing = 1.3
        p.paragraph_format.keep_with_next = True
        run_font(p.add_run(text), HEI, 14.5, True)

    def h2(self, text):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(8)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.line_spacing = 1.4
        p.paragraph_format.keep_with_next = True
        run_font(p.add_run(text), SONG, 12.5, True)

    def body(self, text):
        p = self.doc.add_paragraph()
        p.paragraph_format.line_spacing = 1.5
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(1)
        p.paragraph_format.first_line_indent = Cm(0.6)
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        run_font(p.add_run(text), SONG, 12)

    def item(self, num, head, text):
        p = self.doc.add_paragraph()
        p.paragraph_format.line_spacing = 1.5
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(1)
        p.paragraph_format.left_indent = Cm(1.5)
        p.paragraph_format.first_line_indent = Cm(-1.5)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(1.5))
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        run_font(p.add_run("%s\t" % num), SONG, 12, True)
        run_font(p.add_run(head), SONG, 12, True)
        run_font(p.add_run(text), SONG, 12)

    def tip(self, text):
        p = self.doc.add_paragraph()
        p.paragraph_format.line_spacing = 1.45
        p.paragraph_format.space_before = Pt(3)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.left_indent = Cm(0.6)
        p.paragraph_format.right_indent = Cm(0.4)
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        run_font(p.add_run(text), SONG, 11, False, RGBColor(0x33, 0x33, 0x33))

    def caption(self, text):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(10)
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.keep_with_next = True
        run_font(p.add_run(text), SONG, 11, True, GRAY)

    def pagebreak(self):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.add_run().add_break(WD_BREAK.PAGE)

    def table(self, headers, widths, rows, font_size=9.5, center_cols=None, row_height=None):
        if not isinstance(headers, list) or not headers or not all(isinstance(h, str) for h in headers):
            raise ValueError("表头必须是非空的文字数组")
        if not isinstance(widths, list) or len(widths) != len(headers):
            raise ValueError("列宽数量应与表头列数一致")
        if not all(is_positive_number(w) for w in widths):
            raise ValueError("列宽应为大于零的有限数值")
        if sum(widths) > PAGE_W + 1e-9:
            raise ValueError("表格宽度超过版心，请将列宽合计调整至十五点八厘米以内")
        if not isinstance(rows, list):
            raise ValueError("表格行必须是数组")
        if center_cols is None:
            center_cols = [0]
        if not isinstance(center_cols, list) or not all(type(i) is int and 0 <= i < len(headers) for i in center_cols):
            raise ValueError("居中列序号应为从零开始的有效列下标")
        if not is_positive_number(font_size) or (row_height is not None and not is_positive_number(row_height)):
            raise ValueError("表格字号和行高应为大于零的有限数值")
        t = self.doc.add_table(rows=1, cols=len(headers))
        t.style = "Table Grid"
        t.alignment = WD_TABLE_ALIGNMENT.CENTER
        t.autofit = False
        for i, w in enumerate(widths):
            t.columns[i].width = Cm(w)

        hdr = t.rows[0]
        trPr = hdr._tr.get_or_add_trPr()
        el = OxmlElement("w:tblHeader")
        el.set(qn("w:val"), "true")
        trPr.append(el)
        for i, h in enumerate(headers):
            c = hdr.cells[i]
            c.width = Cm(widths[i])
            c.text = ""
            p = c.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.line_spacing = 1.2
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            run_font(p.add_run(h), SONG, font_size, True)
            tcPr = c._tc.get_or_add_tcPr()
            shd = OxmlElement("w:shd")
            shd.set(qn("w:val"), "clear")
            shd.set(qn("w:color"), "auto")
            shd.set(qn("w:fill"), "F2F2F2")
            tcPr.append(shd)

        for row_number, row in enumerate(rows, start=1):
            if not isinstance(row, list) or len(row) != len(headers):
                raise ValueError("表格第 %d 行应有 %d 个单元格" % (row_number, len(headers)))
            cells = t.add_row().cells
            for ci, val in enumerate(row):
                if not isinstance(val, str):
                    raise ValueError("表格第 %d 行第 %d 列应为文字" % (row_number, ci + 1))
                c = cells[ci]
                c.width = Cm(widths[ci])
                c.text = ""
                p = c.paragraphs[0]
                p.paragraph_format.line_spacing = 1.2
                p.paragraph_format.space_before = Pt(2)
                p.paragraph_format.space_after = Pt(2)
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER if ci in center_cols else WD_ALIGN_PARAGRAPH.LEFT
                run_font(p.add_run(val), SONG, font_size)
            if row_height:
                t.rows[-1].height = Pt(row_height)
        return t


def is_positive_number(value):
    return type(value) in (int, float) and 0 < value <= sys.float_info.max


def add_source_ledger(builder, rows, offset):
    labels = {'material': '原文已匹配', 'oral': '当事人口述 · 待佐证', 'pending': '待核'}
    builder.caption('本案判断与材料依据')
    table = builder.table(['判断或问题', '来源与核验情况'], [7.3, 8.5],
                          [[row['judgment'], ''] for row in rows], center_cols=[])
    for number, (row, cells) in enumerate(zip(rows, table.rows[1:]), offset + 1):
        paragraph = cells.cells[1].paragraphs[0]
        status = row['status']
        color = BLACK if status == 'material' else RGBColor.from_string('825119')
        run_font(paragraph.add_run(labels[status]), SONG, 10, True, color)
        if status == 'material':
            link = OxmlElement('w:hyperlink')
            link.set(qn('w:anchor'), f'QxDossierRef{number}')
            run = paragraph.add_run(f'　查看引文 {number}')
            run_font(run, SONG, 10, False, RGBColor.from_string('235975'))
            run.underline = True
            link.append(run._r)
            paragraph._p.append(link)
        if row.get('reason'):
            run_font(paragraph.add_run('\n' + row['reason']), SONG, 9.5)


def add_source_excerpts(builder, ledger):
    for number, row in enumerate(ledger, 1):
        if row['status'] != 'material':
            continue
        from material_scan import location_label
        locator = location_label(row) or f"片段 {row['chunk'] + 1}"
        builder.caption(f"引文 {number}　{row['path']} · 版本 {row['version']} · {locator}")
        paragraph = builder.doc.paragraphs[-1]
        start, end = OxmlElement('w:bookmarkStart'), OxmlElement('w:bookmarkEnd')
        start.set(qn('w:name'), f'QxDossierRef{number}')
        start.set(qn('w:id'), str(number))
        end.set(qn('w:id'), str(number))
        paragraph.runs[0]._r.addprevious(start)
        paragraph._p.append(end)
        builder.body(row['quote'])
        paragraph = builder.doc.add_paragraph()
        run_font(paragraph.add_run('SHA-256 ' + row['sha256']), SONG, 8, False, GRAY)


def render(spec, *, source_ledger=None):
    """Render a supplied outline only; return verified DOCX bytes for publication."""
    if not isinstance(spec, dict) or not isinstance(spec.get("blocks"), list):
        raise ValueError("内容稿需要提供 blocks 区块数组")
    b = Builder()
    for name, add in (("title", b.title), ("subtitle", b.subtitle)):
        if name in spec and not isinstance(spec[name], str):
            raise ValueError("%s 应为文字" % name)
        if spec.get(name):
            add(spec[name])

    text_blocks = {"h1": b.h1, "h2": b.h2, "body": b.body, "tip": b.tip, "caption": b.caption}
    has_ledger = any(isinstance(block, dict) and block.get('type') == 'source_ledger' for block in spec['blocks'])
    legacy_notice = source_ledger[0]['reason'] if source_ledger and not has_ledger else ''
    ledger_entries = []
    for number, blk in enumerate(spec["blocks"], start=1):
        if not isinstance(blk, dict) or not isinstance(blk.get("type"), str):
            raise ValueError("第 %d 个区块缺少有效类型" % number)
        kind = blk["type"]
        if kind in text_blocks:
            if not isinstance(blk.get("text"), str):
                raise ValueError("第 %d 个区块缺少有效文字" % number)
            text_blocks[kind](blk["text"])
        elif kind == "item":
            values = [blk.get(key, "") for key in ("num", "head", "text")]
            if not all(isinstance(value, str) for value in values):
                raise ValueError("第 %d 个条目的序号、标题和内容应为文字" % number)
            b.item(*values)
        elif kind == "pagebreak":
            b.pagebreak()
        elif kind == "table":
            if legacy_notice:
                b.tip(legacy_notice)
                legacy_notice = ''
            b.table(
                blk.get("headers"),
                blk.get("widths"),
                blk.get("rows", []),
                font_size=blk.get("font", 9.5),
                center_cols=blk.get("center_cols", [0]),
                row_height=blk.get("row_height"),
            )
        elif kind == "source_ledger":
            # A standalone JSON file has no case read receipts to authenticate.
            offset = len(ledger_entries)
            if source_ledger is None:
                rows = [{'judgment': row['judgment'], 'status': 'oral' if row['kind'] == 'oral' else 'pending',
                         'reason': row.get('reason', '')} for row in blk['rows']]
            else:
                rows = source_ledger[offset:offset + len(blk['rows'])]
            add_source_ledger(b, rows, offset)
            ledger_entries.extend(rows)
        else:
            raise ValueError("未知区块类型：%s" % kind)

    if legacy_notice:
        b.tip(legacy_notice)
    add_source_excerpts(b, ledger_entries)
    stream = BytesIO()
    b.doc.save(stream)
    stream.seek(0)
    report = inspect_document(Document(stream))
    heading_chars = sum(len("".join(spec.get(key, "").split())) for key in ("title", "subtitle"))
    if report["characters"] <= heading_chars:
        raise ValueError("内容稿没有可写入的文字或表格内容")
    return stream.getvalue()


def inspect_document(doc):
    texts = [p.text for p in doc.paragraphs]
    for tb in doc.tables:
        for r in tb.rows:
            for c in r.cells:
                texts.append(c.text)
    joined = "\n".join(texts)

    return {
        "characters": len("".join(joined.split())), "paragraphs": len(doc.paragraphs),
        "tables": len(doc.tables),
        "ascii_punctuation": sum(ch.isascii() and not ch.isalnum() and not ch.isspace() for ch in joined),
    }


def build(spec, out_path):
    data = render(spec)
    dest = Path(out_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        temp_path.write_bytes(data)
        os.replace(temp_path, dest)
    finally:
        temp_path.unlink(missing_ok=True)
    return inspect_document(Document(BytesIO(data)))


def main():
    if len(sys.argv) != 3:
        print("用法：python judge_dossier_renderer.py 内容稿.json 输出文件.docx")
        return 2
    spec_path, out_path = sys.argv[1], sys.argv[2]
    try:
        if Path(out_path).suffix.lower() != ".docx" or Path(out_path).resolve() == Path(spec_path).resolve():
            raise ValueError("请另选 .docx 输出文件")
        with open(spec_path, "r", encoding="utf-8-sig") as f:
            report = build(json.load(f), out_path)
    except (ValueError, OSError) as error:
        print("生成失败：%s" % error, file=sys.stderr)
        return 1
    print("输出文件：%s" % out_path)
    print("字符数：{characters}　段落数：{paragraphs}　表格数：{tables}".format(**report))
    print("半角标点：{ascii_punctuation} 处。请按原文核对来源与引用。".format(**report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
