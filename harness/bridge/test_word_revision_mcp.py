"""Exercise revision selection through the tools shipped with the desktop app."""
import json
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
import unittest

from check_business_mcp import call, client


class WordRevisionToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_same_document_views_survive_the_next_parse_and_server_restart(self):
        harness = Path(__file__).resolve().parents[1]
        clauses = {'original': '支付A&B款项', 'accepted_view': '支付合成新金额款项'}
        with TemporaryDirectory() as directory:
            workspace = Path(directory)
            filename = '虚构修订.docx'
            copyfile(harness / 'docs/checks/document-delivery/review.docx', workspace / filename)
            async with client('business_server.py', workspace) as legal, client('server.py', workspace) as materials:
                case = (await call(legal, 'create_case', title='合成修订复核'))['id']
                await call(legal, 'link_case_materials', case_id=case, paths=[filename])
                for mode in clauses:
                    await call(materials, 'parse_material', path=filename, revision_mode=mode)

            async with client('business_server.py', workspace) as legal, client('server.py', workspace) as materials:
                for name, tool, session in [('qx_materials', 'read_material', materials), ('qx_legal', 'read_case_material', legal)]:
                    catalog = json.loads((harness / 'plugins/lazy-mcp/catalogs' / (name + '.json')).read_text('utf-8'))
                    shipped = next(item['inputSchema'] for item in catalog['tools'] if item['name'] == tool)
                    live = next(item.input_schema for item in (await session.list_tools()).tools if item.name == tool)
                    self.assertIn('revision_mode', shipped['properties'])
                    self.assertEqual(shipped['properties']['revision_mode'], live['properties']['revision_mode'])
                    if name == 'qx_legal':
                        expected = next(item['inputSchema'] for item in catalog['tools'] if item['name'] == 'export_case')
                        live_export = next(item.input_schema for item in (await session.list_tools()).tools if item.name == 'export_case')
                        self.assertEqual(expected, live_export)
                        note = await call(legal, 'record_case_note', case_id=case, kind='review', content='合成审查意见')
                        version = {key: note[key] for key in ('id', 'kind', 'source', 'citations', 'warnings', 'content_sha256')}
                        result = await call(legal, 'export_case', case_id=case, note_ids=[note['id']], expected_note=version)
                        self.assertEqual(result['note_versions'], [{'id': note['id'], 'sha256': version['content_sha256']}])
                ledger = []
                for mode, clause in clauses.items():
                    material = await call(materials, 'read_material', path=filename, revision_mode=mode)
                    self.assertEqual(material['chunks'][0]['text'], clause)
                    read = await call(legal, 'read_case_material', case_id=case, path=filename, revision_mode=mode)
                    self.assertEqual(read['chunks'][0]['text'], clause)
                    by_page = await call(legal, 'read_case_material', case_id=case, path=filename, revision_mode=mode, page=1)
                    self.assertFalse(by_page['page_filter_applied'])
                    self.assertEqual(by_page['chunks'], read['chunks'])
                    saved = await call(legal, 'read_case_material', case_id=case, path=filename, revision_mode=mode, version=1, page=1)
                    self.assertEqual((saved['chunks'][0]['text'], saved['chunks'][0]['page']), (clause, None))
                    ledger.append({'judgment': '核对付款原句', 'kind': 'material',
                                   'read_id': read['chunks'][0]['read_id'], 'quote': clause})
                self.assertNotEqual(ledger[0]['read_id'], ledger[1]['read_id'])
                dossier = await call(legal, 'generate_judge_dossier', spec={
                    'title': '虚构修订复核', 'case_id': case, 'blocks': [
                        {'type': 'body', 'text': '核对同一段落的两个视图。'},
                        {'type': 'source_ledger', 'rows': ledger}]})
                self.assertEqual([(row['status'], row.get('revision_mode'), row.get('quote'))
                                  for row in dossier['source_ledger']],
                                 [('material', mode, clause) for mode, clause in clauses.items()])
