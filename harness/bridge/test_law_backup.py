"""A database backup must retain a finalized FTS generation's byte identity."""
import json
import sys

import pytest

from cn_contract.library.index import activate_generation, build_generation, validate_generation
from cn_contract.library.law_sections import import_laws
from legal_library_adapter import read_history, read_law_range, search_laws


@pytest.mark.skipif(sys.platform != 'win32', reason='Windows snapshot worker')
def test_restore_frozen_generation_and_saved_law_receipt(tmp_path):
    from backup_snapshot import create_snapshot, verify_snapshot
    data = tmp_path / 'data'
    root = data / 'workspace' / '.qx-law-library'
    src = tmp_path / 'sources'
    src.mkdir()
    (src / '合成规则.md').write_text('第一条　应当留存。', encoding='utf-8')
    import_laws(root, src, 'batch-a')
    old = build_generation(root)
    activate_generation(root, old)
    hit = search_laws(root, '合成规则第1条')['matches'][0]
    receipt = read_law_range(root, **hit['locator'])['receipt']
    saved_path = data / '.local/dsh-home/sessions/example.json'
    saved_path.parent.mkdir(parents=True)
    saved_path.write_text(json.dumps(receipt), encoding='utf-8')
    (src / '合成规则.md').write_text('第一条　应当按新规则留存。', encoding='utf-8')
    import_laws(root, src, 'batch-b')
    current = build_generation(root)
    activate_generation(root, current)
    plan = {'scopes': [{'path': folder, 'policy': 'protect'} for folder in ('workspace', '.local')],
            'files': [{'path': f.relative_to(data).as_posix(), 'bytes': f.stat().st_size,
                       'policy': 'protect'} for f in data.rglob('*') if f.is_file()]}
    destination = tmp_path / 'restored'
    create_snapshot(data, destination, plan)
    assert verify_snapshot(destination)['fileCount'] > 4
    restored = destination / 'workspace/.qx-law-library'
    validate_generation(restored, old)
    validate_generation(restored, current)
    assert len(search_laws(restored, '合成规则第1条')['matches']) == 2
    receipt = json.loads((destination / saved_path.relative_to(data)).read_text(encoding='utf-8'))
    assert read_history(restored, receipt)['text'] == '第一条　应当留存。'



def test_external_library_copy_preserves_receipt(tmp_path):
    from cn_contract.library.portability import copy_library

    sources = tmp_path / 'sources'
    sources.mkdir()
    (sources / '测试法.md').write_text('第一条　合成备份原句。', encoding='utf-8')
    root = tmp_path / 'external-law'
    import_laws(root, sources, 'synthetic')
    activate_generation(root, build_generation(root))
    receipt = read_law_range(root, **search_laws(root, '测试法第1条')['matches'][0]['locator'])['receipt']
    backup = tmp_path / 'portable'
    assert copy_library(root, backup)['records'] == 1
    assert read_history(backup, receipt)['text'] == '第一条　合成备份原句。'
    with pytest.raises(ValueError, match='TARGET_INVALID'):
        copy_library(root, backup)
    (root / 'assets' / receipt['native_ref']['raw_sha256'] / 'original').write_bytes(b'corrupt')
    with pytest.raises(ValueError):
        copy_library(root, tmp_path / 'bad-copy')
    assert not (tmp_path / 'bad-copy').exists()

