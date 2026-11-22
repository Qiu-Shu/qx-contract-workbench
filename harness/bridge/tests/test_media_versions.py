import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from media.service import MediaService


class MediaVersions(unittest.TestCase):
    def test_existing_content_and_visibility_preserve_ref_but_stale_edit_conflicts(self):
        with tempfile.TemporaryDirectory() as workspace:
            store=MediaService(workspace).store
            value=dict(regions=['测试地区'],primary_business='合同',audience='企业',style='简洁')
            first=store.save('profile',value,expected_revision=0)
            def save(revision,visibility):
                return store.save('profile',value,entity_id=first.entity_id,expected_revision=revision,visibility=visibility)
            self.assertEqual(first,save(first.revision,'owner_only'))
            with self.assertRaisesRegex(ValueError,'VERSION_CONFLICT'): save(0,'owner_only')
            shared=save(first.revision,'workspace')
            self.assertEqual(shared.revision,first.revision+1)
            self.assertEqual(store.load(first)['value']['audience'],'企业')
