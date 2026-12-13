import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from knowledge import KnowledgeStore


class KnowledgeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.kb = KnowledgeStore(self.directory.name)

    def document(self, chunks):
        identifier = str(uuid4())
        path = self.kb.store.root / 'documents' / identifier / '范本.txt'
        path.parent.mkdir(parents=True)
        path.write_text(''.join(chunks), encoding='utf-8')
        self.kb.register(identifier, path.name)
        key = self.kb.store.key(path)
        with self.kb.store.db() as db:
            for ordinal, value in enumerate(chunks):
                db.execute('INSERT INTO chunks VALUES(?,?,?,?,?)', (key, ordinal, None, f'text:{ordinal}', value))
        self.kb.set_state(identifier, 'ready')
        return identifier, path

    def test_fixed_receipt_after_reparse_archive_and_revoke(self):
        from copy import deepcopy
        a = KnowledgeStore(self.directory.name, project='case-a')
        b = KnowledgeStore(self.directory.name, project='case-b')
        identifier, path = self.document(['合成原句。'])
        with self.kb.store.db() as db:
            db.execute('INSERT INTO kb_access VALUES(?,?)',(identifier,'case-a'))
        read = a.read(identifier)['chunks'][0]
        saved, quote = read['receipt'], read['text']
        self.assertEqual(a.search('合成')['matches'][0]['document_id'],identifier)
        self.assertEqual(b.search('合成')['matches'],[])
        self.assertEqual(b.list()['total'],0)
        for check in (lambda:b.citation(read['citation']),lambda:b.source(identifier),lambda:b.history(saved,quote),lambda:b.register(identifier,path.name)):
            with self.assertRaises(ValueError): check()
        with self.kb.store.db() as db:
            db.execute("UPDATE chunks SET location='changed',text='另一种解析' WHERE path=?", (self.kb.store.key(path),))
        with self.assertRaisesRegex(ValueError,'解析内容'): a.citation(read['citation'])
        a.archive(identifier)
        self.assertEqual(a.history(saved,quote)['text'],quote)
        import os
        stat=path.stat();os.utime(path,ns=(stat.st_atime_ns,stat.st_mtime_ns+5000000000))
        self.assertEqual(a.history(saved,quote)['text'],quote)
        damaged=deepcopy(saved);damaged['location']='other'
        with self.assertRaisesRegex(ValueError,'损坏'): a.history(damaged,quote)
        with self.assertRaisesRegex(ValueError,'损坏'): a.history(saved,'改写')
        with self.kb.store.db() as db: db.execute('DELETE FROM kb_access WHERE document_id=?',(identifier,))
        with self.assertRaises(ValueError): a.history(saved,quote)

    def test_explicit_single_task_links_adopt_only_existing_owner(self):
        one,_=self.document(['第一份合成资料']);two,_=self.document(['第二份合成资料'])
        with self.kb.store.db() as db:db.executemany('INSERT INTO kb_access VALUES(?,?)',[(one,'temp_job'),(two,'other_case')])
        case=KnowledgeStore(self.directory.name,'created_case')
        case.adopt_library('temp_job',[one,two,'non-library-resource'])
        self.assertEqual([d['id'] for d in case.list()['documents']],[one])
        self.assertEqual(KnowledgeStore(self.directory.name,'*').list()['total'],0)

    def test_command_cannot_select_unscoped_maintenance_mode_with_null(self):
        identifier, _ = self.document(['仅供甲案内部使用'])
        with self.kb.store.db() as db:
            db.execute("INSERT INTO kb_access VALUES(?,'case-a')", (identifier,))
        def run(**scope):
            raw = subprocess.check_output(
                [sys.executable, '-X', 'utf8', str(Path(__file__).with_name('knowledge.py')),
                 '--workspace', self.directory.name],
                input=json.dumps({'action': 'list', **scope}), encoding='utf8')
            return json.loads(raw)
        self.assertEqual(run(project='case-a')['result']['total'], 1)
        self.assertEqual(run()['result']['total'], 0)
        self.assertFalse(run(project=None)['ok'])

    def test_registered_archive_quality_in_search_read_history_and_backup(self):
        a = KnowledgeStore(self.directory.name, project='case-a')
        identifier, path = self.document(['征求意见稿属于历史样本。'])
        quality={'type_candidates':['draft_rule','historical_form'],'markers':{'征求意见稿':{}},
                 'allowed_use':'private_review','contains_project_data':'candidate','review_state':'needs_review',
                 'page_coverage':{'total':5,'pages_with_text':2,'seen_without_text':[2,3],'unparsed':[5]},
                 'spreadsheet':{'indexed_formula_cells':8,'indexed_formula_cells_with_cached_value':3,'formulas_executed':False}}
        with a.store.db() as db:
            db.execute('INSERT INTO kb_access VALUES(?,?)',(identifier,'case-a'))
            db.execute('CREATE TABLE archive_qualities(document_id TEXT PRIMARY KEY,metadata_json TEXT NOT NULL)')
            db.execute('INSERT INTO archive_qualities VALUES(?,?)',(identifier,json.dumps(quality)))
            db.execute('CREATE TABLE archive_origins(batch TEXT,member TEXT,sha256 TEXT,document_id TEXT,scope TEXT,PRIMARY KEY(batch,member))')
            db.execute("INSERT INTO archive_origins SELECT 'batch','alias.doc',sha256,id,'case-a' FROM kb_documents WHERE id=?",(identifier,))
        self.assertIn('draft_rule',a.search('征求意见稿')['matches'][0]['source_quality']['type_candidates'])
        row=a.read(identifier)['chunks'][0]
        self.assertEqual(row['receipt']['source_quality']['page_coverage'],
                         {'total':5,'pages_with_text':2,'pages_seen_without_text':2,'unparsed_pages':1})
        self.assertEqual(row['receipt']['source_quality']['spreadsheet'],quality['spreadsheet'])
        self.assertEqual(a.citation(row['citation'])['receipt']['source_quality']['allowed_use'],'private_review')
        from knowledge_transfer import export_backup,restore_backup
        with tempfile.TemporaryDirectory() as target:
            backup=Path(target)/'backup.zip'
            export_backup(a,backup)
            restored=KnowledgeStore(Path(target)/'ws',project='case-a')
            restore_backup(restored,backup)
            history=restored.history(row['receipt'],row['text'])
            self.assertEqual(history['source_quality']['markers'],['征求意见稿'])
            self.assertEqual(restored.citation(row['citation'])['receipt']['source_quality'],row['receipt']['source_quality'])
            with restored.store.db() as db:self.assertEqual(db.execute('SELECT member FROM archive_origins').fetchone()[0],'alias.doc')

    def test_failed_page_does_not_loop_forever(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        identifier,_=self.document(['可读部分'])
        failed={'ok':True,'result':{'next_page':1,'status':'partial','failed_pages':[1]}}
        with patch('knowledge.subprocess.run',return_value=SimpleNamespace(returncode=0,stdout=json.dumps(failed))) as parse:
            self.assertEqual(self.kb.index(identifier)['failed_pages'],[1])
            parse.assert_called_once()

    def test_failed_first_window_still_indexes_later_pages(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        identifier,_=self.document(['可读部分'])
        seen=[]
        def parse(_command,**options):
            seen.append(json.loads(options['input'])['start_page'])
            return SimpleNamespace(returncode=0,stdout=json.dumps({'ok':True,'result':{
                'next_page':1,'status':'partial','total_pages':43,'failed_pages':[1]}}))
        with patch('knowledge.subprocess.run',side_effect=parse):
            self.assertEqual(self.kb.index(identifier)['status'],'partial')
        self.assertEqual(seen,[1,21,41])

    def test_migrate_only_linked_legacy_documents_and_never_regrant(self):
        import os, sqlite3
        from unittest.mock import patch
        known,_=self.document(['一个合成资料'])
        self.document(['其他来源'])
        path=Path(self.directory.name)/'layered.sqlite'
        with sqlite3.connect(path) as db:
            db.execute('CREATE TABLE projects(id TEXT)');db.execute('CREATE TABLE resources(document TEXT,project TEXT)')
            db.executemany('INSERT INTO projects VALUES(?)',[('first',),('second',)])
            db.executemany('INSERT INTO resources VALUES(?,?)',[(known,'first'),(known,'second')])
        db.close()
        with patch.dict(os.environ,{'QX_KB_LEGACY_DB':str(path)}):
            for project in ('first','second'):
                kb=KnowledgeStore(self.directory.name,project)
                self.assertEqual([d['id'] for d in kb.list()['documents']],[known])
            with kb.store.db() as db: db.execute('DELETE FROM kb_access WHERE project=?',('first',))
            self.assertEqual(KnowledgeStore(self.directory.name,'first').list()['documents'],[])
            self.assertEqual(KnowledgeStore(self.directory.name,'*').list()['documents'],[])

    def test_boundary_match_has_both_verifiable_citations(self):
        identifier, _ = self.document(['x' * 3998 + '劳动', '合同解除'])
        matches = self.kb.search('劳动合同')['matches']
        self.assertEqual(len(matches), 1)
        match = matches[0]
        self.assertIn('劳动合同', match['excerpt'])
        self.assertEqual(len(match['citations']), 2)
        self.assertEqual(''.join(self.kb.citation(c['citation'])['text'] for c in match['citations'])[-6:], '劳动合同解除')
        self.kb.archive(identifier)
        self.assertEqual(self.kb.search('劳动合同')['matches'], [])

    def test_short_and_fulltext_search_pagination(self):
        for _ in range(3):
            self.document(['劳动合同'])
        for term in ['劳动', '劳动合同']:
            first = self.kb.search(term, limit=2)
            second = self.kb.search(term, offset=2, limit=2)
            self.assertTrue(first['has_more'])
            self.assertEqual(len(second['matches']), 1)
            self.assertNotIn(second['matches'][0]['document_id'], [m['document_id'] for m in first['matches']])

    def test_boundary_does_not_invent_a_phrase_across_an_unread_page(self):
        identifier, _ = self.document(['审查结果为不', '合格，予以验收。'])
        with self.kb.store.db() as db:
            db.execute('UPDATE chunks SET page=1+ordinal*2')
        self.kb.set_state(identifier, 'partial')
        self.assertFalse(self.kb.search('不合格')['matches'])
        self.assertEqual(len(self.kb.search('合格')['matches']), 1)
        with self.kb.store.db() as db:
            db.execute('UPDATE chunks SET page=2 WHERE ordinal=1')
        self.assertEqual(len(self.kb.search('不合格')['matches'][0]['citations']), 2)

    def test_search_rechecks_the_source_even_if_sync_preserved_size_and_timestamp(self):
        from unittest.mock import patch
        _, path = self.document(['合同价款', '合同价款约定'])
        with patch.object(self.kb, '_check_source', wraps=self.kb._check_source) as check:
            self.assertEqual(len(self.kb.search('合同价款')['matches']), 2)
            checked = check.call_count
        info = path.stat()
        path.write_bytes(path.read_bytes().replace('价款'.encode(), '内容'.encode()))
        os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
        for query in ('合同价款', '价款', '价款合同'):
            result = self.kb.search(query)
            self.assertEqual(result['matches'], [])
            self.assertEqual(result['skipped_changed_documents'], 1)
        self.assertEqual(checked, 1)

    def test_rejected_re_registration_does_not_remove_existing_index(self):
        identifier, path = self.document(['劳动合同摘录'])
        stat, original = path.stat(), path.read_bytes()
        ref = self.kb.search('劳动合同')['matches'][0]['citation']
        path.write_text('已修改的版本', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '覆盖|变化'):
            self.kb.register(identifier, path.name)
        path.write_bytes(original)
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        self.assertEqual(self.kb.citation(ref)['text'], '劳动合同摘录')

    def test_existing_chunks_are_backfilled_when_fts_is_created(self):
        self.document(['劳动合同'])
        with self.kb.store.db() as db:
            for name in ['insert', 'delete', 'update']:
                db.execute(f'DROP TRIGGER kb_chunks_{name}')
            db.execute('DROP TABLE kb_fts')
        reopened = KnowledgeStore(self.directory.name)
        self.assertEqual(len(reopened.search('劳动合同')['matches']), 1)

    def test_changed_source_cannot_be_quoted(self):
        _, path = self.document(['劳动合同'])
        ref = self.kb.search('劳动合同')['matches'][0]['citation']
        path.write_text('changed', encoding='utf-8')
        with self.assertRaises(ValueError):
            self.kb.citation(ref)

    def test_reparsed_chunk_cannot_silently_change_an_existing_reference(self):
        self.document(['劳动合同'])
        ref = self.kb.search('劳动合同')['matches'][0]['citation']
        with self.kb.store.db() as db:
            db.execute("UPDATE chunks SET text='不同解析内容'")
        with self.assertRaisesRegex(ValueError, '解析'):
            self.kb.citation(ref)

    def test_upgrade_repairs_preexisting_incomplete_fulltext_index(self):
        self.document(['劳动合同'])
        with self.kb.store.db() as db:
            db.execute('DELETE FROM kb_fts')
            db.execute('DROP TABLE IF EXISTS kb_migrations')
        self.assertEqual(len(KnowledgeStore(self.directory.name).search('劳动合同')['matches']), 1)


if __name__ == '__main__':
    unittest.main()
