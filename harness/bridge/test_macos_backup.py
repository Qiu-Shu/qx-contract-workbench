"""Mac snapshot, exclusion and publication checks with isolated synthetic data."""
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

import backup_snapshot as backup


@unittest.skipUnless(sys.platform == 'darwin', 'requires macOS filesystem APIs')
class MacBackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve())
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_private_sqlite_snapshot_verifies_and_preserves_original(self):
        source = self.root / 'source'
        work = source / 'workspace'
        work.mkdir(parents=True)
        doc = work / '合成资料.txt'
        doc.write_text('第一次记录', encoding='utf-8')
        database = work / 'test.sqlite'
        con = sqlite3.connect(database)
        con.execute('create table sample(value text)')
        con.execute('insert into sample values (?)', ('虚构记录',))
        con.commit()
        con.close()
        files = [{'path': 'workspace/'+p.name, 'bytes': p.stat().st_size, 'policy': 'protect'}
                 for p in work.iterdir()]
        target = self.root / 'snapshot'
        checked = backup.create_snapshot(source, target, {
            'scopes': [{'path':'workspace', 'policy':'protect'}], 'files':files})
        self.assertEqual(checked['databaseCount'], 1)
        self.assertEqual(checked['fileCount'], 2)
        self.assertEqual(target.stat().st_mode & 0o777, 0o700)
        doc.write_text('第二次记录', encoding='utf-8')
        self.assertEqual((target / 'workspace' / doc.name).read_text(), '第一次记录')
        self.assertEqual(backup.verify_snapshot(target)['manifestSha256'], checked['manifestSha256'])
        with sqlite3.connect(target/'workspace/test.sqlite') as restored:
            self.assertEqual(restored.execute('select value from sample').fetchone(), ('虚构记录',))

    def test_detects_same_length_source_change_even_if_mtime_is_restored(self):
        entry = self.root/'entry'
        entry.write_bytes(b'one')
        before = entry.stat()
        with self.assertRaisesRegex(ValueError, 'BACKUP_SOURCE_CHANGED'):
            with backup.frozen([entry]):
                entry.write_bytes(b'two')
                os.utime(entry, ns=(before.st_atime_ns, before.st_mtime_ns))

    def test_exclusive_publish_and_link_rejection(self):
        target = self.root/'destination'
        target.mkdir()
        stage = self.root/'stage'
        stage.mkdir()
        with self.assertRaisesRegex(ValueError,'BACKUP_PUBLISH_REFUSED'):
            backup.publish(stage,target)
        self.assertTrue(stage.exists())
        link=self.root/'link'
        link.symlink_to(target,target_is_directory=True)
        with self.assertRaisesRegex(ValueError,'BACKUP_LINKED_PATH'):
            backup.private_directory(link/'new')
        target.rmdir()
        backup.publish(stage,target)
        self.assertTrue(target.is_dir())
        self.assertFalse(stage.exists())


if __name__ == '__main__':
    unittest.main()
