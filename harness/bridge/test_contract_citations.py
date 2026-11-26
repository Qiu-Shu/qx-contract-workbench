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

    def tracked_payment_word(self, *, link=True):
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
        if link:
            cases.link_materials(cid, [path.name])
        else:
            cases.store.register(path.name)
        return cid, path

    def test_word_opinions_reopen_their_own_view_of_the_same_file(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        original_bytes = path.read_bytes()
        parse(cases.store, path.name, revision_mode='original')
        first = cases.add_note(cid, 'review', '初稿付款条款。', citations=[{'path': path.name, 'quote': '60%'}])
        self.assertEqual(first['verification'], 'matched')
        parse(cases.store, path.name, revision_mode='accepted_view')
        live = cases.read_material(cid, path.name)
        self.assertEqual([chunk['text'] for chunk in live['chunks']], ['付款比例：50%。', '十日内付款。'])
        refs = [{'path': path.name, 'quote': quote} for quote in ('50%', '十日内付款')]
        self.assertFalse(cases.validate_citations(cid, refs)['warnings'])
        second = cases.add_note(cid, 'review', '修订稿付款条款。', citations=refs)
        self.assertEqual(second['verification'], 'matched')
        self.assertEqual([item['revision_mode'] for item in second['citations']], ['accepted_view'] * 2)
        self.assertEqual(first['citations'][0]['revision_mode'], 'original')
        self.assertEqual(first['citations'][0]['link_id'], second['citations'][0]['link_id'])
        self.assertEqual(path.read_bytes(), original_bytes)
        for mode, quote in [('original', '60%'), ('accepted_view', '50%')]:
            ref = {'path': path.name, 'revision_mode': mode, 'quote': quote}
            self.assertEqual(cases.add_note(cid, 'contract_review', quote, citations=[ref])['citations'][0]['status'], 'matched')
            wrong = dict(ref, quote='50%' if mode == 'original' else '60%')
            self.assertEqual(cases.add_note(cid, 'contract_review', '待核', citations=[wrong])['citations'][0]['status'], 'unverified')
            self.assertEqual(cases.store.read(path.name, revision_mode=mode)['revision_mode'], mode)
        path.unlink()
        original = CaseStore(self.workspace).read_material(cid, path.name, version=first['citations'][0]['version'])
        self.assertEqual([chunk['text'] for chunk in original['chunks']], ['付款比例：60%。'])
        for note in [first, second]:
            reopened = CaseStore(self.workspace)
            cite = reopened.read_note(cid, note['id'])['citations'][0]
            historical = reopened.read_material(cid, path.name, version=cite['version'], revision_mode=cite['revision_mode'])
            self.assertEqual(historical['revision_mode'], cite['revision_mode'])
            self.assertIn(cite['quote'], historical['chunks'][0]['text'])
            self.assertEqual(historical['chunks'][0]['location'], cite['location'])

    def test_missing_view_never_falls_back_or_uses_a_different_case_version(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        parse(cases.store, path.name, revision_mode='accepted_view')
        ref = {'path': path.name, 'quote': '50%'}
        for mode in ('original', 'unexpected'):
            result = cases.validate_citations(cid, [dict(ref, revision_mode=mode)])
            self.assertEqual(result['citations'][0]['status'], 'unverified')
        with self.assertRaises(ValueError):
            cases.read_material(cid, path.name, revision_mode='unexpected')
        self.assertFalse(cases.read_material(cid, path.name, version=1, revision_mode='original')['chunks'])
        live = cases.read_material(cid, path.name, revision_mode='accepted_view', issue_receipts=True)
        self.assertTrue(live['chunks'][0]['read_id'])
        old_bytes = path.read_bytes()
        from docx import Document
        Document().save(path)
        cases.link_materials(cid, [path.name])
        path.write_bytes(old_bytes)
        cases.link_materials(cid, [path.name])
        parse(cases.store, path.name, revision_mode='original')
        self.assertFalse(cases.read_material(cid, path.name, version=1, revision_mode='original')['chunks'])
        self.assertFalse(cases.read_material(cid, path.name, version=3, revision_mode='accepted_view')['chunks'])
        self.assertEqual(cases.validate_citations(cid, [dict(ref, version=1, revision_mode='accepted_view')])['citations'][0]['status'], 'unverified')

    def test_historical_word_data_without_mode_keeps_its_own_text_and_receipt(self):
        cid, path = self.tracked_payment_word()
        cases = self.cases
        parse(cases.store, path.name, revision_mode='original')
        # Keep the pre-upgrade tables, including their original snapshots, as the old app did.
        with cases.db() as db:
            db.executescript('''DROP VIEW legal_read_sources; DROP VIEW legal_word_revision_chunks;
                                DROP TABLE legal_word_read_receipts; DROP TABLE legal_word_links;
                                DROP TABLE word_revision_chunks; DROP TABLE word_revision_views;''')
        reopened = CaseStore(self.workspace)
        old = reopened.read_material(cid, path.name, issue_receipts=True)
        receipt = old['chunks'][0]['read_id']
        old_note = reopened.add_note(cid, 'review', '旧笔记', citations=[{'path':path.name, 'quote':'60%'}])
        self.assertNotIn('revision_mode', old_note['citations'][0])
        parse(reopened.store, path.name, revision_mode='accepted_view')
        new_read = reopened.read_material(cid, path.name, issue_receipts=True)
        self.assertNotEqual(new_read['chunks'][0]['read_id'], receipt)
        with reopened.db() as db:
            found = db.execute('SELECT revision_mode,text FROM legal_read_sources WHERE read_id=?', (receipt,)).fetchone()
            self.assertEqual(tuple(found), (None, '付款比例：60%。'))
        again = CaseStore(self.workspace)
        self.assertEqual(again.read_note(cid, old_note['id'])['citations'], old_note['citations'])
        self.assertFalse(again.read_material(cid, path.name, version=1, revision_mode='original')['chunks'])
        historical = again.read_material(cid, path.name, version=1)
        self.assertNotIn('revision_mode', historical)
        self.assertEqual(historical['chunks'][0]['text'], '付款比例：60%。')

    def test_other_case_can_link_preparsed_views_but_cannot_use_first_case_receipts(self):
        first, path = self.tracked_payment_word()
        cases = self.cases
        for mode in ('original', 'accepted_view'):
            parse(cases.store, path.name, revision_mode=mode)
        second = cases.create('另一案')['id']
        with self.assertRaises(ValueError):
            cases.read_material(second, path.name, revision_mode='original')
        cases.link_materials(second, [path.name])
        handles = set()
        for cid in (first, second):
            for mode, expected in [('original', '付款比例：60%。'), ('accepted_view', '付款比例：50%。')]:
                chunk = cases.read_material(cid, path.name, revision_mode=mode, issue_receipts=True)['chunks'][0]
                self.assertEqual(chunk['text'], expected)
                self.assertNotIn(chunk['read_id'], handles)
                handles.add(chunk['read_id'])
                with cases.db() as db:
                    resolved = db.execute('SELECT case_id,revision_mode,text FROM legal_read_sources '
                                          'JOIN legal_material_links USING(link_id) WHERE read_id=?', (chunk['read_id'],)).fetchone()
                self.assertEqual(tuple(resolved), (cid, mode, expected))

    def test_standalone_word_keeps_no_unreachable_revisions_after_reimport(self):
        from docx import Document
        store = self.cases.store
        path = self.workspace / 'standalone.docx'
        for text in ['第一次导入。', '重新导入。']:
            document = Document()
            document.add_paragraph(text)
            document.save(path)
            store.register(path.name)
            parse(store, path.name)
            with store.db() as db:
                # The active standalone extraction already lives in chunks.
                self.assertEqual(db.execute('SELECT COUNT(*) FROM word_revision_chunks').fetchone()[0], 0)
                self.assertEqual(db.execute('SELECT COUNT(*) FROM word_revision_views').fetchone()[0], 1)
            self.assertEqual(store.read(path.name, revision_mode='original')['chunks'][0]['text'], text)
            parse(store, path.name, revision_mode='accepted_view')
            self.assertEqual(store.read(path.name, revision_mode='original')['chunks'][0]['text'], text)

    def test_two_parsers_starting_from_pending_keep_both_unlinked_word_views(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier, Event
        from store import MaterialStore

        _, path = self.tracked_payment_word(link=False)
        stores = [MaterialStore(self.workspace), MaterialStore(self.workspace)]
        both_read_pending, first_committed = Barrier(2), Event()

        def run(store, mode):
            current = store.current
            first_lookup = True

            def synchronized_current(*args):
                nonlocal first_lookup
                data = current(*args)
                if first_lookup:
                    first_lookup = False
                    self.assertEqual(data[2]['status'], 'pending')
                    both_read_pending.wait(timeout=20)
                    if mode == 'accepted_view':
                        self.assertTrue(first_committed.wait(timeout=20))
                return data

            try:
                with patch.object(store, 'current', synchronized_current):
                    parse(store, path.name, revision_mode=mode)
            finally:
                if mode == 'original':
                    first_committed.set()

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(run, stores, ['original', 'accepted_view']))
        for mode, expected in [('original', ['付款比例：60%。']), ('accepted_view', ['付款比例：50%。', '十日内付款。'])]:
            read = self.cases.store.read(path.name, revision_mode=mode)
            self.assertEqual([chunk['text'] for chunk in read['chunks']], expected)

    def test_restoring_identical_bytes_preserves_case_views_across_standalone_registrations(self):
        from docx import Document
        cases = self.cases
        cid, path = self.tracked_payment_word()
        original_bytes = path.read_bytes()
        for mode in ['accepted_view', 'original']:
            parse(cases.store, path.name, revision_mode=mode)
        Document().save(path)
        cases.store.register(path.name)
        stale = cases.read_material(cid, path.name, revision_mode='accepted_view')
        self.assertFalse(stale['chunks'])
        path.write_bytes(original_bytes)
        cases.store.register(path.name)
        parse(cases.store, path.name, revision_mode='original')
        current = cases.read_material(cid, path.name, revision_mode='accepted_view', issue_receipts=True)
        self.assertEqual([chunk['text'] for chunk in current['chunks']], ['付款比例：50%。', '十日内付款。'])
        self.assertTrue(current['chunks'][0]['read_id'])
        self.assertEqual(current['material_version'], 1)
        implicit = cases.add_note(cid, 'review', '按现在选中的视图核对。', citations=[{'path':path.name,'quote':'60%'}])
        self.assertEqual(implicit['verification'], 'matched')
        self.assertEqual(implicit['citations'][0]['revision_mode'], 'original')

    def test_implicit_word_quote_must_identify_one_archived_view(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        parse(cases.store, path.name, revision_mode='original')
        original = cases.read_material(cid, path.name)['chunks'][0]
        ref = {'path':path.name, 'chunk':original['ordinal'], 'location':original['location'], 'quote':'付款比例：'}
        self.assertEqual(cases.validate_citations(cid, [ref])['citations'][0]['revision_mode'], 'original')
        parse(cases.store, path.name, revision_mode='accepted_view')
        ambiguous = cases.add_note(cid, 'review', '保留意见。', citations=[ref])
        self.assertEqual(ambiguous['verification'], 'unverified')
        self.assertNotIn('revision_mode', ambiguous['citations'][0])
        self.assertIn('revision_mode', ''.join(ambiguous['warnings']))
        unique = cases.add_note(cid, 'review', '原始意见。', citations=[dict(ref, quote='60%')])
        self.assertEqual(unique['verification'], 'matched')
        self.assertEqual(unique['citations'][0]['revision_mode'], 'original')
        self.assertEqual(cases.validate_citations(cid, [dict(ref, revision_mode='accepted_view')])['citations'][0]['status'], 'matched')

    def test_source_register_uses_only_the_active_word_view_for_both_quote_and_context(self):
        from source_bound_registers import save_source_bound_register
        cases = self.cases
        cid, path = self.tracked_payment_word()
        for mode in ['original', 'accepted_view']:
            parse(cases.store, path.name, revision_mode=mode)
        digest = cases.read_material(cid, path.name)['sha256']
        ref = {'path':path.name, 'sha256':digest, 'chunk':0, 'quote':'60%'}

        def record(reference):
            return save_source_bound_register(cases, cid, 'corporate', [{'field':'agenda','citation':reference}])

        with self.assertRaisesRegex(ValueError, '逐字引文未匹配'):
            record(ref)
        explicit = cases.validate_citations(cid, [dict(ref, revision_mode='original')])
        self.assertEqual(explicit['citations'][0]['status'], 'unverified')
        same_in_both = record(dict(ref, quote='付款比例：'))
        row = same_in_both['entries'][0]
        self.assertEqual(row['citation']['revision_mode'], 'accepted_view')
        self.assertEqual(row['context'], '付款比例：50%。')
        # A parser upgrade can change surrounding text at the same coordinates.
        with cases.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=? AND ordinal=0', ('付款比例：70%。', path.name))
        with self.assertRaisesRegex(ValueError, '逐字引文未匹配'):
            record(dict(ref, quote='付款比例：'))
        self.assertEqual(cases.get(cid)['total_notes'], 1)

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
