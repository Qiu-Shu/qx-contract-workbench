"""Exercise Word generation with the supplied fictional example and malformed tables."""
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest

from docx import Document

import judge_dossier_renderer as renderer


SKILL = Path(__file__).resolve().parents[1] / "config" / "skills" / "judge-background-dossier"


class DossierRenderTests(unittest.TestCase):
    def test_bundled_examples_keep_tables_and_pagination(self):
        for name, expected_rows in (("examples/example.json", [6, 11]),
                                    ("templates/blank_outline.json", [17, 11])):
            with self.subTest(name=name):
                spec = json.loads((SKILL / name).read_text(encoding="utf-8"))
                doc = Document(BytesIO(renderer.render(spec)))
                self.assertEqual(doc.paragraphs[0].text, spec["title"])
                self.assertEqual([len(t.rows) for t in doc.tables], expected_rows)
                self.assertEqual(len(doc.element.xpath('.//w:br[@w:type="page"]')), 2)
                for tb in doc.tables:
                    self.assertEqual(len(tb._tbl.xpath("./w:tblPr/w:tblLayout")), 1)
                    self.assertEqual(len(tb._tbl.xpath("./w:tr[1]/w:trPr/w:tblHeader")), 1)

    def test_exact_source_facts_and_identifiers_survive_round_trip(self):
        source = "合成来源 https://court.example.invalid/case?id=A-07&v=2"
        quote = "卷 A-07 原文“(2026)样01”及 12.50% 待核。"
        spec = {"blocks": [
            {"type": "body", "text": quote},
            {"type": "table", "headers": ["资料", "出处"], "widths": [4, 11.8],
             "rows": [["来源待核", source], ["长段落", quote * 60]]},
        ]}
        doc = Document(BytesIO(renderer.render(spec)))
        self.assertEqual([p.text for p in doc.paragraphs], [quote])
        self.assertEqual(doc.tables[0].cell(1, 1).text, source)
        self.assertEqual(doc.tables[0].cell(2, 1).text, quote * 60)

    def test_printable_template_matches_the_editable_outline(self):
        templates = SKILL / "templates"
        spec = json.loads((templates / "blank_outline.json").read_text(encoding="utf-8"))
        rendered = Document(BytesIO(renderer.render(spec)))
        printable = Document(templates / "法官背调与开庭提纲模板.docx")
        self.assertEqual([p.text for p in printable.paragraphs], [p.text for p in rendered.paragraphs])
        for stored, expected in zip(printable.tables, rendered.tables, strict=True):
            self.assertEqual([[cell.text for cell in row.cells] for row in stored.rows],
                             [[cell.text for cell in row.cells] for row in expected.rows])

    def test_malformed_tables_do_not_create_or_replace_documents(self):
        base = {"type": "table", "headers": ["渠道", "结果"], "widths": [4, 11.8],
                "rows": [["材料", "待核"]]}
        with tempfile.TemporaryDirectory() as tmp:
            saved = Path(tmp) / "原稿.docx"
            saved.write_bytes(b"prior content")
            new = Path(tmp) / "新稿.docx"
            for name, override in (
                ("wide", {"widths": [8, 8]}), ("nonpositive", {"widths": [0, 4]}),
                ("wrong width count", {"widths": [4]}),
                ("short row", {"rows": [["材料"]]}),
                ("long row", {"rows": [["材料", "待核", "补充"]]}),
                ("string row", {"rows": ["待核"]}),
            ):
                for dest in (new, saved):
                    with self.subTest(name=name, output=dest.name):
                        with self.assertRaises(ValueError):
                            renderer.build({"blocks": [dict(base, **override)]}, dest)
                        self.assertEqual(list(Path(tmp).iterdir()), [saved])
                        self.assertEqual(saved.read_bytes(), b"prior content")

    def test_missing_content_does_not_generate_a_blank_report(self):
        for spec in ({}, {"blocks": []}, {"blocks": [{"type": "pagebreak"}]},
                     {"blocks": [{"type": "body", "text": None}]}):
            with self.subTest(spec=spec), self.assertRaises(ValueError):
                renderer.render(spec)


if __name__ == "__main__":
    unittest.main()
