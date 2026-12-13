"""Workspace-only material index. Originals stay in place and are never rewritten."""
from contextlib import contextmanager
from pathlib import Path
import hashlib
import json
import os
import sqlite3
import stat
from uuid import uuid4
from schema_recovery import ensure_schema, require_healthy

SUPPORTED = {'.txt','.md','.csv','.tsv','.json','.html','.htm','.rtf','.doc','.docx',
             '.pdf','.xls','.xlsx','.ppt','.pptx','.odt','.ods','.odp','.png','.jpg',
             '.jpeg','.webp','.gif','.bmp','.tif','.tiff'}


class MaterialNotRegistered(ValueError):
    pass


REVISION_MODES = ('original', 'accepted_view')


def check_revision_mode(mode):
    if mode is not None and mode not in REVISION_MODES:
        raise ValueError('revision_mode 只能为 original 或 accepted_view。')

def unpaged_read_info(db, table, condition, params, page, page_count=None):
    """Only broaden a page request when this exact view has text and no page anchors."""
    if page is None or page < 1 or page_count is not None:
        return {}
    source = f' FROM {table} WHERE {condition}'
    only_unpaged = db.execute('SELECT EXISTS(SELECT 1'+source+' AND page IS NULL) '
                              'AND NOT EXISTS(SELECT 1'+source+' AND page IS NOT NULL)',
                              (*params, *params)).fetchone()[0]
    if not only_unpaged:
        return {}
    return {'requested_page':page, 'page_filter_applied':False,
            'page_note':'这个解析版本没有可核验的页码。已按原件片段顺序返回，请按 location 和 ordinal 定位，按 next_start 续读。'}


def read_chunks(rows):
    used = 0
    result = []
    for chunk in rows:
        if result and used + len(chunk['text']) > 16000:
            break
        result.append(dict(chunk))
        used += len(chunk['text'])
    return result


def io_path(path):
    """Adapt an already validated filename only at the Windows I/O boundary.

    Journal/WAL suffixes can exceed MAX_PATH even when the database name fits.
    Keep workspace identities and persisted relative keys in their original form.
    """
    value = os.fspath(path)
    if os.name != 'nt':
        return value
    value = os.path.abspath(value)
    if value.startswith(('\\\\?\\', '\\\\.\\')):
        return value
    return '\\\\?\\UNC\\' + value[2:] if value.startswith('\\\\') else '\\\\?\\' + value


def io_target(path):
    """Use a Windows namespace path only for filesystem calls near MAX_PATH.

    A directory creation can fail at 248 UTF-16 code units. Keep the original
    Path for relative keys, return values and all ordinary-length operations.
    """
    if os.name == 'nt' and len(str(path).encode('utf-16-le', errors='surrogatepass')) >= 248 * 2:
        return Path(io_path(path))
    return path


def material_extension(source):
    """Harness image objects have no suffix; inspect their header without copying."""
    if source.suffix:
        return source.suffix.lower()
    from PIL import Image
    formats = {'JPEG': '.jpg', 'PNG': '.png', 'WEBP': '.webp',
               'GIF': '.gif', 'BMP': '.bmp', 'TIFF': '.tiff'}
    try:
        with Image.open(source, formats=list(formats)) as image:
            return formats.get(image.format, '')
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        return ''


class MaterialStore:
    def __init__(self, workspace):
        self.root = Path(workspace).absolute()
        self.root.mkdir(parents=True, exist_ok=True)
        self.root = self.root.resolve()
        self.internal = self.root / '.qx-materials'
        self.internal.mkdir(exist_ok=True)
        self.safe(self.internal, internal=True)
        self.db_path = self.internal / 'index.sqlite'
        if self.db_path.exists(): self.safe(self.db_path, internal=True)
        with self.db() as db:
            ensure_schema(db, self.db_path, 'materials', '''
                CREATE TABLE IF NOT EXISTS materials(
                    path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
                    sha256 TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
                    page_count INTEGER, warnings TEXT NOT NULL DEFAULT '[]');
                CREATE TABLE IF NOT EXISTS chunks(
                    path TEXT NOT NULL, ordinal INTEGER NOT NULL, page INTEGER,
                    location TEXT NOT NULL, text TEXT NOT NULL,
                    PRIMARY KEY(path,ordinal));
                CREATE INDEX IF NOT EXISTS chunk_page ON chunks(path,page);
                CREATE TABLE IF NOT EXISTS parsed_pages(path TEXT,page INTEGER,PRIMARY KEY(path,page));
                CREATE TABLE IF NOT EXISTS parse_failures(path TEXT,page INTEGER,detail TEXT,PRIMARY KEY(path,page));
                CREATE TABLE IF NOT EXISTS word_revision_views(
                    id INTEGER PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, revision_mode TEXT NOT NULL,
                    registered INTEGER NOT NULL, selected INTEGER NOT NULL, status TEXT NOT NULL, warnings TEXT NOT NULL);
                CREATE UNIQUE INDEX IF NOT EXISTS registered_word_view ON word_revision_views(path,revision_mode) WHERE registered=1;
                CREATE TABLE IF NOT EXISTS word_revision_chunks(
                    view_id INTEGER NOT NULL, ordinal INTEGER NOT NULL, page INTEGER, location TEXT NOT NULL, text TEXT NOT NULL,
                    PRIMARY KEY(view_id,ordinal));
                CREATE TABLE IF NOT EXISTS legal_word_links(
                    link_id TEXT NOT NULL, revision_mode TEXT NOT NULL, view_id INTEGER NOT NULL, is_default INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(link_id,revision_mode));
                CREATE VIEW IF NOT EXISTS legal_word_revision_chunks AS
                    SELECT l.link_id,l.revision_mode,c.ordinal,c.page,c.location,c.text
                    FROM legal_word_links l JOIN word_revision_chunks c USING(view_id);
            ''')

    @contextmanager
    def db(self):
        if self.db_path.exists(): self.safe(self.db_path, internal=True)
        require_healthy(self.db_path)
        connection = sqlite3.connect(io_path(self.db_path), timeout=30)
        connection.row_factory = sqlite3.Row
        try:
            with connection:
                yield connection
                # A writer may have waited behind a migration on an already-open connection.
                if connection.in_transaction:
                    require_healthy(self.db_path)
        finally: connection.close()

    def safe(self, value, *, internal=False, must_exist=True):
        path = Path(value)
        if not path.is_absolute(): path = self.root / path
        resolved = path.resolve()
        if not resolved.is_relative_to(self.root) or resolved == self.root:
            raise ValueError('只允许访问当前工作区内的文件。')
        if not internal and resolved.is_relative_to(self.internal):
            raise ValueError('索引目录不是用户材料目录。')
        if not internal and resolved.relative_to(self.root).parts[0].casefold() in {'knowledge', '.qx-law-library'}:
            raise ValueError('请通过专用知识库入口按当前权限和版本读取。')
        # Reject junctions/symlinks even when their current target happens to be inside.
        current = path.absolute()
        while current != self.root:
            try:
                info = Path(io_path(current)).lstat()
            except FileNotFoundError:
                pass
            else:
                if stat.S_ISLNK(info.st_mode) or getattr(info,'st_file_attributes',0) & 0x400:
                    raise ValueError('不读取链接或目录联接，请将实际文件放入工作区。')
            if current.parent == current: raise ValueError('工作区路径无效。')
            current = current.parent
        if must_exist:
            target = Path(io_path(resolved))
            if not target.is_file() and not (internal and target.is_dir()):
                raise ValueError('文件不存在，请先将文件放入工作区。')
        return resolved

    def key(self, path):
        return self.safe(path).relative_to(self.root).as_posix()

    @staticmethod
    def freeze_selected_word_view(db, key, digest):
        # An unlinked active DOCX can use its live chunks until a reparse or a case link needs a snapshot.
        db.execute('''INSERT INTO word_revision_chunks
                      SELECT v.id,c.ordinal,c.page,c.location,c.text FROM word_revision_views v JOIN chunks c ON c.path=v.path
                      WHERE v.path=? AND v.sha256=? AND v.registered=1 AND v.selected=1 AND v.status='ready'
                      AND NOT EXISTS (SELECT 1 FROM word_revision_chunks WHERE view_id=v.id)''', (key, digest))

    def _capture_material(self, db, link):
        self.freeze_selected_word_view(db, link['path'], link['sha256'])
        db.execute('''INSERT OR IGNORE INTO legal_word_links(link_id,revision_mode,view_id)
                      SELECT ?,revision_mode,id FROM word_revision_views WHERE path=? AND sha256=? AND registered=1''',
                   (link['link_id'], link['path'], link['sha256']))
        material = db.execute('SELECT status,warnings FROM materials WHERE path=? AND sha256=?',
                              (link['path'], link['sha256'])).fetchone()
        if material is None or material['status'] not in ('ready', 'partial'):
            return
        complete = db.execute("SELECT 1 FROM legal_material_snapshots WHERE link_id=? AND status='ready'",
                              (link['link_id'],)).fetchone()
        if complete:
            return
        db.execute('''INSERT INTO legal_material_snapshots(link_id,status,warnings) VALUES(?,?,?)
                      ON CONFLICT(link_id) DO UPDATE SET status=excluded.status,warnings=excluded.warnings''',
                   (link['link_id'], material['status'], material['warnings']))
        # Parsing may add pages later; already archived text is never replaced.
        db.execute('INSERT OR IGNORE INTO legal_material_chunks SELECT ?,ordinal,page,location,text FROM chunks WHERE path=?',
                   (link['link_id'], link['path']))
        db.execute('''UPDATE legal_word_links SET is_default=1 WHERE link_id=? AND view_id IN
                      (SELECT id FROM word_revision_views WHERE path=? AND sha256=? AND registered=1 AND selected=1)''',
                   (link['link_id'], link['path'], link['sha256']))

    def capture_linked_material(self, db, key, digest):
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legal_material_snapshots'").fetchone():
            return
        links = db.execute('''SELECT a.* FROM legal_material_links a WHERE a.path=? AND a.sha256=?
                              AND NOT EXISTS (SELECT 1 FROM legal_material_links b
                                              WHERE b.case_id=a.case_id AND b.path=a.path AND b.version>a.version)''',
                           (key, digest))
        for link in links:
            self._capture_material(db, link)

    @staticmethod
    def legacy_html_chunks(db, key):
        first = db.execute('SELECT location FROM chunks WHERE path=? ORDER BY ordinal LIMIT 1', (key,)).fetchone()
        return first is not None and first['location'].startswith('text:line[')

    @staticmethod
    def advance_html_snapshots(db, key, digest):
        # Old read receipts and note cards keep their link and exact pre-upgrade offsets.
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='legal_material_chunks'").fetchone():
            return
        affected = db.execute('''SELECT a.link_id FROM legal_material_links a
                                 JOIN legal_material_chunks c ON c.link_id=a.link_id AND c.ordinal=0
                                 WHERE a.path=? AND a.sha256=? AND c.location LIKE 'text:line[%'
                                   AND NOT EXISTS (SELECT 1 FROM legal_material_links b WHERE b.case_id=a.case_id
                                                   AND b.path=a.path AND b.version>a.version)''', (key, digest)).fetchall()
        for link in affected:
            db.execute('''INSERT INTO legal_material_links(link_id,case_id,path,version,sha256,bytes,mtime,linked_at)
                          SELECT ?,case_id,path,version+1,sha256,bytes,mtime,strftime('%Y-%m-%dT%H:%M:%fZ','now')
                          FROM legal_material_links WHERE link_id=?''', (str(uuid4()), link['link_id']))

    def archive_word_view(self, db, key, digest, mode, status, warnings):
        db.execute('UPDATE word_revision_views SET selected=0 WHERE path=? AND registered=1', (key,))
        view = db.execute('SELECT id FROM word_revision_views WHERE path=? AND registered=1 AND revision_mode=?',
                          (key, mode)).fetchone()
        if view:
            db.execute('UPDATE word_revision_views SET selected=1 WHERE id=?', (view['id'],))
        else:
            db.execute('''INSERT INTO word_revision_views(path,sha256,revision_mode,registered,selected,status,warnings)
                          VALUES(?,?,?,1,1,?,?)''', (key, digest, mode, status, warnings))
        self.capture_linked_material(db, key, digest)

    def register(self, path, *, if_missing=False):
        source = self.safe(path)
        key = source.relative_to(self.root).as_posix()
        source = io_target(source)
        if material_extension(source) not in SUPPORTED:
            raise ValueError('暂不支持此格式；支持常见文档、表格、幻灯片和图片，不处理音视频。')
        before = source.stat()
        with source.open('rb') as stream: digest = hashlib.file_digest(stream,'sha256').hexdigest()
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            after = source.stat()
            if (before.st_size,before.st_mtime_ns)!=(after.st_size,after.st_mtime_ns):
                raise ValueError('文件正在变化，请待保存完成后再导入。')
            old = db.execute('SELECT * FROM materials WHERE path=?',(key,)).fetchone()
            if old and old['sha256'] != digest and (old['size'], old['mtime']) == (after.st_size, after.st_mtime_ns):
                # A synced copy can preserve length and time. Resolve the two hashes under the write lock.
                with source.open('rb') as stream:
                    if hashlib.file_digest(stream, 'sha256').hexdigest() != digest:
                        raise ValueError('文件正在变化，请待保存完成后再导入。')
            if if_missing and old is not None:
                # A competing import must not turn automatic registration into re-import.
                self.current(path, db)
            elif old is None or old['sha256'] != digest:
                if old:
                    # The standalone material server shares this index with the case server.
                    # Preserve the old text in the same transaction that discards its live chunks.
                    self.capture_linked_material(db, key, old['sha256'])
                    db.execute('UPDATE word_revision_views SET registered=0,selected=0 WHERE path=? AND registered=1', (key,))
                    db.execute('''DELETE FROM word_revision_chunks WHERE view_id IN
                                  (SELECT id FROM word_revision_views WHERE path=? AND registered=0
                                   AND id NOT IN (SELECT view_id FROM legal_word_links))''', (key,))
                    db.execute('''DELETE FROM word_revision_views WHERE path=? AND registered=0
                                  AND id NOT IN (SELECT view_id FROM legal_word_links)''', (key,))
                db.execute('DELETE FROM chunks WHERE path=?',(key,))
                db.execute('INSERT OR REPLACE INTO materials(path,size,mtime,sha256) VALUES(?,?,?,?)',
                           (key,after.st_size,after.st_mtime_ns,digest))
            else:
                db.execute('UPDATE materials SET size=?,mtime=? WHERE path=?',(after.st_size,after.st_mtime_ns,key))
            if (old and old['sha256'] == digest and old['status'] == 'ready'
                    and material_extension(source) in {'.html', '.htm'} and self.legacy_html_chunks(db, key)):
                self.capture_linked_material(db, key, digest)
                db.execute("UPDATE materials SET status='pending' WHERE path=?", (key,))
            return dict(db.execute('SELECT *, (SELECT COUNT(*) FROM chunks WHERE path=materials.path) AS chunks FROM materials WHERE path=?',(key,)).fetchone())

    def current(self, path, db):
        source = self.safe(path)
        key = source.relative_to(self.root).as_posix()
        row = db.execute('SELECT * FROM materials WHERE path=?',(key,)).fetchone()
        info = io_target(source).stat()
        if row is None: raise MaterialNotRegistered('请先调用 import_material 注册材料。')
        if (row['size'],row['mtime']) != (info.st_size,info.st_mtime_ns):
            raise ValueError('原文件已修改，请重新 import_material 和 parse_material。')
        return source,key,row

    def list(self, offset=0, limit=50):
        offset=max(0,offset);limit=max(1,min(limit,100))
        files=[]
        for directory, dirs, names in os.walk(self.root, followlinks=False):
            dirs[:]=sorted(d for d in dirs if d not in {'.qx-materials','.dsh','.git','legal-library','knowledge','.qx-law-library'} and not (Path(directory)/d).is_symlink()
                           and not getattr((Path(directory)/d).lstat(),'st_file_attributes',0)&0x400)
            for name in sorted(names):
                path=Path(directory)/name
                try: source=self.safe(path)
                except ValueError: continue
                if material_extension(source) not in SUPPORTED: continue
                files.append(source.relative_to(self.root).as_posix())
        with self.db() as db:
            rows=[]
            for key in files[offset:offset+limit]:
                source=self.safe(key);saved=db.execute('SELECT * FROM materials WHERE path=?',(key,)).fetchone()
                info=source.stat()
                status=saved['status'] if saved and (saved['size'],saved['mtime'])==(info.st_size,info.st_mtime_ns) else 'not_indexed'
                rows.append({'path':key,'bytes':info.st_size,'status':status})
        return {'workspace':str(self.root),'total':len(files),'materials':rows,
                'next_offset':offset+len(rows) if offset+len(rows)<len(files) else None}

    def read(self,path,start=0,limit=6,page=None,revision_mode=None):
        check_revision_mode(revision_mode)
        limit=max(1,min(limit,12));start=max(0,start)
        with self.db() as db:
            db.execute('BEGIN')
            _,key,row=self.current(path,db)
            table='chunks';condition='path=?';params=[key]
            warnings=json.loads(row['warnings']);status=row['status']
            if revision_mode is None:
                view=db.execute('SELECT revision_mode FROM word_revision_views WHERE path=? AND registered=1 AND selected=1', (key,)).fetchone()
                mode=view['revision_mode'] if view else None
            else:
                mode=revision_mode
                view=db.execute('''SELECT v.*, EXISTS(SELECT 1 FROM word_revision_chunks WHERE view_id=v.id) AS stored
                                   FROM word_revision_views v WHERE path=? AND registered=1 AND revision_mode=?''', (key, mode)).fetchone()
                if not view or view['stored'] or not view['selected'] or view['status'] != 'ready':
                    table='word_revision_chunks';condition='view_id=?';params=[view['id'] if view else None]
                warnings=json.loads(view['warnings']) if view else ['该修订视图尚无已保存的解析文字。']
                status=view['status'] if view else 'not_parsed'
            page_info=unpaged_read_info(db,table,condition,params,page,row['page_count'])
            if page is not None and not page_info:condition+=' AND page=?';params.append(page)
            total=db.execute('SELECT COUNT(*) FROM '+table+' WHERE '+condition,params).fetchone()[0]
            rows=db.execute('SELECT ordinal,page,location,text FROM '+table+' WHERE '+condition+' ORDER BY ordinal LIMIT ? OFFSET ?',(*params,limit,start)).fetchall()
            failed_pages=([r[0] for r in db.execute('SELECT page FROM parse_failures WHERE path=? ORDER BY page',(key,))]
                          if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='parse_failures'").fetchone() else [])
        result=read_chunks(rows)
        return {'path':key,'sha256':row['sha256'],'status':status,'total_chunks':total,
                **({'revision_mode':mode} if mode else {}),**page_info,
                'page_count':row['page_count'],
                'page_out_of_range':bool(page is not None and row['page_count'] is not None and not 1<=page<=row['page_count']),
                'next_page':page+1 if page is not None and row['page_count'] is not None and 1<=page<row['page_count'] else None,
                'failed_pages':failed_pages,'warnings':warnings[:20],'warning_count':len(warnings),
                'chunks':result,'next_start':start+len(result) if start+len(result)<total else None}

    def search(self,query,path=None,offset=0,limit=10):
        if not query.strip():raise ValueError('请输入检索词。')
        limit=max(1,min(limit,30));offset=max(0,offset)
        with self.db() as db:
            conditions=[];params=[]
            if path is not None:
                _,key,_=self.current(path,db);conditions.append('c.path=?');params.append(key)
            where=' WHERE '+' AND '.join(conditions) if conditions else ''
            rows=db.execute('WITH pieces AS (SELECT c.*, m.size,m.mtime,'
                "LEAD(c.text,1,'') OVER(PARTITION BY c.path ORDER BY c.ordinal) AS tail "
                'FROM chunks c JOIN materials m ON m.path=c.path'+where+') '
                'SELECT * FROM pieces WHERE instr(text || tail,?) BETWEEN 1 AND length(text) ORDER BY path,ordinal',
                (*params,query))
            hits=[];matched=0
            for row in rows:
                try:source=self.safe(row['path']);info=source.stat()
                except (ValueError,OSError):continue
                if (row['size'],row['mtime'])!=(info.st_size,info.st_mtime_ns):continue
                if matched>=offset and len(hits)<=limit:
                    combined=row['text']+row['tail'];at=combined.find(query);left=max(0,at-120)
                    hits.append({'path':row['path'],'chunk':row['ordinal'],'page':row['page'],
                                 'location':row['location'],'excerpt':combined[left:left+600]})
                matched+=1
                if len(hits)>limit:break
        return {'query':query,'matches':hits[:limit],'next_offset':offset+limit if len(hits)>limit else None}
