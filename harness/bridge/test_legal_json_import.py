"""Offline dataset adapter regressions on small fictional laws."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "legacy" / "src"))
from cn_contract.assistant.tools.library import LegalLibraryAdapter
from cn_contract.domain import AssistantLibraryQuery
from cn_contract.library.catalog import connection, get_record, get_source
from cn_contract.library.index import activate_generation, build_generation
from cn_contract.library.json_laws import import_snapshot, provenance_for, verify_origin, verify_frozen_quote
from cn_contract.library.law_sections import iter_fragments
from cn_contract.library.service import read_original


def write_snapshot(path, commit="1" * 40, *, document=None, counts=None, slug="sample-law"):
    path.mkdir(parents=True, exist_ok=True)
    (path / "laws").mkdir(exist_ok=True)
    doc = document if document is not None else {
        "id": slug, "title": "虚构测试条例", "articleCount": 2, "sectionCount": 2,
        "status": "effective", "source": {"docxPath": "data/laws/unpublished.docx"},
        "sections": [
            {"id": "s1", "title": "第一编", "level": 1, "path": [], "order": 1},
            {"id": "s2", "title": "第一章", "level": 3, "path": ["第一编"], "order": 2},
        ],
        "articles": [
            {"id": "item-17-1", "text": "虚构增补\n保留第二行。", "displayNumber": "第十七条之一",
             "articleNumber": 17001, "path": ["第一编", "第一章"], "order": 4},
            {"id": "item-17", "text": "虚构普通条文。", "displayNumber": "第十七条",
             "articleNumber": 17, "path": ["第一编", "第一章"], "order": 3},
        ],
    }
    index = [{"slug": slug, "title": doc["title"], "outputPath": "data/processed/absent.json",
              "sectionCount": 2, "articleCount": 2, **(counts or {})}]
    files = {}
    for name, value in [("laws/index.json", index), (f"laws/{slug}.json", doc)]:
        raw = json.dumps(value, ensure_ascii=False).encode()
        (path / name).write_bytes(raw)
        files[name] = {"sha256": hashlib.sha256(raw).hexdigest()}
    (path / "snapshot.json").write_text(json.dumps({
        "repository": "https://github.com/lttxzmj/chinese-law-dataset",
        "commit": commit, "files": files}), encoding="utf8")
    return doc


class JsonLawTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root = self.base / "library"
        self.snapshot = self.base / "dataset"
        self.doc = write_snapshot(self.snapshot)

    def import_one(self):
        report = import_snapshot(self.root, self.snapshot, ["sample-law"])
        self.assertEqual(report["issues"], [])
        return report

    def test_verified_article_survives_added_section_headings_but_not_changed_proof(self):
        from unittest.mock import patch
        import legal_library_adapter as adapter
        from cn_contract.library.law_sections import import_laws
        local = self.base / 'local'
        local.mkdir()
        (local / '虚构测试条例.md').write_text('第十七条 虚构普通条文。\n第十七条之一 虚构增补\n保留第二行。', encoding='utf8')
        import_laws(self.root, local, 'independent')
        record = self.import_one()['record_ids'][0]
        part = next(f for f in iter_fragments(self.root, record) if f.article == '第十七条')
        proof = provenance_for(self.root, record, part.fragment_id)
        self.assertGreater(part.start, 0)
        text = self.doc['articles'][1]['text']
        # The comparison was made against the old view without the chapter headings.
        item = dict(file_sha256=proof['file_sha256'], article=part.article, fragment_sha256=part.text_sha256,
                    label_start=0, body_start=5, body_end=5 + len(text), source_kind='law_json',
                    commit=proof['commit'], source_path=proof['source_path'], json_pointer='/articles/1/text',
                    body_sha256=hashlib.sha256(text.encode()).hexdigest(), comparison='exact',
                    official_snapshot_sha256='a'*64, official_url='https://example.invalid', official_position='1',
                    official_fetch_utc='2026-01-01', official_body_sha256=proof['article_sha256'])
        activate_generation(self.root, build_generation(self.root))
        args = dict(generation_id=adapter.current_generation(self.root)['generation_id'],
                    record_id=record, fragment_id=part.fragment_id)
        with patch.dict(adapter._registry(), items=[item]):
            saved = adapter.read_law_range(self.root, **args)
            self.assertEqual(saved['quality']['official_comparison']['comparison'], 'exact')
            self.assertIn(text, adapter.read_history(self.root, saved['receipt'])['text'])
            with patch.dict(item, json_pointer='/articles/0/text'):
                self.assertIsNone(adapter.read_law_range(self.root, **args)['quality']['official_comparison'])
            with patch.dict(item, body_sha256='0'*64), self.assertRaisesRegex(ValueError, 'SNAPSHOT_MISMATCH'):
                adapter.read_law_range(self.root, **args)

    def test_read_search_and_old_same_external_id(self):
        from cn_contract.library.law_sections import import_laws
        local = self.base / 'local'
        local.mkdir()
        (local / '虚构测试条例.md').write_text('第十七条 虚构普通条文。\n第十七条之一 虚构增补\n保留第二行。', encoding='utf8')
        import_laws(self.root, local, 'independent')
        report = self.import_one()
        self.assertEqual(self.import_one()["inserted"], 0)
        key = report["record_ids"][0]
        rec = get_record(self.root, key)
        all_parts = list(iter_fragments(self.root, key))
        self.assertEqual([item.article for item in all_parts[:2]], [None, None])
        self.assertEqual(provenance_for(self.root,key,all_parts[0].fragment_id)['json_pointer'],'/sections/0/title')
        frags = [item for item in all_parts if item.article]
        self.assertEqual([item.article for item in frags], ["第十七条", "第十七条之一"])
        original = read_original(self.root, key, rec.version_id)
        self.assertEqual(original.source.kind, "law_json")
        proof = verify_origin(self.root, rec, frags[1], original.text)
        self.assertEqual(proof, provenance_for(self.root, key, frags[1].fragment_id))
        self.assertEqual((proof["external_id"], proof["json_pointer"]), ("item-17-1", "/articles/0/text"))
        self.assertEqual((proof["main_number"], proof["sub_number"], proof["reported_article_number"]), (17, 1, 17001))
        start, end = proof["view_text_start"], proof["view_text_end"]
        self.assertEqual(original.text[start:end], self.doc["articles"][0]["text"])
        self.assertEqual(original.raw_fields["sections"][1]["level"], 3)
        self.assertEqual(rec.fields["reported_status"], "effective")
        self.assertIsNone(rec.fields["reported_effective_date"])
        self.assertEqual(rec.fields["legal_status"], "unknown")
        activate_generation(self.root, build_generation(self.root))
        adapter = LegalLibraryAdapter(self.root)
        self.assertEqual(adapter.search(AssistantLibraryQuery(text="sample-law", kind="law_markdown")).citations[0].record_id, key)
        response = adapter.search(AssistantLibraryQuery(text="虚构增补", kind="law_markdown"))
        citation = next(c for c in response.citations if c.record_id == key)
        self.assertEqual(citation.fragment_id, frags[1].fragment_id)
        self.assertEqual(adapter.read_original(citation), citation)
        updated = deepcopy(self.doc)
        updated["articles"][0]["text"] = "虚构修改后的正文"
        write_snapshot(self.snapshot, "2" * 40, document=updated)
        key2 = self.import_one()["record_ids"][0]
        rec2 = get_record(self.root, key2)
        self.assertNotEqual(rec.version_id, rec2.version_id)
        self.assertEqual(read_original(self.root, key, rec.version_id).text, original.text)
        second = next(x for x in iter_fragments(self.root,key2) if provenance_for(self.root,key2,x.fragment_id)['external_id']=='item-17-1')
        self.assertEqual(provenance_for(self.root, key2, second.fragment_id)["external_id"], proof["external_id"])
        with self.assertRaises(ValueError):
            verify_origin(self.root, rec2, frags[1], original.text)

    def test_same_date_group_requires_complete_preamble_and_all_body(self):
        from cn_contract.library.law_sections import import_laws
        doc = deepcopy(self.doc)
        doc['promulgationDate'] = '2020-05-01'
        write_snapshot(self.snapshot, document=doc)
        body = '第一编\n第一章\n第十七条 虚构普通条文。\n第十七条之一 虚构增补\n保留第二行。'
        for key, preface in [('complete', '虚构测试条例\n（2020年5月1日通过）\n'),
                             ('different','虚构测试条例\n序言\n正文之外的实质规定。\n')]:
            folder=self.base/key
            folder.mkdir()
            (folder/'虚构测试条例_20200501.md').write_text(preface+body,'utf8')
            import_laws(self.root,folder,key)
        rec = get_record(self.root,self.import_one()['record_ids'][0])
        plan=json.loads(rec.fields['json_structure'])
        self.assertEqual(len(plan['equivalent_records']),1)
        grouped=get_record(self.root,plan['equivalent_records'][0])
        self.assertEqual(get_source(self.root,grouped.source_id).batch_id,'complete')

    def test_embedded_number_appendix_and_unverified_number(self):
        from cn_contract.library.law_sections import import_laws
        local=self.base/'text';local.mkdir()
        (local/'虚构测试条例.md').write_text('第一条 一段真实正文。\n第二条 二段真实正文。', 'utf8')
        import_laws(self.root,local,'independent')
        doc=deepcopy(self.doc)
        doc['articles'][1].update(text='一段真实正文。 第二条 二段真实正文。\n附件：\n独立附表。',displayNumber='第一条',articleNumber=1)
        doc['articles'][0].update(text='上游单方面标记的段落。',displayNumber='第八条',articleNumber=8)
        write_snapshot(self.snapshot,document=doc)
        rec=get_record(self.root,self.import_one()['record_ids'][0])
        parts=list(iter_fragments(self.root,rec.record_id))
        self.assertEqual([f.article for f in parts if f.article],['第一条','第二条'])
        original=read_original(self.root,rec.record_id,rec.version_id)
        by_text={original.text[f.start:f.end].strip():f for f in parts}
        self.assertEqual(by_text['第二条 二段真实正文。'].article,'第二条')
        self.assertEqual(by_text['附件：\n独立附表。'].role,'paragraph')
        self.assertIsNone(by_text['上游单方面标记的段落。'].article)
        for text in ('第二条 二段真实正文。','附件：\n独立附表。'):
            f=by_text[text]
            proof=provenance_for(self.root,rec.record_id,f.fragment_id)
            self.assertEqual(proof['json_pointer'],'/articles/1/text')
            self.assertEqual(doc['articles'][1]['text'][proof['json_text_start']:proof['json_text_end']].strip(),text)

    def test_missing_law_or_wrong_count_or_duplicate_ids(self):
        (self.snapshot / "laws/sample-law.json").unlink()
        report = import_snapshot(self.root, self.snapshot, ["sample-law"])
        self.assertEqual((report["failed"], report["inserted"]), (1, 0))
        write_snapshot(self.snapshot, counts={"sectionCount": 3})
        report = import_snapshot(self.root, self.snapshot, ["sample-law"])
        self.assertIn("COUNT", report["issues"][0]["reason"])
        self.doc["articles"][0]["id"] = self.doc["articles"][1]["id"]
        write_snapshot(self.snapshot, document=self.doc)
        report = import_snapshot(self.root, self.snapshot, ["sample-law"])
        self.assertIn("DUPLICATE", report["issues"][0]["reason"])

    def test_corrupt_snapshot_or_catalog_mapping_rejected(self):
        with (self.snapshot / "laws/sample-law.json").open("ab") as stream:
            stream.write(b" ")
        self.assertIn("HASH", import_snapshot(self.root, self.snapshot, ["sample-law"])["issues"][0]["reason"])
        write_snapshot(self.snapshot)
        key = self.import_one()["record_ids"][0]
        rec = get_record(self.root, key)
        original = read_original(self.root, key, rec.version_id)
        frag = list(iter_fragments(self.root, key))[0]
        with self.assertRaises(ValueError):
            verify_origin(self.root, rec, frag, "错误视图")
        with connection(self.root, writable=True) as db:
            db.execute("UPDATE json_law_articles SET external_id='wrong' WHERE fragment_id=?", (frag.fragment_id,))
        with self.assertRaises(ValueError):
            provenance_for(self.root, key, frag.fragment_id)
        source = get_source(self.root, rec.source_id)
        asset = self.root / "assets" / source.asset_key
        raw = asset.read_bytes()
        asset.write_bytes(raw.replace(b"effective", b"ineffectX"))
        with self.assertRaises(ValueError):
            read_original(self.root, key, rec.version_id)

    def test_frozen_pointer_and_offset_survive_reparse(self):
        from unittest.mock import patch
        self.import_one()
        activate_generation(self.root, build_generation(self.root))
        api = LegalLibraryAdapter(self.root)
        ref = api.search(AssistantLibraryQuery(text="虚构增补", kind="law_markdown")).citations[0]
        proof = provenance_for(self.root, ref.record_id, ref.fragment_id)
        raw = (self.snapshot / "laws/sample-law.json").read_bytes()
        with patch("cn_contract.library.json_laws._fragments", side_effect=AssertionError("current splitter used")):
            verify_frozen_quote(raw, proof, ref)
        for change in [{"json_pointer": "/articles/1/text"}, {"view_start": proof["view_start"]+1},
                       {"view_text_end": proof["view_text_end"]-1}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify_frozen_quote(raw, {**proof, **change}, ref)
        with self.assertRaises(ValueError):
            verify_frozen_quote(raw + b" ", proof, ref)


if __name__ == "__main__":
    unittest.main()
