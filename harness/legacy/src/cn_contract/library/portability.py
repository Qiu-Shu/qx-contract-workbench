"""Portable inventory, with full asset verification and no original path aliases."""
from contextlib import closing
from datetime import datetime, timezone
import json
import os
import shutil
import sqlite3
from tempfile import TemporaryDirectory
from pathlib import Path

from ..domain import LibrarySource
from .assets import _asset_path_in_root, file_hash
from .catalog import canonical, checked_path, connection, ensure_root, writer_lock
from .index import current_generation, generation_path, validate_generation
from .supplements import verify_supplements


def _verified_inventory(root):
    sources = []
    checked = set()
    with connection(root) as db:
        for row in db.execute('SELECT source_json FROM sources ORDER BY source_id'):
            source = LibrarySource.model_validate_json(row[0])
            path = _asset_path_in_root(root, source)
            if source.sha256 not in checked and file_hash(path) != source.sha256:
                raise ValueError('ASSET_HASH_MISMATCH')
            checked.add(source.sha256)
            sources.append(source.model_dump(mode='json', exclude={'aliases'}))
        records = db.execute('SELECT count(*) FROM records').fetchone()[0]
        fragments = db.execute('SELECT count(*) FROM fragments').fetchone()[0]
        reviews = [dict(row) for row in db.execute('SELECT seq,event_hash,previous_hash FROM reviews ORDER BY seq')]
        states = [dict(row) for row in db.execute('SELECT source_id,next_ordinal,next_byte,state FROM import_states ORDER BY source_id')]
    current = current_generation(root)
    if current:
        validate_generation(root, current['generation_id'])
    return {'format': 'qx-legal-library-manifest', 'version': 1,
            'created_at': datetime.now(timezone.utc).isoformat(), 'sources': sources,
            'records': records, 'fragments': fragments, 'reviews': reviews, 'import_states': states,
            'generation': current, 'official_editions': verify_supplements(root), 'scope': 'inventory_only_not_a_data_archive'}


def export_manifest(root, destination):
    destination = checked_path(destination)
    if destination.exists():
        raise FileExistsError('MANIFEST_DESTINATION_EXISTS')
    with writer_lock(root) as root:
        manifest = _verified_inventory(root)
        with destination.open('x', encoding='utf-8') as stream:
            stream.write(canonical(manifest))
    return destination


def relocate_library(root):
    """Validate a copied library; never move, delete or rebase original aliases."""
    with writer_lock(root) as root:
        manifest = _verified_inventory(root)
    return {'ok': True, 'sources': len(manifest['sources']), 'records': manifest['records'],
            'generation_id': manifest['generation']['generation_id'] if manifest['generation'] else None}


def copy_library(root, destination):
    """Copy durable sources and completed generations to a new root; publish only a verified copy."""
    root = ensure_root(root)
    destination = checked_path(destination)
    if root.is_relative_to(destination) or destination.is_relative_to(root) or destination.exists():
        raise ValueError('LIBRARY_COPY_TARGET_INVALID')
    with writer_lock(root), TemporaryDirectory(dir=destination.parent, prefix='.qx-law-copy-') as work:
        copy = Path(work) / 'library'
        copy.mkdir()
        shutil.copy2(root / 'library.json', copy / 'library.json')
        with connection(root) as db, closing(sqlite3.connect(copy / 'catalog.sqlite')) as catalog:
            db.backup(catalog)
            if catalog.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise ValueError('LIBRARY_COPY_CATALOG_INVALID')
            for sha, in catalog.execute('SELECT DISTINCT sha256 FROM sources'):
                if len(sha) != 64 or not all(c in '0123456789abcdef' for c in sha):
                    raise ValueError('SOURCE_ID_INVALID')
                source = checked_path(root / 'assets' / sha / 'original')
                target = copy / 'assets' / sha / 'original'
                target.parent.mkdir(parents=True)
                shutil.copyfile(source, target)
        verify_supplements(root, copy)
        generations = checked_path(root / 'generations')
        if generations.exists():
            for entry in generations.iterdir():
                directory = generation_path(root, entry.name)
                manifest = checked_path(directory / 'manifest.json')
                if not manifest.exists():
                    continue  # Unpublished build checkpoints can be regenerated from the catalog.
                target = copy / 'generations' / entry.name
                target.mkdir(parents=True)
                shutil.copy2(manifest, target / 'manifest.json')
                info = json.loads((target / 'manifest.json').read_bytes())
                if info.get('state') != 'ready' or info.get('generation_id') != entry.name:
                    raise ValueError('INDEX_NOT_READY')
                index = target / 'search.sqlite'
                shutil.copy2(checked_path(directory / 'search.sqlite'), index)
                if (file_hash(index) != info.get('index_sha256') or
                        index.stat().st_mtime_ns != info.get('index_mtime_ns')):
                    raise ValueError('INDEX_HASH_MISMATCH')
        if current_generation(root):
            shutil.copy2(root / 'current.json', copy / 'current.json')
        report = relocate_library(copy)
        # The exclusive directory claim also protects an empty destination created by another process.
        destination.mkdir()
        try:
            # library.json is the publication marker. Readers cannot use a half-copied directory.
            members = sorted(copy.iterdir(), key=lambda path: path.name == 'library.json')
            for path in members:
                os.rename(path, destination / path.name)
        except OSError:
            # Only our new root is involved. Retain partial data for diagnosis on an I/O failure.
            raise ValueError('LIBRARY_COPY_INCOMPLETE') from None
        return report

