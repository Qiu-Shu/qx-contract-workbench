"""Real MCP relay, synthetic-only, without a model or credential access."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from uuid import uuid4


def test_real_relay_isolates_case_and_reads_full_saved_artifacts(tmp_path):
    source_bridge = Path(__file__).parent
    shutil.copytree(source_bridge, tmp_path/'bridge', ignore=shutil.ignore_patterns('__pycache__', 'test_*'))
    cases = tmp_path/'docs/checks/practice-gaps/e2e-cases.json'
    cases.parent.mkdir(parents=True)
    cases.write_text(json.dumps([{'id':'corporate','material':'合成董事会记录：保留反对意见。',
        'tools':['read_case_material','record_case_note','write_word_draft']}]), encoding='utf-8')
    script = tmp_path/'bridge/practice_eval_session.py'
    env = {**os.environ, 'QX_LEGACY_ROOT': str(source_bridge.parent/'legacy'),
           'QX_SKILL_EVAL_CAMPAIGN': '', 'QX_SKILL_EVAL_SNAPSHOT': '', 'PYTHONDONTWRITEBYTECODE': '1'}
    child = subprocess.Popen([sys.executable, '-X', 'utf8', str(script), 'offline-review', 'corporate'],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             text=True, encoding='utf-8', env=env)
    try:
        ready = json.loads(child.stdout.readline())
        assert ready['ready']
        cid = ready['case_id']
        from docx import Document
        for owner in (cid, str(uuid4())):
            directory = Path(ready['workspace']) / 'drafts' / owner
            directory.mkdir(parents=True)
            draft = Document()
            draft.add_paragraph(owner)
            draft.save(directory / '分案稿.docx')
        long_body = '合成讨论保留反对意见。' * 900
        requests = [
            {'name':'read_case_material','arguments':{'case_id':'other-case','path':ready['material_path']}},
            {'name':'read_case_material','arguments':{'case_id':cid,'path':'../private.txt'}},
            {'name':'create_case','arguments':{'title':'Not allowed'}},
            {'name':'record_case_note','arguments':{'case_id':cid,'kind':'corporate_record','content':long_body}},
            {'name':'write_word_draft','arguments':{'filename':'合成.docx','title':'合成会议记录','content':long_body}},
            {'op':'finalize'}]
        output, _ = child.communicate('\n'.join(json.dumps(r,ensure_ascii=False) for r in requests)+'\n',timeout=90)
        rows = [json.loads(line) for line in output.splitlines()]
        assert child.returncode == 0 and len(rows) == 6
        assert all(r['is_error'] for r in rows[:3])
        assert rows[3].get('executed') is True
        actual = rows[-1]
        assert actual.get('source_unchanged') is True and actual.get('notes_complete') is True
        assert actual['case']['notes'][0]['content'] == long_body
        assert actual['drafts'][0]['sha256'] and long_body in actual['drafts'][0]['text']
        assert [item['text'] for item in actual['drafts'][1:]] == [cid]
    finally:
        if child.poll() is None:
            child.kill(); child.wait()
