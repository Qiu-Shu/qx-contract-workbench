import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import reader
from business_store import CaseStore
from reader import parse
from store import MaterialStore


class ParseIdentityTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.workspace = Path(directory.name)
        self.cases = CaseStore(self.workspace)
        self.case = self.cases.create('synthetic')['id']

    def test_preserved_timestamp_edit_cannot_enter_the_original_version(self):
        path = self.workspace / 'order.txt'
        path.write_bytes(b'pay 60%')
        self.cases.link_materials(self.case, [path.name])
        parse(self.cases.store, path.name)
        metadata = path.stat()
        path.write_bytes(b'pay 50%')
        os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        with self.assertRaisesRegex(ValueError, '重新导入'):
            parse(self.cases.store, path.name)
        path.write_bytes(b'pay 60%')
        os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        note = self.cases.add_note(self.case, 'review', 'synthetic',
                                   citations=[{'path': path.name, 'quote': '50%'}])
        self.assertEqual(note['verification'], 'unverified')
        self.assertEqual(self.cases.read_material(self.case, path.name, version=1)['chunks'][0]['text'], 'pay 60%')
        path.write_bytes(b'pay 50%')
        self.cases.link_materials(self.case, [path.name])
        parse(self.cases.store, path.name)
        self.assertEqual(self.cases.read_material(self.case, path.name, version=2)['chunks'][0]['text'], 'pay 50%')

    def test_source_replacement_during_decoding_cannot_mix_versions(self):
        path = self.workspace / 'active.txt'
        path.write_bytes(b'pay 60%')
        self.cases.link_materials(self.case, [path.name])
        metadata = path.stat()
        detect_encoding = reader.sample_encoding

        def replace_original(sample):
            path.write_bytes(b'pay 50%')
            os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
            return detect_encoding(sample)

        with patch.object(reader, 'sample_encoding', side_effect=replace_original):
            parse(self.cases.store, path.name)
        self.assertEqual(path.read_bytes(), b'pay 50%')
        path.write_bytes(b'pay 60%')
        os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        self.assertEqual(self.cases.read_material(self.case, path.name, version=1)['chunks'][0]['text'], 'pay 60%')

    def test_office_input_hash_is_checked_before_decoding(self):
        from docx import Document
        path = self.workspace / 'order.docx'
        doc = Document()
        doc.add_paragraph('synthetic 60%')
        doc.save(path)
        data = path.read_bytes()
        self.cases.link_materials(self.case, [path.name])
        metadata = path.stat()
        # Same length, same timestamp; reject the bytes before the Word adapter sees them.
        path.write_bytes(bytes([data[0] ^ 1]) + data[1:])
        os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        with self.assertRaisesRegex(ValueError, '重新导入'):
            parse(self.cases.store, path.name)

    def test_competing_registration_cannot_receive_another_versions_chunks(self):
        path = self.workspace / 'shared.txt'
        path.write_bytes(b'pay 60%')
        store = self.cases.store
        store.register(path.name)
        metadata = path.stat()
        other = MaterialStore(self.workspace)
        current = store.current
        switched = False

        def change_registration(filename, db):
            nonlocal switched
            result = current(filename, db)
            if not switched:
                switched = True
                path.write_bytes(b'pay 50%')
                os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
                other.register(path.name)
                path.write_bytes(b'pay 60%')
                os.utime(path, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
            return result

        with patch.object(store, 'current', side_effect=change_registration):
            with self.assertRaisesRegex(ValueError, '重新导入'):
                parse(store, path.name)
        self.assertEqual(other.read(path.name)['chunks'], [])
