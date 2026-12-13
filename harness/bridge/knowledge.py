"""Opt-in local document library; original files and citation versions are retained."""
import argparse
from datetime import datetime, timezone
import hashlib
from itertools import chain
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import os
from uuid import UUID

from store import MaterialStore, io_target
from schema_recovery import ensure_schema, open_db


def now():
    return datetime.now(timezone.utc).isoformat()


def chunk_digest(chunk):
    value=json.dumps([chunk['page'],chunk['location'],chunk['text']],ensure_ascii=False,separators=(',',':'))
    return hashlib.sha256(value.encode('utf-8')).hexdigest()[:16]


def citation_for(identifier, digest, chunk):
    return f"KB:{identifier}:{chunk['ordinal']}:{digest[:12]}:{chunk_digest(chunk)}"


class KnowledgeStore:
    def __init__(self, workspace, project=None):
        # None is reserved for direct local maintenance. All public carriers supply a scope.
        if project is not None and project != '*' and not re.fullmatch(r'[A-Za-z0-9_-]{1,160}', project):
            raise ValueError('知识库项目范围无效。')
        self.project = project
        self.workspace = Path(workspace)

        outer = MaterialStore(workspace)
        directory = outer.safe(outer.root / 'knowledge', internal=True, must_exist=False)
        directory.mkdir(exist_ok=True)
        self.store = MaterialStore(directory)
        with self.store.db() as db:
            documents = '''CREATE TABLE IF NOT EXISTS kb_documents(
                id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
                category TEXT NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'pending', error TEXT NOT NULL DEFAULT '',
                archived INTEGER NOT NULL DEFAULT 0)'''
            access = """CREATE TABLE IF NOT EXISTS kb_access(
                document_id TEXT NOT NULL, project TEXT NOT NULL, PRIMARY KEY(document_id, project))"""
            migrations = 'CREATE TABLE IF NOT EXISTS kb_migrations(name TEXT PRIMARY KEY)'
            ddl = (documents, access, migrations)
            legacy = os.environ.get('QX_KB_LEGACY_DB')
            # Probe the connection's optional FTS5 tokenizer without touching the live schema.
            try:
                db.execute("CREATE VIRTUAL TABLE temp.kb_probe USING fts5(text, tokenize='trigram')")
            except sqlite3.OperationalError as error:
                if not any(term in str(error) for term in ('no such module', 'no such tokenizer')):
                    raise
                self.fts = False
            else:
                db.execute('DROP TABLE temp.kb_probe')
                self.fts = True
                ddl += ("CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(text, tokenize='trigram')",
                       '''CREATE TRIGGER IF NOT EXISTS kb_chunks_insert AFTER INSERT ON chunks BEGIN
                           INSERT INTO kb_fts(rowid,text) VALUES(new.rowid,new.text); END''',
                       '''CREATE TRIGGER IF NOT EXISTS kb_chunks_delete AFTER DELETE ON chunks BEGIN
                           DELETE FROM kb_fts WHERE rowid=old.rowid; END''',
                       '''CREATE TRIGGER IF NOT EXISTS kb_chunks_update AFTER UPDATE ON chunks BEGIN
                           DELETE FROM kb_fts WHERE rowid=old.rowid;
                           INSERT INTO kb_fts(rowid,text) VALUES(new.rowid,new.text); END''',)

            def pending(connection, name):
                return not connection.execute('SELECT 1 FROM kb_migrations WHERE name=?', (name,)).fetchone()

            def missing(connection):
                return (self.fts and pending(connection,'fts-backfill-v1') or
                        legacy and Path(legacy).is_file() and pending(connection,'project-access-v1'))

            def backfill(connection):
                if self.fts:
                    connection.execute('''INSERT INTO kb_fts(rowid,text) SELECT c.rowid,c.text FROM chunks c
                        LEFT JOIN kb_fts f ON f.rowid=c.rowid WHERE f.rowid IS NULL''')
                    connection.execute("INSERT OR IGNORE INTO kb_migrations VALUES('fts-backfill-v1')")
                if legacy and Path(legacy).is_file() and pending(connection,'project-access-v1'):
                    with open_db(legacy, readonly=True) as source:
                        links = source.execute('SELECT r.document,r.project FROM resources r JOIN projects p ON p.id=r.project')
                        # Copy only existing explicit project associations for previously unscoped documents.
                        connection.execute('CREATE TEMP TABLE kb_existing AS SELECT id FROM kb_documents WHERE id NOT IN (SELECT document_id FROM kb_access)')
                        connection.executemany('INSERT OR IGNORE INTO kb_access SELECT document_id,project FROM (SELECT ? AS document_id,? AS project) WHERE document_id IN (SELECT id FROM kb_existing)',
                            ((doc, owner) for doc, owner in links if re.fullmatch(r'[A-Za-z0-9_-]{1,128}', owner)))
                    connection.execute("INSERT INTO kb_migrations VALUES('project-access-v1')")
            ensure_schema(db, self.store.db_path, 'kb_documents', ddl, backfill=(missing, backfill))

    def visible(self, document='d.id'):
        if self.project is None:
            return '1', []
        return f"{document} IN (SELECT document_id FROM kb_access WHERE project IN ('*',?))", [self.project]

    @staticmethod
    def _quality(db, identifier):
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='archive_qualities' AND type='table'").fetchone():
            return {}
        row = db.execute('SELECT metadata_json FROM archive_qualities WHERE document_id=?',(identifier,)).fetchone()
        if not row:
            return {}
        stored = json.loads(row[0])
        fields = ('type_candidates','title_conflict_candidate','contains_project_data','rights_status','allowed_use',
                  'legal_status','parse_state','review_state','limitations')
        coverage = stored.get('page_coverage')
        counts = {}
        if isinstance(coverage, dict):
            counts['page_coverage'] = {
                'total':coverage.get('total'), 'pages_with_text':coverage.get('pages_with_text'),
                'pages_seen_without_text':len(coverage['seen_without_text']) if isinstance(coverage.get('seen_without_text'),list) else None,
                'unparsed_pages':len(coverage['unparsed']) if coverage.get('total') is not None and isinstance(coverage.get('unparsed'),list) else None,
            }
        sheet = stored.get('spreadsheet')
        if isinstance(sheet, dict):
            counts['spreadsheet'] = {key:sheet.get(key) for key in
                ('indexed_formula_cells','indexed_formula_cells_with_cached_value','formulas_executed')}
        return {'source_quality':{**{k:stored[k] for k in fields if k in stored}, **counts,
                                  'markers':list(stored.get('markers',{}))[:20],
                                  'article_references':[{k:r[k] for k in ('law','article','ordinal','location','status') if k in r}
                                                        for r in stored.get('article_references',[])[:8]],
                                  'article_reference_count':len(stored.get('article_references',[])),
                                  'warning_count':len(stored.get('warnings',[])),
                                  'use_notice':'仅据材料类型和核验范围参考。草案和历史模板不能确认现行规则，其他项目资料不能证明本案事实。'}}

    def _document(self, db, document_id, *, allow_archived=False):
        visible, params = self.visible('id')
        row = db.execute('SELECT * FROM kb_documents WHERE id=? AND '+visible, [str(document_id), *params]).fetchone()
        if row is None:
            raise ValueError('未找到这份知识库资料。')
        if row['archived'] and not allow_archived:
            raise ValueError('这份资料已归档，不再用于检索或引用。')
        return row

    def _current(self, db, document):
        source, _, material = self.store.current(document['path'], db)
        if material['sha256'] != document['sha256']:
            raise ValueError('资料版本已变化，请重新上传为新版本。')
        return source, material

    def register(self, document_id, title, category='未分类'):
        identifier = str(UUID(document_id))
        title = str(title).strip()
        category = str(category).strip() or '未分类'
        if not title or len(title) > 240 or len(category) > 80:
            raise ValueError('资料名称须为 1–240 字，分类不超过 80 字。')
        with self.store.db() as db:
            if db.execute('SELECT 1 FROM kb_documents WHERE id=?',(identifier,)).fetchone():
                previous = self._document(db, identifier, allow_archived=True)
                # MaterialStore.register replaces a changed index. Reject a different
                # original before it can discard a previously cited document's chunks.
                self._check_source(self.store.safe(previous['path']), previous['sha256'])
        directory = self.store.safe(self.store.root / 'documents' / identifier, internal=True)
        files = [directory / p.name for p in io_target(directory).iterdir() if io_target(p).is_file()]
        if len(files) != 1:
            raise ValueError('上传文件不完整，请重新上传。')
        material = self.store.register(files[0])
        with self.store.db() as db:
            previous = db.execute('SELECT * FROM kb_documents WHERE id=?', (identifier,)).fetchone()
            if previous:
                self._document(db,identifier,allow_archived=True)
                if previous['sha256'] != material['sha256']:
                    raise ValueError('上传标识已存在，不能覆盖旧版本。')
                return dict(previous)
            visible, params = self.visible('id')
            duplicate = db.execute('SELECT id,title FROM kb_documents WHERE sha256=? AND archived=0 AND '+visible, [material['sha256'], *params]).fetchone()
            db.execute('INSERT INTO kb_documents(id,path,title,category,sha256,created_at) VALUES(?,?,?,?,?,?)',
                       (identifier, material['path'], title, category, material['sha256'], now()))
            if self.project is not None:
                db.execute('INSERT INTO kb_access VALUES(?,?)', (identifier, self.project))
        return {'id': identifier, 'title': title, 'state': 'pending',
                'duplicate_of': dict(duplicate) if duplicate else None}

    def list(self, offset=0, limit=50, archived=False):
        offset = max(0, int(offset)); limit = max(1, min(int(limit), 100))
        with self.store.db() as db:
            visible, params = self.visible()
            total = db.execute('SELECT count(*) FROM kb_documents d WHERE archived=? AND '+visible, [int(archived), *params]).fetchone()[0]
            rows = db.execute('''SELECT d.*,m.size AS bytes,m.page_count,m.warnings,
                (SELECT count(*) FROM chunks c WHERE c.path=d.path) AS chunks
                FROM kb_documents d JOIN materials m ON m.path=d.path WHERE d.archived=? AND '''+visible+'''
                ORDER BY d.created_at DESC,d.id LIMIT ? OFFSET ?''', (int(archived), *params, limit, offset)).fetchall()
        documents = [dict(row) for row in rows]
        for row in documents:
            row['warnings'] = json.loads(row['warnings'])
        return {'documents': documents, 'total': total, 'offset': offset,
                'next_offset': offset+len(rows) if offset+len(rows) < total else None,
                'search_mode': '全文检索' if self.fts else '原文匹配'}

    def set_state(self, document_id, state, error=''):
        if state not in {'pending','indexing','partial','ready','no_text','error'}:
            raise ValueError('无效的处理状态。')
        with self.store.db() as db:
            self._document(db, document_id, allow_archived=True)
            db.execute('UPDATE kb_documents SET state=?,error=? WHERE id=?', (state, str(error)[:500], document_id))

    def index(self, document_id):
        with self.store.db() as db:
            document = dict(self._document(db, document_id))
            self._current(db, document)
        self.set_state(document_id, 'indexing')
        try:
            page = 1
            attempted = set()
            while page is not None:
                attempted.add(page)
                with self.store.db() as db:
                    self._document(db, document_id)
                request = {'workspace': str(self.store.root), 'path': document['path'], 'start_page': page, 'page_count': 20}
                process = subprocess.run([sys.executable, str(Path(__file__).with_name('reader.py'))],
                    input=json.dumps(request), capture_output=True, text=True, encoding='utf-8',
                    timeout=600, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                    env={**os.environ, 'PYTHONIOENCODING': 'utf-8'})
                if process.returncode:
                    raise ValueError('文档解析未完成，原件已保留，可稍后重新解析。')
                try:
                    result = json.loads(process.stdout.strip().splitlines()[-1])
                except (ValueError, IndexError):
                    raise ValueError('文档解析返回异常，原件已保留。') from None
                if not result.get('ok'):
                    raise ValueError(result.get('error', '解析失败'))
                result = result['result']
                page = result.get('next_page')
                if page in attempted:
                    # A failed page is intentionally retryable on a later explicit indexing request.
                    result['status'] = 'partial'
                    following = max(attempted) + request['page_count']
                    if following <= (result.get('total_pages') or 0):
                        page = following
                    else:
                        break
            self.set_state(document_id, result['status'])
            return {'id': document_id, **result}
        except Exception as error:
            message = str(error) if isinstance(error, ValueError) else '解析中断或超时，原件已保留，请稍后重试。'
            self.set_state(document_id, 'error', message)
            raise ValueError(message) from None

    def search(self, query, category='', offset=0, limit=12):
        query = str(query).strip()
        if not query or len(query) > 300:
            raise ValueError('请输入 1–300 字的检索词；多个关键词用空格分隔。')
        terms = list(dict.fromkeys(query.split()))[:12]
        offset = max(0, int(offset)); limit = max(1, min(int(limit), 30))
        visible, params = self.visible()
        filters = [visible, "d.archived=0", "d.state IN ('ready','partial')"]
        if category:
            filters.append('d.category=?'); params.append(category)
        base = ' FROM chunks c JOIN kb_documents d ON d.path=c.path JOIN materials m ON m.path=c.path '
        if self.fts and all(len(term) >= 3 for term in terms):
            match = ' OR '.join('"'+term.replace('"','""')+'"' for term in terms)
            base += ' JOIN kb_fts ON kb_fts.rowid=c.rowid '
            filters.append('kb_fts MATCH ?'); params.append(match)
            ordering = 'bm25(kb_fts),d.created_at DESC,d.id,c.ordinal'
        else:
            filters.append('('+' OR '.join('instr(lower(c.text),lower(?))>0' for _ in terms)+')')
            params.extend(terms)
            ordering = 'd.created_at DESC,d.id,c.ordinal'
        with self.store.db() as db:
            rows = db.execute('SELECT c.*,d.id,d.title,d.sha256,d.category,d.created_at,m.size,m.mtime'+base+
                ' WHERE '+' AND '.join(filters)+' ORDER BY '+ordering, params)
            # Inspect only short edges for terms split at the reader's chunk boundary.
            boundary = db.execute('''WITH edges AS (
                SELECT c.path,c.ordinal,substr(c.text,-299) AS tail,
                    lead(c.ordinal) OVER w AS next_ordinal,lead(c.page) OVER w AS next_page,
                    lead(substr(c.text,1,299)) OVER w AS head
                FROM chunks c JOIN kb_documents d ON d.path=c.path
                WHERE '''+visible+''' AND d.archived=0 AND d.state IN ('ready','partial')
                WINDOW w AS (PARTITION BY c.path ORDER BY c.ordinal))
                SELECT c.*,d.id,d.title,d.sha256,d.category,d.created_at,e.next_ordinal,
                    e.tail || e.head AS boundary_text,length(e.tail) AS boundary_position
                FROM edges e JOIN chunks c ON c.path=e.path AND c.ordinal=e.ordinal
                JOIN kb_documents d ON d.path=c.path
                WHERE e.head IS NOT NULL AND (e.next_page IS c.page OR e.next_page=c.page+1)
                AND (?='' OR d.category=?) AND ('''+
                ' OR '.join('instr(lower(e.tail || e.head),lower(?))>0' for _ in terms)+
                ') ORDER BY d.created_at DESC,d.id,c.ordinal', [*self.visible()[1],category,category,*terms])
            matches=[]; skipped=set();seen=set();verified=set()
            for record in chain(rows,boundary):
                row=dict(record)
                key=(row['id'],row['ordinal'])
                if key in seen or row['id'] in skipped:continue
                value=row.get('boundary_text',row['text']); lower=value.lower()
                positions=[lower.find(term.lower()) for term in terms if term.lower() in lower]
                if 'boundary_text' in row:
                    edge=row['boundary_position']
                    if not any(0<=lower.find(term.lower())<edge<lower.find(term.lower())+len(term) for term in terms):continue
                # A synced replacement can preserve both size and mtime. Check each
                # source once per query, even if several hits come from that file.
                if row['id'] not in verified:
                    try:
                        self._verify_bytes(db, row)
                    except (ValueError, OSError):
                        skipped.add(row['id']); continue
                    verified.add(row['id'])
                seen.add(key)
                if offset:
                    offset -= 1; continue
                left=max(0,min(positions,default=0)-100)
                reference=citation_for(row['id'],row['sha256'],row)
                citations=[{'citation':reference,'page':row['page'],'location':row['location']}]
                if 'boundary_text' in row:
                    following=db.execute('SELECT * FROM chunks WHERE path=? AND ordinal=?',(row['path'],row['next_ordinal'])).fetchone()
                    citations.append({'citation':citation_for(row['id'],row['sha256'],following),
                        'page':following['page'],'location':following['location']})
                matches.append({'document_id': row['id'], 'title': row['title'], 'category': row['category'],
                    'access_project':'*' if db.execute("SELECT 1 FROM kb_access WHERE document_id=? AND project='*'",(row['id'],)).fetchone() else self.project,
                    **self._quality(db,row['id']), 'citation': reference, 'citations':citations, 'sha256': row['sha256'], 'chunk': row['ordinal'],
                    'page': row['page'], 'location': row['location'], 'excerpt': value[left:left+650]})
                if len(matches)>limit:break
        return {'query':query,'matches':matches[:limit],'has_more':len(matches)>limit,
                'skipped_changed_documents':len(skipped),'notice':'结果为已上传资料的原文片段，不代表现行法律或本案事实。跨段命中请核对两处引用。'}

    def read(self, document_id, start=0, limit=4):
        with self.store.db() as db:
            document = self._document(db, document_id)
            self._current(db, document)
        result = self.store.read(document['path'], int(start), int(limit))
        with self.store.db() as db:
            saved = self._document(db, document_id)
            self._verify_bytes(db, saved)
            for chunk in result['chunks']:
                chunk['citation'] = citation_for(document_id, saved['sha256'], chunk)
                chunk['receipt'] = self._receipt(db, saved, chunk)
            quality = self._quality(db, document_id)
        return {'document_id':document_id,'title':document['title'],**quality,**result}

    def _verify_bytes(self, db, document):
        source, _ = self._current(db, document)
        self._check_source(source, document['sha256'])

    @staticmethod
    def _check_source(source, expected):
        with io_target(source).open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                raise ValueError('原件发生变化，不能引用旧索引。')

    def _receipt(self, db, document, chunk):
        shared = db.execute("SELECT 1 FROM kb_access WHERE document_id=? AND project='*'", (document['id'],)).fetchone()
        fields = {'kind':'kb', 'version':1, 'citation':citation_for(document['id'], document['sha256'], chunk),
                  'sha256':document['sha256'], 'title':document['title'], 'category':document['category'],
                  'project':'*' if shared else self.project, 'text_sha256':hashlib.sha256(chunk['text'].encode()).hexdigest(),
                  'ordinal':chunk['ordinal'], 'page':chunk['page'], 'location':chunk['location'], **self._quality(db,document['id'])}
        return {**fields, 'snapshot_sha256':self._snapshot_digest(fields)}

    @staticmethod
    def _snapshot_digest(fields):
        return hashlib.sha256(json.dumps(fields, ensure_ascii=False, sort_keys=True, separators=(',',':')).encode()).hexdigest()

    def _row_preview(self, document, chunk, requested):
        if not requested or ':layout:' not in (chunk['location'] or ''):
            return {}
        from material_scan import row_preview
        path = self.store.safe(document['path'])
        with io_target(path).open('rb') as original:
            if hashlib.file_digest(original, 'sha256').hexdigest() != document['sha256']:
                raise ValueError('原件发生变化，不能展示历史页图。')
            original.seek(0)
            view = row_preview(original, chunk['location'], chunk['page'])
        if view is None:
            return {}
        self._check_source(path, document['sha256'])
        if not self.check_access([document['id']]):
            raise ValueError('该资料已移出当前工作范围。')
        return {'row_preview':view}

    def history(self, receipt, text, preview=False):
        if not isinstance(receipt, dict) or receipt.get('kind') != 'kb' or receipt.get('version') != 1 or not isinstance(text, str):
            raise ValueError('缺少固定版本读取收据。')
        fields = {k:v for k,v in receipt.items() if k != 'snapshot_sha256'}
        if self._snapshot_digest(fields) != receipt.get('snapshot_sha256') or hashlib.sha256(text.encode()).hexdigest() != receipt.get('text_sha256'):
            raise ValueError('已保存读取收据或原文片段损坏。')
        if self.project is not None and receipt['project'] not in ('*', self.project):
            raise ValueError('该回答的资料超出当前项目范围。')
        match = re.fullmatch(r'KB:([0-9a-f-]{36}):[0-9]+:[0-9a-f]{12}:[0-9a-f]{16}', receipt['citation'])
        if not match:
            raise ValueError('历史引用无效。')
        with self.store.db() as db:
            document = self._document(db, match[1], allow_archived=True)
            self._check_source(self.store.safe(document['path']), receipt['sha256'])
            chunk = {k:receipt[k] for k in ('ordinal','page','location')}
            chunk['text'] = text
            if document['sha256'] != receipt['sha256'] or citation_for(document['id'], document['sha256'], chunk) != receipt['citation']:
                raise ValueError('历史资料版本或定位不一致。')
        return {'citation':receipt['citation'], 'document_id':document['id'], 'title':receipt['title'],
                'sha256':receipt['sha256'], 'historical':True, 'archived':bool(document['archived']),
                **({'source_quality':receipt['source_quality']} if 'source_quality' in receipt else {}), **chunk,
                **self._row_preview(document, chunk, preview)}

    def citation(self, reference, preview=False):
        match = re.fullmatch(r'KB:([0-9a-f-]{36}):(\d+):([0-9a-f]{12})(?::([0-9a-f]{16}))?', reference)
        if not match:raise ValueError('引用编号无效，请从检索结果复制。')
        identifier, ordinal, digest, parsed_digest = match.groups()
        with self.store.db() as db:
            document = self._document(db, identifier)
            self._verify_bytes(db, document)
            if document['sha256'][:12] != digest:
                raise ValueError('引用与资料版本不一致。')
            chunk = db.execute('SELECT * FROM chunks WHERE path=? AND ordinal=?', (document['path'],int(ordinal))).fetchone()
            if chunk is None:raise ValueError('引用片段不存在。')
            if parsed_digest and parsed_digest!=chunk_digest(chunk):
                raise ValueError('引用片段的解析内容已变化，请重新检索并核对原件。')
            receipt = self._receipt(db, document, chunk) if parsed_digest else None
        return {'receipt':receipt, 'citation': reference, 'document_id': identifier, 'title': document['title'],
                'sha256':document['sha256'], 'legacy_reference':parsed_digest is None,
                'notice':'旧引用未包含解析版本校验，请对照原件。' if parsed_digest is None else '', **dict(chunk),
                **self._row_preview(document, chunk, preview and receipt is not None)}

    def adopt_library(self, previous, documents):
        if self.project in (None,'*') or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',previous):
            raise ValueError('只有当前工作创建案件时才可承接原工作资料。')
        with self.store.db() as db:
            # Duplicate grants only for explicitly linked resources already owned by the one-task project.
            db.executemany('INSERT OR IGNORE INTO kb_access SELECT document_id,? FROM kb_access WHERE project=? AND document_id=?',
                           [(self.project,previous,doc) for doc in documents])
        return {'project':self.project}

    def check_access(self, documents):
        visible, params = self.visible()
        with self.store.db() as db:
            requested = set(documents)
            identifiers = list(requested)
            for start in range(0, len(identifiers), 400):
                batch = identifiers[start:start + 400]
                marks = ','.join('?' for _ in batch)
                rows = db.execute(f'SELECT d.id FROM kb_documents d WHERE {visible} AND d.id IN ({marks})', [*params, *batch])
                requested.difference_update(row[0] for row in rows)
        return not requested

    def _scope_fingerprint(self, db):
        # A shared grant may be revoked while the same document is still accessible
        # through this project. A pending ZIP must not retain the broader grant.
        query = 'SELECT d.id,a.project FROM kb_documents d LEFT JOIN kb_access a ON d.id=a.document_id'
        params = []
        if self.project is not None:
            query += " WHERE a.project IN ('*',?)"
            params.append(self.project)
        digest = hashlib.sha256()
        for row in db.execute(query + ' ORDER BY d.id,a.project', params):
            digest.update(json.dumps(tuple(row)).encode())
        return digest.hexdigest()

    def scope_fingerprint(self):
        with self.store.db() as db:
            return self._scope_fingerprint(db)

    def source(self, document_id):
        with self.store.db() as db:
            document = self._document(db, document_id, allow_archived=True)
            source, _ = self._current(db, document)
            self._verify_bytes(db, document)
            return {'path':str(source), 'title':source.name}

    def archive(self, document_id, archived=True):
        with self.store.db() as db:
            self._document(db, document_id, allow_archived=True)
            db.execute('UPDATE kb_documents SET archived=? WHERE id=?', (int(bool(archived)), document_id))
        return {'id':document_id,'archived':bool(archived),'original_preserved':True}

    def backup(self, destination):
        from knowledge_transfer import export_backup
        target = self.store.safe(destination, internal=True, must_exist=False)
        if target.parent != self.store.internal / 'transfers':
            raise ValueError('备份暂存路径无效。')
        return export_backup(self, target)

    def restore(self, archive):
        from knowledge_transfer import restore_backup
        source = self.store.safe(archive, internal=True)
        if source.parent != self.store.internal / 'transfers':
            raise ValueError('恢复暂存路径无效。')
        return restore_backup(self, source)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--workspace', required=True)
    args = parser.parse_args()
    try:
        request=json.loads(sys.stdin.read())
        allowed={'register','list','index','search','read','citation','source','archive','set_state','backup','restore','history','law_history','scope_fingerprint','case_export_targets','adopt_library','check_access'}
        if request.get('action') not in allowed:raise ValueError('不支持的知识库操作。')
        if request['action'] == 'case_export_targets':
            from business_store import CaseStore
            from case_export_evidence import selected_notes, needs_evidence
            inputs=request['args']
            if not inputs.get('case_id') or inputs.get('case_id') != request.get('project'):
                raise ValueError('导出案件与当前会话范围不符。')
            page=CaseStore(MaterialStore(args.workspace)).export_snapshot(inputs['case_id'])
            notes=selected_notes(page,inputs.get('audience','internal'),inputs.get('note_ids'))
            result=[{key:n[key] for key in ('id','content','content_sha256')} for n in notes if needs_evidence(n)]
        elif request['action'] == 'law_history':
            from legal_library_adapter import configured_root, read_history
            result = read_history(configured_root(args.workspace), request['args']['receipt'])
        else:
            project = request.get('project', '*')
            if not isinstance(project, str):
                raise ValueError('知识库项目范围无效。')
            result=getattr(KnowledgeStore(args.workspace, project=project),request['action'])(**request.get('args',{}))
        print(json.dumps({'ok':True,'result':result},ensure_ascii=False))
    except Exception as error:
        message=str(error) if isinstance(error,ValueError) else '知识库操作未完成，请检查文件和磁盘权限。'
        print(json.dumps({'ok':False,'error':message},ensure_ascii=False))
