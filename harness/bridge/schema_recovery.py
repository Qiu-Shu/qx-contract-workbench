"""Local recovery points for SQLite schema changes. Recovery never replaces the live database."""
from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import time
from uuid import uuid4
from urllib.parse import quote


def native_path(path):
    from store import io_path
    return Path(io_path(path))


def recovery_directory(path):
    directory = native_path(path).parent/'schema-recovery'
    if directory.is_symlink() or (directory.exists() and getattr(directory.lstat(), 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError('无效的本机恢复点目录。')
    return directory


def require_healthy(path):
    if (recovery_directory(path)/'failed.json').exists():
        raise ValueError('数据库迁移未完成，已暂停写入。请先核验独立恢复副本。')


def open_db(path, *, readonly=False):
    name = str(native_path(path))
    if readonly:
        return closing(sqlite3.connect('file:'+quote(name, safe=':')+'?mode=ro', uri=True, timeout=30))
    return closing(sqlite3.connect(name, timeout=30))


@contextmanager
def protected_migration(db, path):
    """Caller holds BEGIN IMMEDIATE; the independent reader includes committed WAL data."""
    from backup_snapshot import check_connection, copy_database
    if not db.in_transaction:
        raise RuntimeError('数据库迁移必须先锁定写入。')
    directory = recovery_directory(path)
    directory.mkdir(mode=0o700, exist_ok=True)
    identifier = f'{time.time_ns():020d}-{uuid4().hex}'
    pending = directory/f'.pending-{identifier}'
    point = directory/f'auto-{identifier}.sqlite'
    with pending.open('xb'):
        pass
    try:
        with open_db(path, readonly=True) as reader, open_db(pending) as backup:
            copy_database(reader, backup)
            check_connection(backup)
        pending.replace(point)
    finally:
        pending.unlink(missing_ok=True)
    try:
        yield
        check_connection(db)
        db.commit()
    except BaseException:
        # Failed preimages stay outside normal rotation, even after an operator permits retry.
        failed = point.with_name(f'failed-{identifier}.sqlite')
        point.rename(failed)
        with (directory/'failed.json').open('x', encoding='utf8') as record:
            json.dump({'database': path.name, 'snapshot': failed.name}, record)
        raise
    # A failed commit must retain the previous three successful recovery points.
    points = sorted(p for p in directory.glob('auto-*.sqlite') if p.name <= point.name and
                    re.fullmatch(r'auto-\d{20}-[a-f0-9]{32}\.sqlite', p.name))
    for old in points[:-3]:
        old.unlink(missing_ok=True)


def ensure_schema(db, path, base, ddl, *, legacy_column=None, backfill=None):
    # Trigger bodies contain semicolons; their owning module supplies whole statements.
    statements = [s.strip() for s in ddl.split(';') if s.strip()] if isinstance(ddl, str) else ddl
    names = {re.search(r'IF NOT EXISTS\s+(\w+)', s).group(1) for s in statements}

    def pending():
        existing = {r[0] for r in db.execute('SELECT name FROM sqlite_master')}
        old_column = legacy_column and legacy_column[0] in existing and not any(
            row[1] == legacy_column[1] for row in db.execute(f'PRAGMA table_info({legacy_column[0]})'))
        changes = not names.issubset(existing) or old_column or (backfill and backfill[0](db))
        return existing, changes, old_column

    if not pending()[1]:
        return
    db.execute('BEGIN IMMEDIATE')
    require_healthy(path)
    existing, changes, old_column = pending()
    if not changes:
        db.commit()
        return

    def apply():
        for statement in statements:
            db.execute(statement)
        if old_column:
            db.execute(legacy_column[2])
        if backfill:
            backfill[1](db)

    # A new module may be adding its first tables to a database with older user records.
    previous = base in existing or any(
        db.execute(f'SELECT 1 FROM {table} LIMIT 1').fetchone()
        for table in ('materials', 'chunks', 'legal_cases', 'case_memories', 'kb_documents') if table in existing)
    if previous:
        with protected_migration(db, path):
            apply()
    else:
        apply()
        db.commit()


def recover_copy(snapshot, destination, workspace):
    """Validate a new independent copy; report unavailable originals without discarding saved notes."""
    from backup_snapshot import check_connection, copy_database
    snapshot, destination, workspace = native_path(snapshot), native_path(destination), native_path(workspace).resolve()
    if not snapshot.is_file() or snapshot.is_symlink():
        raise ValueError('请选择有效的恢复点。')
    if destination.exists():
        raise FileExistsError(destination)
    if snapshot.parent.resolve() == recovery_directory(workspace/'knowledge/.qx-materials/index.sqlite'):
        workspace = workspace/'knowledge'
    temporary = destination.with_name(f'.recover-{uuid4().hex}.sqlite')
    with temporary.open('xb'):
        pass
    try:
        with open_db(snapshot, readonly=True) as src, open_db(temporary) as recovered:
            copy_database(src, recovered)
            check_connection(recovered)
            objects = {r[0] for r in recovered.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            records = {name: recovered.execute(f'SELECT count(*) FROM {name}').fetchone()[0]
                       for name in ('materials', 'legal_cases', 'legal_notes', 'legal_material_links',
                                    'case_memories', 'legal_hearings', 'kb_documents', 'media_entities', 'media_revisions') if name in objects}
            case_orphans = {}
            if 'legal_cases' in objects:
                for name in ('legal_notes', 'legal_material_links', 'case_memories', 'legal_hearings'):
                    if name in objects:
                        case_orphans[name] = recovered.execute(f'''SELECT count(*) FROM {name} r
                            LEFT JOIN legal_cases c ON c.id=r.case_id WHERE c.id IS NULL''').fetchone()[0]
            references = {'matched': 0, 'changed': 0, 'missing': 0}
            if 'materials' in objects:
                for key, expected in recovered.execute('SELECT path,sha256 FROM materials'):
                    file = (workspace/key).resolve()
                    if not file.is_relative_to(workspace) or not file.is_file():
                        references['missing'] += 1
                        continue
                    digest = sha256()
                    with file.open('rb') as stream:
                        for block in iter(lambda: stream.read(1 << 20), b''):
                            digest.update(block)
                    references['matched' if digest.hexdigest() == expected else 'changed'] += 1
        # Publish only a verified copy and keep any file created by another writer.
        if os.name == 'nt':
            os.rename(temporary, destination)
        else:
            os.link(temporary, destination)
        return {'integrity': 'ok', 'schema': sorted(objects), 'records': records,
                'orphanCaseReferences': case_orphans, 'materials': references}
    finally:
        temporary.unlink(missing_ok=True)


def permit_retry(snapshot, workspace):
    """After an operator verifies a recovery copy, retry against the live data, never restore in place."""
    from backup_snapshot import check_connection
    workspace, snapshot = native_path(workspace).resolve(), native_path(snapshot).resolve(strict=True)
    for database in (workspace/'.qx-materials/index.sqlite', workspace/'knowledge/.qx-materials/index.sqlite',
                     workspace/'.qx-media/media.sqlite'):
        if snapshot.parent != recovery_directory(database):
            continue
        if not database.is_file() or database.resolve() != database:
            raise ValueError('当前数据库不存在或路径已变化。')
        with open_db(database) as db:
            db.execute('BEGIN IMMEDIATE')
            check_connection(db)
            marker = snapshot.parent/'failed.json'
            if marker.is_symlink() or json.loads(marker.read_text(encoding='utf8')) != {'database': database.name, 'snapshot': snapshot.name}:
                raise ValueError('恢复点与本次迁移失败记录不符。')
            marker.rename(snapshot.with_suffix('.json'))
            db.commit()
        return
    raise ValueError('恢复点不属于指定工作区。')


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshot', type=Path, required=True)
    parser.add_argument('--destination', type=Path, required=True)
    parser.add_argument('--workspace', type=Path, required=True)
    parser.add_argument('--permit-retry', action='store_true', help='核验副本后允许下次启动重新迁移现库，保留所有现库数据')
    args = parser.parse_args()
    report = recover_copy(args.snapshot, args.destination, args.workspace)
    if args.permit_retry:
        permit_retry(args.snapshot, args.workspace)
        report['retryPermitted'] = True
    print(json.dumps(report, ensure_ascii=False))
