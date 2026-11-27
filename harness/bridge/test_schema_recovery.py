import sqlite3
import subprocess
import sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from uuid import uuid4

import pytest

from business_store import CaseStore
from case_memory import CaseMemoryStore
from reader import parse


def legacy(workspace):
    cases = CaseStore(workspace)
    source = workspace/'虚构采购合同.txt'
    source.write_text('预付比例为60%。', encoding='utf8')
    cid = cases.create('合成合同审查')['id']
    cases.link_materials(cid, [source.name])
    parse(cases.store, source.name)
    note = cases.add_note(cid, 'contract_review', '核对预付条款。', citations=[{'path': source.name, 'quote': '60%', 'chunk': 0}])
    with cases.db() as db:
        db.execute('DROP VIEW legal_read_sources')
        db.execute('DROP TABLE legal_word_read_receipts')
        db.execute('DROP VIEW legal_word_revision_chunks')
        db.execute('DROP TABLE word_revision_views')
    return cases, cid, note


def test_concurrent_legacy_migrations_keep_consistent_case_snapshot(tmp_path):
    from schema_recovery import recover_copy
    cases, cid, note = legacy(tmp_path)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(CaseStore, [tmp_path, tmp_path]))
    points = sorted((cases.internal/'schema-recovery').glob('auto-*.sqlite'))
    assert len(points) == 2
    with closing(sqlite3.connect(points[0])) as snapshot:
        assert not snapshot.execute("SELECT 1 FROM sqlite_master WHERE name='word_revision_views'").fetchone()
    assert cases.read_note(cid, note['id'])['citations'][0]['quote'] == '60%'
    report = recover_copy(points[0], tmp_path/'restore.sqlite', tmp_path)
    assert report['records']['legal_notes'] == 1 and report['materials'] == {'matched': 1, 'changed': 0, 'missing': 0}
    assert report['orphanCaseReferences'] == {'legal_notes': 0, 'legal_material_links': 0}
    assert len(list((cases.internal/'schema-recovery').glob('auto-*.sqlite'))) == 2
    with pytest.raises(FileExistsError):
        recover_copy(points[0], cases.db_path, tmp_path)


def test_failure_rolls_back_and_preserves_newer_live_writes(tmp_path):
    from schema_recovery import ensure_schema, permit_retry, recover_copy
    cases = CaseStore(tmp_path)
    with pytest.raises(sqlite3.OperationalError), cases.db() as db:
        ensure_schema(db, cases.db_path, 'legal_cases', '''
            CREATE TABLE IF NOT EXISTS partial_schema(id INTEGER);
            CREATE INDEX IF NOT EXISTS invalid_index ON missing_table(id);
        ''')
    with closing(sqlite3.connect(cases.db_path)) as raw:
        assert not raw.execute("SELECT 1 FROM sqlite_master WHERE name='partial_schema'").fetchone()
        raw.execute("INSERT INTO legal_cases VALUES('later','后来的记录','','',NULL)")
        raw.commit()
    with pytest.raises(ValueError, match='恢复'):
        cases.create('禁止业务写入')
    point, = (cases.internal/'schema-recovery').glob('failed-*.sqlite')
    report = recover_copy(point, tmp_path/'independent.sqlite', tmp_path)
    assert report['records']['legal_cases'] == 0
    with closing(sqlite3.connect(cases.db_path)) as raw:
        assert raw.execute('SELECT title FROM legal_cases').fetchone()[0] == '后来的记录'
    permit_retry(point, tmp_path)
    assert CaseStore(tmp_path).get('later')['case']['title'] == '后来的记录'
    assert point.exists()


def test_process_exit_before_commit_keeps_wal_data_and_no_partial_ddl(tmp_path):
    from pathlib import Path
    cases, cid, note = legacy(tmp_path)
    with closing(sqlite3.connect(cases.db_path)) as writer:
        writer.execute('PRAGMA journal_mode=WAL')
        writer.execute("UPDATE legal_notes SET content=? WHERE id=?", ('中断前已保存的意见', note['id']))
        writer.commit()
        script = """
from pathlib import Path
import os, sqlite3, sys
from schema_recovery import protected_migration
database = Path(sys.argv[1])
db = sqlite3.connect(database)
db.execute('BEGIN IMMEDIATE')
with protected_migration(db, database):
    db.execute('CREATE TABLE intermediate(value)')
    os._exit(23)
"""
        result = subprocess.run([sys.executable, '-c', script, str(cases.db_path)],
                                cwd=Path(__file__).parent, timeout=30)
        assert result.returncode == 23
        assert not writer.execute("SELECT 1 FROM sqlite_master WHERE name='intermediate'").fetchone()
    point, = (cases.internal/'schema-recovery').glob('auto-*.sqlite')
    with closing(sqlite3.connect(point)) as backup:
        assert backup.execute('SELECT content FROM legal_notes WHERE id=?', (note['id'],)).fetchone()[0] == '中断前已保存的意见'
    assert CaseStore(tmp_path).read_note(cid, note['id'])['content'] == '中断前已保存的意见'


def test_legacy_media_revision_keeps_its_own_recovery_point(tmp_path):
    from media.domain import MediaActorContext
    from media.store import SCHEMAS, MediaStore
    path = tmp_path/'.qx-media/media.sqlite'
    path.parent.mkdir()
    actor = MediaActorContext(workspace_id=str(uuid4()), user_id=str(uuid4()))
    with closing(sqlite3.connect(path)) as db:
        for statement in SCHEMAS[1]:
            db.execute(statement)
        db.execute('INSERT INTO media_meta VALUES(?,1)', (actor.workspace_id,))
        db.commit()
    MediaStore(tmp_path, actor)
    point, = (path.parent/'schema-recovery').glob('auto-*.sqlite')
    with closing(sqlite3.connect(point)) as db:
        assert db.execute('SELECT * FROM media_meta').fetchone() == (actor.workspace_id, 1)
    with closing(sqlite3.connect(path)) as db:
        assert db.execute('SELECT * FROM media_meta').fetchone() == (actor.workspace_id, 4)


def test_bank_column_migration_and_retention(tmp_path):
    memory = CaseMemoryStore(tmp_path)
    cases = memory.cases
    assert not (cases.internal/'schema-recovery').exists()
    with cases.db() as db:
        db.execute("ALTER TABLE case_memory_banks DROP COLUMN next_ordinal")
        db.execute("INSERT INTO case_memory_banks VALUES('bank','case',1,'e','ready',0)")
    CaseMemoryStore(tmp_path)
    with cases.db() as db:
        assert db.execute('SELECT next_ordinal FROM case_memory_banks').fetchone()[0] == 0
    folder = cases.internal/'schema-recovery'
    manual = folder/'manual.sqlite'
    manual.write_bytes(b'user backup')
    for _ in range(4):
        with cases.db() as db:
            db.execute('DROP VIEW legal_read_sources')
        CaseStore(tmp_path)
    assert len(list(folder.glob('auto-*.sqlite'))) == 3
    assert manual.read_bytes() == b'user backup'


def test_failed_commit_keeps_three_previous_successes(tmp_path):
    from schema_recovery import protected_migration
    cases = CaseStore(tmp_path)
    for _ in range(3):
        with cases.db() as db:
            db.execute('DROP VIEW legal_read_sources')
        CaseStore(tmp_path)
    folder = cases.internal/'schema-recovery'
    previous = set(folder.glob('auto-*.sqlite'))
    assert len(previous) == 3
    class CommitFailure(sqlite3.Connection):
        def commit(self):
            raise sqlite3.OperationalError('synthetic commit failure')
    with closing(sqlite3.connect(cases.db_path, factory=CommitFailure)) as db:
        db.execute('BEGIN IMMEDIATE')
        with pytest.raises(sqlite3.OperationalError), protected_migration(db, cases.db_path):
            db.execute('CREATE TABLE uncommitted(value)')
    assert set(folder.glob('auto-*.sqlite')) == previous
    assert len(list(folder.glob('failed-*.sqlite'))) == 1


def test_first_case_and_hearing_migrations_snapshot_existing_materials(tmp_path):
    from hearing import HearingStore
    from store import MaterialStore
    materials = MaterialStore(tmp_path)
    source = tmp_path/'旧资料.txt'
    source.write_text('旧资料原件', encoding='utf8')
    materials.register(source.name)
    cases = CaseStore(tmp_path)
    cid = cases.create('旧案件')['id']
    HearingStore(cases)
    points = sorted((materials.internal/'schema-recovery').glob('auto-*.sqlite'))
    assert len(points) == 2
    with closing(sqlite3.connect(points[0])) as db:
        assert db.execute('SELECT path FROM materials').fetchone() == (source.name,)
        assert not db.execute("SELECT 1 FROM sqlite_master WHERE name='legal_cases'").fetchone()
    with closing(sqlite3.connect(points[1])) as db:
        assert db.execute('SELECT id FROM legal_cases').fetchone() == (cid,)
        assert not db.execute("SELECT 1 FROM sqlite_master WHERE name='legal_hearings'").fetchone()


def test_nested_library_recovery_verifies_its_own_files_and_preserves_a_later_destination(tmp_path, monkeypatch):
    import backup_snapshot
    from knowledge import KnowledgeStore
    from schema_recovery import ensure_schema, permit_retry, recover_copy
    kb = KnowledgeStore(tmp_path)
    store = kb.store
    source = store.root/'合同范本.txt'
    source.write_text('合成范本', encoding='utf8')
    store.register(source.name)
    with pytest.raises(sqlite3.OperationalError), store.db() as db:
        ensure_schema(db, store.db_path, 'kb_documents', 'CREATE INDEX IF NOT EXISTS bad ON missing(id);')
    point, = (store.internal/'schema-recovery').glob('failed-*.sqlite')
    report = recover_copy(point, tmp_path/'checked.sqlite', tmp_path)
    assert report['materials'] == {'matched': 1, 'changed': 0, 'missing': 0}
    assert report['records']['kb_documents'] == 0
    permit_retry(point, tmp_path)
    KnowledgeStore(tmp_path)

    destination = tmp_path/'other.sqlite'
    normal_copy = backup_snapshot.copy_database
    def new_destination(src, dst):
        normal_copy(src, dst)
        with closing(sqlite3.connect(destination)) as newer:
            newer.execute('CREATE TABLE later(id INTEGER)')
            newer.execute('INSERT INTO later VALUES(17)')
            newer.commit()
    monkeypatch.setattr(backup_snapshot, 'copy_database', new_destination)
    with pytest.raises(FileExistsError):
        recover_copy(point, destination, tmp_path)
    with closing(sqlite3.connect(destination)) as db:
        assert db.execute('SELECT * FROM later').fetchone() == (17,)


def test_already_open_writer_rolls_back_after_another_process_marks_failure(tmp_path):
    cases = CaseStore(tmp_path)
    script = """
from pathlib import Path
import sqlite3, sys
from schema_recovery import ensure_schema
from store import MaterialStore
s = MaterialStore(Path(sys.argv[1]))
try:
    with s.db() as db:
        ensure_schema(db, s.db_path, 'materials', 'CREATE INDEX IF NOT EXISTS bad ON missing(id);')
except sqlite3.OperationalError:
    sys.exit(27)
"""
    with pytest.raises(ValueError, match='暂停写入'), cases.db() as writer:
        other = subprocess.run([sys.executable, '-c', script, str(tmp_path)], cwd=Path(__file__).parent, timeout=30)
        assert other.returncode == 27
        writer.execute("INSERT INTO legal_cases VALUES('later','不得提交','','',NULL)")
    with closing(sqlite3.connect(cases.db_path)) as db:
        assert not db.execute('SELECT * FROM legal_cases').fetchone()
