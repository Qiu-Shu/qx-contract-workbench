"""Selected-topic routing through the production dispatcher and SQLite store."""
from concurrent.futures import ThreadPoolExecutor
import tempfile
import unittest
from pathlib import Path

import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from media.service import MediaService


class SelectedTopicTest(unittest.TestCase):
    def test_fixed_projects_and_detached_switches_survive_reopen(self):
        with tempfile.TemporaryDirectory() as temp:
            service = MediaService(Path(temp))
            def call(op, topic=None, payload=None, revision=None, detach=False):
                args = dict(session_id='qx-content-watch', user_message=dict(seq=3,text=''),
                            op=op,payload=payload or {},expected_revision=revision)
                if topic:
                    args.update(host_topic=dict(report_id='saved',item_id=topic,title='Title '+topic,audience='Owner'),
                                topic_detach=detach)
                return service.dispatch('_conversation',args)

            with ThreadPoolExecutor(max_workers=3) as pool:
                snapshots=list(pool.map(lambda _: call('read','one'),range(3)))
            self.assertEqual(len({row['project']['ref']['entity_id'] for row in snapshots}),1)
            first = snapshots[0]
            second = call('read','two')
            first_id = first['project']['ref']['entity_id']
            second_id = second['project']['ref']['entity_id']
            self.assertNotEqual(first_id,second_id)
            self.assertEqual(first['details']['title'],'Title one')
            self.assertEqual(first['details']['audience'],'Owner')
            with self.assertRaises(PermissionError):
                call('resume','one',dict(project_id=second_id),first['revision'])
            with self.assertRaises(PermissionError):
                call('new','one',revision=first['revision'])
            detached = call('resume','one',dict(project_id=second_id),first['revision'],True)
            self.assertEqual(detached['project']['ref']['entity_id'], second_id)
            self.assertEqual(call('read')['project']['ref']['entity_id'], second_id)
            call('new','one',revision=first['revision'],detach=True)
            self.assertIsNone(call('read')['project'])
            service = MediaService(Path(temp))
            self.assertEqual(call('read','one')['project']['ref']['entity_id'], first_id)
            brief=call('save','one',{'kind':'brief','expected_content_revision':0,'value':{
                'angle':'Angle','audience':'Owner','claims':[],'memory_refs':[],'pending':['Verify facts']}},
                first['revision'])
            self.assertEqual(brief['content']['brief']['value']['project_ref']['entity_id'],first_id)
            self.assertFalse(call('read','two')['content'])


if __name__ == '__main__':
    unittest.main()
