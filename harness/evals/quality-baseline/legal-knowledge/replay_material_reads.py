"""Reissue only the recorded contract reads in a disposable copy of their case index."""
import hashlib
import json
import shutil
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'bridge'))
from business_store import CaseStore


def replay(trace_path, root):
    result = json.loads(trace_path.read_bytes())
    workspace = trace_path.parent / 'workspace'
    calls = [row for row in result['trace'] if row['name'] == 'read_case_material' and not row['result']['is_error']]
    if not root.is_dir() or any(root.iterdir()):
        raise ValueError('Expected a fresh replay workspace')
    rel_db = Path('.qx-materials/index.sqlite')
    (root / rel_db.parent).mkdir()
    with closing(sqlite3.connect((workspace / rel_db).as_uri() + '?mode=ro', uri=True)) as source:
        with closing(sqlite3.connect(root / rel_db)) as dest:
            source.backup(dest)
    answers = []
    for row in calls:
        original = row['result']['result']
        assert original['path'] == '合成材料.txt' and original['case_id'] == result['finalization']['case']['case']['id']
        path = workspace / original['path']
        assert hashlib.sha256(path.read_bytes()).hexdigest() == original['sha256']
        shutil.copy2(path, root / path.name)
        current = CaseStore(root).read_material(**row['args'], issue_receipts=True)
        for key in ('case_id', 'material_version', 'sha256', 'path', 'chunks'):
            if original[key] != current[key]:
                raise ValueError(f'Saved case read changed: {key}')
        answers.append(current)
    return answers


if __name__ == '__main__':
    print(json.dumps(replay(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()), ensure_ascii=False))
