from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from business_store import CaseStore
from reader import parse


class ContractCitationTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.workspace = Path(directory.name)
        self.cases = CaseStore(self.workspace)

    def test_each_parsed_version_survives_reimport_without_a_prior_read(self):
        cases = self.cases
        cid = cases.create('合同版本回退')['id']
        path = self.workspace / 'order.txt'
        revisions = ['发货前支付60%。', '验收后支付50%。', '发货前支付60%。']
        links = []
        for index, original in enumerate(revisions):
            path.write_text(original, encoding='utf8')
            if index == 1:
                cases.store.register(path.name)
            links.append(cases.link_materials(cid, [path.name])['materials'][0])
            parse(cases.store, path.name)
        self.assertEqual([link['version'] for link in links], [1, 2, 3])
        self.assertEqual(links[0]['sha256'], links[2]['sha256'])
        self.assertEqual(len({link['link_id'] for link in links}), 3)
        path.unlink()
        reopened = CaseStore(self.workspace)
        for link, original in zip(links, revisions):
            with self.subTest(version=link['version']):
                result = reopened.read_material(cid, path.name, version=link['version'])
                self.assertEqual([chunk['text'] for chunk in result['chunks']], [original])
                self.assertTrue(result['historical_snapshot'])
                self.assertEqual(result['material']['link_id'], link['link_id'])

    def test_rolled_back_bytes_cannot_supply_an_unparsed_old_version(self):
        cases = self.cases
        cid = cases.create('未解析的原稿')['id']
        path = self.workspace / 'order.txt'
        for original in ['付款60%。', '付款50%。', '付款60%。']:
            path.write_text(original, encoding='utf8')
            cases.link_materials(cid, [path.name])
        parse(cases.store, path.name)
        result = cases.read_material(cid, path.name, version=1)
        self.assertFalse(result['chunks'])
        self.assertTrue(result['warnings'])
        old = cases.validate_citations(cid, [{'path': path.name, 'quote': '付款60%。', 'version': 1}])
        self.assertEqual(old['citations'][0]['status'], 'unverified')
        self.assertEqual(old['citations'][0]['version'], 1)
        current = cases.read_material(cid, path.name, version=3)
        self.assertEqual(current['chunks'][0]['text'], '付款60%。')

    def test_snapshot_warnings_follow_recovered_scan_page(self):
        import json
        from PIL import Image

        cases = self.cases
        cid = cases.create('两页扫描件')['id']
        path = self.workspace / 'scan.tiff'
        with Image.new('RGB', (16, 16), 'white') as front, Image.new('RGB', (16, 16), 'grey') as back:
            front.save(path, save_all=True, append_images=[back])
        cases.link_materials(cid, [path.name])
        pages = [([{'value': '第一页正文', 'location': 'image:1:line'}], []), OSError('第二页暂不可读'),
                 ([{'value': '第二页正文', 'location': 'image:2:line'}], ['第二页日期需核对'])]
        with patch('material_scan.ocr_rows', side_effect=pages):
            parse(cases.store, path.name)
            partial = cases.read_material(cid, path.name, version=1)
            self.assertEqual(partial['status'], 'partial')
            self.assertTrue(any(w.startswith('未完成页 2') for w in partial['warnings']))
            parse(cases.store, path.name, start_page=2, page_count=1)
        restored = CaseStore(self.workspace).read_material(cid, path.name, version=1)
        self.assertEqual(restored['status'], 'ready')
        self.assertEqual([c['text'] for c in restored['chunks']], ['第一页正文', '第二页正文'])
        self.assertFalse(any(w.startswith('未完成页 2') for w in restored['warnings']))
        self.assertTrue(any('OCR' in w for w in restored['warnings']))
        self.assertIn('第二页日期需核对', restored['warnings'])
        # Simulate a completed archive created by the older build, with no source left to reparse.
        path.unlink()
        with cases.db() as db:
            db.execute('UPDATE legal_material_snapshots SET warnings=? WHERE link_id=?',
                       (json.dumps(['未完成页 2：OSError', 'OCR 数字需核对']), restored['material']['link_id']))
        old = cases.read_material(cid, path.name, version=1)
        self.assertFalse(any(w.startswith('未完成页 2') for w in old['warnings']))
        self.assertIn('OCR 数字需核对', old['warnings'])

    def test_delayed_link_cannot_promote_an_older_registration(self):
        first = self.cases
        second = CaseStore(self.workspace)
        cid = first.create('两个会话同时关联合同')['id']
        path = self.workspace / 'order.txt'
        path.write_text('付款60%。', encoding='utf8')
        first.link_materials(cid, [path.name])
        register = first.store.register

        def register_then_finish_other_session(name):
            old = register(name)
            path.write_text('付款50%。', encoding='utf8')
            second.link_materials(cid, [name])
            parse(second.store, name)
            return old

        with patch.object(first.store, 'register', register_then_finish_other_session):
            with self.assertRaisesRegex(ValueError, '重新关联'):
                first.link_materials(cid, [path.name])
        retry = first.link_materials(cid, [path.name])['materials'][0]
        self.assertEqual(retry['version'], 2)
        current = first.read_material(cid, path.name)
        self.assertEqual(current['chunks'][0]['text'], '付款50%。')
        self.assertEqual(current['material_version'], 2)

    def test_delayed_import_cannot_replace_a_newer_parsed_index(self):
        import os

        first = self.cases
        second = CaseStore(self.workspace)
        cid = first.create('两个会话同时导入')['id']
        open_db = first.store.db

        for name, newer, preserve_time in [('order.txt', '验收后支付50%。', False), ('sync.txt', '付款50%。', True)]:
            with self.subTest(path=name):
                path = self.workspace / name
                path.write_text('付款60%。', encoding='utf8')
                first.link_materials(cid, [name])
                saved = path.stat()

                def finish_other_session_before_write():
                    path.write_text(newer, encoding='utf8')
                    if preserve_time:
                        os.utime(path, ns=(saved.st_atime_ns, saved.st_mtime_ns))
                    second.link_materials(cid, [name])
                    parse(second.store, name)
                    return open_db()

                with patch.object(first.store, 'db', finish_other_session_before_write):
                    with self.assertRaisesRegex(ValueError, '文件正在变化'):
                        first.store.register(name)
                current = second.read_material(cid, name)
                self.assertEqual(current['chunks'][0]['text'], newer)
                self.assertEqual(current['material_version'], 2)

    def test_alternate_word_revision_cannot_claim_an_incompatible_archive(self):
        from docx import Document
        from docx.oxml import OxmlElement

        cases = self.cases
        cid = cases.create('带修订的付款条款')['id']
        path = self.workspace / 'order.docx'
        document = Document()
        payment = document.add_paragraph('付款比例：')
        deadline = document.add_paragraph()
        for paragraph, tag, value in [(payment, 'del', '60%。'), (payment, 'ins', '50%。'), (deadline, 'ins', '十日内付款。')]:
            change = OxmlElement('w:' + tag)
            run = OxmlElement('w:r')
            node = OxmlElement('w:delText' if tag == 'del' else 'w:t')
            node.text = value
            run.append(node)
            change.append(run)
            paragraph._p.append(change)
        document.save(path)
        cases.link_materials(cid, [path.name])
        parse(cases.store, path.name, revision_mode='original')
        first = cases.add_note(cid, 'review', '初稿付款条款。', citations=[{'path': path.name, 'quote': '60%'}])
        self.assertEqual(first['verification'], 'matched')
        parse(cases.store, path.name, revision_mode='accepted_view')
        live = cases.read_material(cid, path.name)
        self.assertEqual([chunk['text'] for chunk in live['chunks']], ['付款比例：50%。', '十日内付款。'])
        refs = [{'path': path.name, 'quote': quote} for quote in ('50%', '十日内付款')]
        self.assertEqual(len(cases.validate_citations(cid, refs)['warnings']), 2)
        second = cases.add_note(cid, 'review', '修订稿付款条款。', citations=refs)
        self.assertEqual(second['verification'], 'unverified')
        self.assertEqual(len(second['warnings']), 2)
        self.assertTrue(all('location' not in item for item in second['citations']))
        original = CaseStore(self.workspace).read_material(cid, path.name, version=first['citations'][0]['version'])
        self.assertEqual([chunk['text'] for chunk in original['chunks']], ['付款比例：60%。'])

    def test_repeated_quote_needs_a_chunk_before_it_can_point_to_one(self):
        cases = self.cases
        cid = cases.create('重复付款条款')['id']
        quote = '支付合同总价的60%。'
        path = self.workspace / 'order.txt'
        path.write_text(quote.ljust(4000, '甲') + quote, encoding='utf8')
        cases.store.register(path.name)
        parse(cases.store, path.name)
        cases.link_materials(cid, [path.name])
        ref = {'path': path.name, 'quote': quote}
        ambiguous = cases.add_note(cid, 'review', '需核对原文位置。', citations=[ref])
        self.assertTrue(ambiguous['warnings'])
        self.assertEqual(ambiguous['verification'], 'unverified')
        self.assertNotIn('chunk', ambiguous['citations'][0])
        exact = cases.validate_citations(cid, [dict(ref, chunk=1)])
        self.assertEqual(exact['citations'][0]['chunk'], 1)
        self.assertFalse(exact['warnings'])
        second = cases.read_material(cid, path.name)['chunks'][1]
        pinned = cases.add_note(cid, 'review', '核对第二处约定。', citations=[dict(ref, location=second['location'])])
        self.assertEqual(pinned['verification'], 'matched')
        self.assertEqual(pinned['citations'][0]['chunk'], 1)
        for wrong in ({'chunk': 0, 'location': second['location']}, {'chunk': 1, 'page': 99}):
            with self.subTest(wrong=wrong):
                note = cases.add_note(cid, 'review', '保留意见待核。', citations=[dict(ref, **wrong)])
                self.assertEqual(note['verification'], 'unverified')
                self.assertEqual(note['content'], '保留意见待核。')
                self.assertTrue(note['warnings'])
                self.assertNotIn('location', note['citations'][0])
                self.assertNotIn('page', note['citations'][0])

    def test_saved_citation_keeps_the_version_parsed_after_linking(self):
        cases = self.cases
        cid = cases.create('合同修改')['id']
        path = self.workspace / 'order.txt'
        quote = '支付合同总价的60%。'
        path.write_text('发货前' + quote, encoding='utf8')
        old = cases.link_materials(cid, [path.name])['materials'][0]
        parse(cases.store, path.name)
        ref = {'path': path.name, 'quote': quote, 'chunk': 0}
        note = cases.add_note(cid, 'review', '原意见。', citations=[ref])
        self.assertEqual(note['verification'], 'matched')
        path.write_text('验收后' + quote, encoding='utf8')
        latest = cases.link_materials(cid, [path.name])['materials'][0]
        parse(cases.store, path.name)
        reopened = CaseStore(self.workspace)
        citation = reopened.read_note(cid, note['id'])['citations'][0]
        old_read = reopened.read_material(cid, citation['path'], version=citation['version'])
        self.assertEqual([chunk['text'] for chunk in old_read['chunks']], ['发货前' + quote])
        self.assertEqual(old_read['sha256'], old['sha256'])
        for identity in ({'version': 1}, {'link_id': old['link_id']}, {'version': 1, 'sha256': latest['sha256']}):
            with self.subTest(identity=identity):
                result = reopened.validate_citations(cid, [dict(ref, **identity)])
                self.assertTrue(result['warnings'])
                self.assertEqual(result['citations'][0]['status'], 'unverified')
                self.assertEqual(result['citations'][0]['version'], 1)
        current = reopened.validate_citations(cid, [dict(ref, version=2)])
        self.assertFalse(current['warnings'])
        self.assertEqual(current['citations'][0]['sha256'], latest['sha256'])


class ContractCitationMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_record_case_note_keeps_old_source_after_reimport(self):
        from check_business_mcp import call, client
        from docx import Document

        with TemporaryDirectory() as directory:
            workspace = Path(directory)
            source = workspace / 'order.txt'
            quote = '支付合同总价的60%。'
            source.write_text('签署后' + quote, encoding='utf8')
            async with client('business_server.py', workspace) as legal, client('server.py', workspace) as materials:
                cid = (await call(legal, 'create_case', title='合成付款条件修改'))['id']
                linked = await call(legal, 'link_case_materials', case_id=cid, paths=[source.name])
                await call(materials, 'parse_material', path=source.name)
                ref = {'path': source.name, 'quote': quote, 'chunk': 0, 'version': 1,
                       'link_id': linked['materials'][0]['link_id']}
                note = await call(legal, 'record_case_note', case_id=cid, kind='contract_review',
                                  content='原合同约定签署后付款。', citations=[ref])
                self.assertEqual(note['verification'], 'matched')
                wrong = await call(legal, 'record_case_note', case_id=cid, kind='contract_review',
                                   content='位置待核。', citations=[dict(ref, location='page:99:chars:0-8')])
                self.assertEqual(wrong['verification'], 'unverified')
                source.write_text('验收后' + quote, encoding='utf8')
                await call(legal, 'link_case_materials', case_id=cid, paths=[source.name])
                await call(materials, 'parse_material', path=source.name)
                stale = await call(legal, 'record_case_note', case_id=cid, kind='contract_review',
                                   content='复核旧引文。', citations=[ref])
                self.assertEqual(stale['verification'], 'unverified')
                self.assertEqual(stale['citations'][0]['version'], 1)
                original = await call(legal, 'read_case_material', case_id=cid, path=source.name, version=1)
                self.assertEqual(original['chunks'][0]['text'], '签署后' + quote)
                saved = await call(legal, 'read_case_note', case_id=cid, note_id=note['id'])
                self.assertEqual(saved['citations'][0]['location'], original['chunks'][0]['location'])
                exported = await call(legal, 'export_case', case_id=cid, audience='internal',
                                      note_ids=[note['id'], wrong['id']], filename='历史引文.docx')
                paragraphs = '\n'.join(p.text for p in Document(exported['path']).paragraphs)
                self.assertIn(original['chunks'][0]['location'], paragraphs)
                self.assertNotIn('page:99:', paragraphs)
