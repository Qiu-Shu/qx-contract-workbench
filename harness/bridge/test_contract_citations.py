from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from business_store import CaseStore
from reader import parse


class ContractCitationTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.workspace = Path(directory.name)
        self.cases = CaseStore(self.workspace)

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
