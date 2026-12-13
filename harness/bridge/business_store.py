"""Explicit case membership and append-only notes over the existing material database."""
from datetime import datetime, timezone
import hashlib
import json
from uuid import uuid4
from grounded_extraction import check_claim, contract_quote_spans, native_line_origin, resolve_quote_ref, whole_contract_number
from store import MaterialStore, REVISION_MODES, check_revision_mode, read_chunks, unpaged_read_info
from schema_recovery import ensure_schema


def stamp():
    return datetime.now(timezone.utc).isoformat()


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def window(offset, limit, maximum=100):
    return max(0, int(offset)), max(1, min(int(limit), maximum))


class CaseStore(MaterialStore):
    def __init__(self, workspace):
        supplied = workspace if isinstance(workspace, MaterialStore) else None
        super().__init__(supplied.root if supplied is not None else workspace)
        self.store = supplied if supplied is not None else MaterialStore(self.root)
        with self.db() as db:
            ensure_schema(db, self.db_path, 'legal_cases', '''
                CREATE TABLE IF NOT EXISTS legal_cases(
                    id TEXT PRIMARY KEY,title TEXT NOT NULL,our_role TEXT NOT NULL,
                    created_at TEXT NOT NULL,request_id TEXT UNIQUE);
                CREATE TABLE IF NOT EXISTS legal_material_links(
                    link_id TEXT PRIMARY KEY,case_id TEXT NOT NULL,path TEXT NOT NULL,
                    version INTEGER NOT NULL,sha256 TEXT NOT NULL,bytes INTEGER NOT NULL,
                    mtime INTEGER NOT NULL,linked_at TEXT NOT NULL,UNIQUE(case_id,path,version));
                CREATE TABLE IF NOT EXISTS legal_notes(
                    id TEXT PRIMARY KEY,case_id TEXT NOT NULL,kind TEXT NOT NULL,content TEXT NOT NULL,
                    source TEXT NOT NULL,supersedes TEXT NOT NULL,citations TEXT NOT NULL,
                    warnings TEXT NOT NULL,verification TEXT NOT NULL,created_at TEXT NOT NULL,
                    request_id TEXT,request_json TEXT NOT NULL,UNIQUE(case_id,request_id));
                CREATE INDEX IF NOT EXISTS legal_note_case ON legal_notes(case_id,created_at);
                CREATE INDEX IF NOT EXISTS legal_note_correction ON legal_notes(supersedes);
                CREATE TABLE IF NOT EXISTS legal_receptions(
                    id TEXT PRIMARY KEY,case_id TEXT NOT NULL,client_note_id TEXT NOT NULL,
                    internal_note_id TEXT NOT NULL,request_id TEXT,request_json TEXT NOT NULL,
                    UNIQUE(case_id,request_id));
                CREATE TABLE IF NOT EXISTS legal_material_snapshots(
                    link_id TEXT PRIMARY KEY,status TEXT NOT NULL,warnings TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS legal_material_chunks(
                    link_id TEXT NOT NULL,ordinal INTEGER NOT NULL,page INTEGER,
                    location TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(link_id,ordinal));
                CREATE TABLE IF NOT EXISTS legal_read_receipts(
                    link_id TEXT NOT NULL,ordinal INTEGER NOT NULL,read_id TEXT NOT NULL UNIQUE,
                    PRIMARY KEY(link_id,ordinal));
                CREATE TABLE IF NOT EXISTS legal_word_read_receipts(
                    link_id TEXT NOT NULL,view_id INTEGER NOT NULL,ordinal INTEGER NOT NULL,read_id TEXT NOT NULL UNIQUE,
                    PRIMARY KEY(link_id,view_id,ordinal));
                CREATE VIEW IF NOT EXISTS legal_read_sources AS
                    SELECT r.link_id,r.read_id,c.ordinal,c.location,c.page,c.text,NULL AS revision_mode,NULL AS warnings
                    FROM legal_read_receipts r JOIN legal_material_chunks c USING(link_id,ordinal)
                    UNION ALL
                    SELECT r.link_id,r.read_id,c.ordinal,c.location,c.page,c.text,l.revision_mode,v.warnings
                    FROM legal_word_read_receipts r JOIN legal_word_links l USING(link_id,view_id)
                    JOIN word_revision_chunks c USING(view_id,ordinal) JOIN word_revision_views v ON v.id=l.view_id;
            ''')

    @staticmethod
    def _case(db, case_id):
        row = db.execute('SELECT * FROM legal_cases WHERE id=?', (case_id,)).fetchone()
        if row is None:
            raise ValueError('案件不存在，请使用明确的案件编号。')
        return dict(row)

    def create(self, title, our_role='', request_id=''):
        if not isinstance(title, str) or not title.strip():
            raise ValueError('请填写案件名称。')
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if request_id:
                old = db.execute('SELECT * FROM legal_cases WHERE request_id=?', (request_id,)).fetchone()
                if old:
                    if (old['title'], old['our_role']) != (title, our_role):
                        raise ValueError('同一请求编号不能创建不同案件。')
                    return dict(old)
            identifier = str(uuid4())
            db.execute('INSERT INTO legal_cases VALUES(?,?,?,?,?)',
                       (identifier, title, our_role, stamp(), request_id or None))
            return self._case(db, identifier)

    def list(self, query='', offset=0, limit=20, *, case_id=None):
        offset, limit = window(offset, limit)
        with self.db() as db:
            filters, args = [], []
            if case_id is not None:
                filters.append('id=?')
                args.append(case_id)
            if query:
                filters.append('instr(title,?)>0')
                args.append(query)
            where = ' WHERE ' + ' AND '.join(filters) if filters else ''
            total = db.execute('SELECT COUNT(*) FROM legal_cases'+where, args).fetchone()[0]
            rows = db.execute('SELECT * FROM legal_cases'+where+' ORDER BY created_at,id LIMIT ? OFFSET ?', (*args, limit, offset))
            return {'cases': [dict(r) for r in rows], 'total': total,
                    'next_offset': offset+limit if offset+limit < total else None}

    def link_materials(self, case_id, paths):
        with self.db() as db:
            self._case(db, case_id)
        # Registration streams the original hash; no files are copied or rewritten.
        registered = [self.store.register(path) for path in dict.fromkeys(paths)]
        linked = []
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            self._case(db, case_id)
            for material in registered:
                _, _, current = self.store.current(material['path'], db)
                if current['sha256'] != material['sha256']:
                    raise ValueError('关联期间材料版本已更新，请重新关联。')
                old = db.execute('SELECT * FROM legal_material_links WHERE case_id=? AND path=? ORDER BY version DESC LIMIT 1',
                                 (case_id, material['path'])).fetchone()
                if old and old['sha256'] == material['sha256']:
                    self._capture_material(db, old)
                    linked.append(dict(old));continue
                row = {'link_id': str(uuid4()), 'case_id': case_id, 'path': material['path'],
                       'version': old['version']+1 if old else 1, 'sha256': material['sha256'],
                       'bytes': material['size'], 'mtime': material['mtime'], 'linked_at': stamp()}
                db.execute('INSERT INTO legal_material_links VALUES(:link_id,:case_id,:path,:version,:sha256,:bytes,:mtime,:linked_at)', row)
                self._capture_material(db, row)
                linked.append(row)
        return {'case_id': case_id, 'materials': linked}

    def _linked(self, db, case_id, path, version=None):
        self._case(db, case_id)
        key = self.safe(path, must_exist=False).relative_to(self.root).as_posix()
        condition = '' if version is None else ' AND version=?'
        args = (case_id, key) if version is None else (case_id, key, version)
        row = db.execute('SELECT * FROM legal_material_links WHERE case_id=? AND path=?'+condition+' ORDER BY version DESC LIMIT 1', args).fetchone()
        if row is None:
            raise ValueError('该材料尚未关联此案件，请先明确关联；不能读取或引用其他案件材料。')
        return dict(row)

    def _material_status(self, row):
        value = dict(row);value.update(changed=False, missing=False, current_sha256=None, warnings=[])
        try:
            source = self.safe(row['path'])
            before = source.stat()
            with source.open('rb') as stream:
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            after = source.stat()
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                value['changed'] = True;value['warnings'].append('文件正在变化，请保存完成后重新读取。')
            value['current_sha256'] = digest
            if digest != row['sha256']:
                value['changed'] = True;value['warnings'].append('原文件已变化；旧关联和笔记保留，请重新关联当前版本后解析。')
        except (OSError, ValueError):
            value['missing'] = True;value['warnings'].append('原文件已丢失或当前路径不可读取；历史关联仍保留。')
        return value

    def _materials(self, db, case_id, include_history=False):
        self._case(db, case_id)
        condition = '' if include_history else ' AND version=(SELECT MAX(b.version) FROM legal_material_links b WHERE b.case_id=a.case_id AND b.path=a.path)'
        rows = db.execute('SELECT * FROM legal_material_links a WHERE case_id=?'+condition+' ORDER BY path,version', (case_id,)).fetchall()
        return [self._material_status(row) for row in rows]

    def materials(self, case_id, include_history=False):
        with self.db() as db:
            return self._materials(db, case_id, include_history)

    @staticmethod
    def _citation_link(db, latest, citation):
        pins = {key: citation[key] for key in ('version', 'link_id', 'sha256') if key in citation}
        if any(type(value) is not type(latest[key]) for key, value in pins.items()):
            return None
        if all(value == latest[key] for key, value in pins.items()):
            return latest
        if 'version' in pins and not 1 <= pins['version'] < 2**63:
            return None
        # Only the three identity columns above may enter the query.
        conditions = ' AND '.join(key + '=?' for key in pins)
        return db.execute('SELECT * FROM legal_material_links WHERE case_id=? AND path=? AND '
                          + conditions + ' ORDER BY version DESC LIMIT 1',
                          (latest['case_id'], latest['path'], *pins.values())).fetchone()

    def _citations(self, db, case_id, citations, *, archive=False, contract_review=False):
        self._case(db, case_id)
        results, warnings = [], []
        archived_links = set()
        if citations is not None and not isinstance(citations, (list, tuple)):
            citations = [citations]
        for index, citation in enumerate(citations or [], 1):
            if not isinstance(citation, dict):
                results.append({'provided': citation, 'status': 'unverified'})
                warnings.append(f'引文{index}缺少来源位置，已保留待核。');continue
            if citation.get('case_id', case_id) != case_id:
                raise ValueError('引文不能引用其他案件编号。')
            item = dict(citation);issues = []
            item.pop('verified_clause', None)
            if contract_review and 'quote_ref' in item:
                ref = resolve_quote_ref(db, case_id, item['quote_ref'])
                if (not ref or item.get('exact_quote',ref['quote']) != ref['quote']
                        or any(key in item and (type(item[key]) is not type(value) or item[key] != value)
                               for key, value in ref.items())):
                    item['status'] = 'unverified'
                    results.append(item)
                    warnings.append(f'引文{index}的短引用与本案原文或指定位置不符，已保留待核。')
                    continue
                item.update(ref)
            # Persist only coordinates from the parser. Submitted coordinates constrain the match.
            location = item.pop('location', None)
            page = item.pop('page', None)
            if not isinstance(item.get('path'), str) or not item['path'].strip():
                item['status'] = 'unverified';results.append(item)
                warnings.append(f'引文{index}缺少材料路径，已保留待核。');continue
            latest = self._linked(db, case_id, item['path'])
            link = self._citation_link(db, latest, item)
            if link is None:
                item['status'] = 'unverified'
                results.append(item)
                warnings.append(f'引文{index}：指定来源标识与已关联材料版本不符，正文已保留待核。')
                continue
            current = self._material_status(link)
            item.update(path=link['path'], link_id=link['link_id'], version=link['version'], sha256=link['sha256'])
            if link['link_id'] != latest['link_id'] or current['changed'] or current['missing']:
                issues.append('来源版本已变化或不可读取')
            receipt = None
            if contract_review and 'read_id' in item:
                if isinstance(item['read_id'], str) and item['read_id']:
                    receipt = db.execute('''SELECT ordinal,page,location,text,revision_mode FROM legal_read_sources
                                            WHERE link_id=? AND read_id=?''', (link['link_id'], item['read_id'])).fetchone()
                if receipt is None:
                    issues.append('读取回执与本案已关联的材料版本不符')
                elif 'ordinal' in item and (type(item['ordinal']) is not int or item['ordinal'] != receipt['ordinal']):
                    issues.append('片段号与读取回执不符')
                elif item.get('revision_mode') is None and receipt['revision_mode'] is None:
                    item.pop('revision_mode', None)
            material = db.execute('SELECT * FROM materials WHERE path=?', (link['path'],)).fetchone()
            mode = item.get('revision_mode')
            explicit_mode = 'revision_mode' in item
            if explicit_mode and mode not in REVISION_MODES:
                issues.append('指定的修订视图无效')
            if not material or material['sha256'] != link['sha256']:
                issues.append('该版本尚未解析')
            table, condition, args = 'chunks', 'path=?', (link['path'],)
            named = False
            if not issues:
                selector = 'link_id=?' + (' AND revision_mode=?' if explicit_mode else '')
                pins = (link['link_id'], mode) if explicit_mode else (link['link_id'],)
                if not contract_review:
                    selector += ''' AND revision_mode=(SELECT revision_mode FROM word_revision_views
                                    WHERE path=? AND sha256=? AND registered=1 AND selected=1)'''
                    pins += (link['path'], link['sha256'])
                named = db.execute('SELECT 1 FROM legal_word_links WHERE '+selector+' LIMIT 1', pins).fetchone() is not None
                if receipt is not None and receipt['revision_mode'] is None and not explicit_mode:
                    named = False
                if named:
                    table, condition, args = 'legal_word_revision_chunks', selector, pins
                    if not contract_review:
                        # Specialized tools read surrounding context from live chunks in this transaction.
                        condition += ''' AND EXISTS (SELECT 1 FROM chunks c WHERE c.path=?
                            AND c.ordinal=legal_word_revision_chunks.ordinal AND c.page IS legal_word_revision_chunks.page
                            AND c.location=legal_word_revision_chunks.location AND c.text=legal_word_revision_chunks.text)'''
                        args += (link['path'],)
                elif explicit_mode:
                    issues.append('该版本尚无指定修订视图的解析文字' if contract_review else '指定修订视图与当前可读片段不符')
                elif material['status'] not in ('ready', 'partial'):
                    issues.append('该版本尚未解析')
            quote = item.get('quote', item.get('exact_quote'))
            ordinal = item.get('chunk', receipt['ordinal'] if receipt is not None else None)
            pdf = link['path'].lower().endswith('.pdf')
            if issues or not isinstance(quote, str) or not quote or (ordinal is not None and
                    (type(ordinal) is not int or not 0 <= ordinal < 2**63)):
                rows = ()
            else:
                if ordinal is not None:
                    condition += ' AND ordinal=?'
                    args += (ordinal,)
                mode_column = ',revision_mode' if named else ''
                if contract_review and type(page) is int and 0 <= page < 2**63:
                    condition += ' AND page=?'
                    args += (page,)
                if not contract_review or 'start' in item or 'end' in item:
                    condition += ' AND instr(text,?)>0'
                    args += (quote,)
                rows = db.execute('SELECT ordinal,text,location,page'+mode_column+' FROM '+table+' WHERE '+condition, args)
            matches = []
            for chunk in rows:
                if receipt is not None and ((chunk['revision_mode'] if named else None) != receipt['revision_mode']
                        or any(chunk[key] != receipt[key] for key in ('ordinal', 'page', 'location', 'text'))):
                    continue
                if location is not None and location != chunk['location']:
                    continue
                if page is not None and (type(page) is not int or page != chunk['page']):
                    continue
                text = chunk['text']
                span = None
                if 'start' in item or 'end' in item:
                    start, end = item.get('start'), item.get('end')
                    if not (type(start) is int and type(end) is int and 0 <= start < end <= len(text) and text[start:end] == quote):
                        continue
                elif contract_review:
                    origin = native_line_origin(db, link['path'], chunk) if pdf and '[P' in quote else None
                    spans = contract_quote_spans(text, quote, pdf=pdf, native_origin=origin,
                                                 numbered=link['path'].lower().endswith('.txt'))
                    span = next(spans, None)
                    if span is None:
                        continue
                    if next(spans, None) is not None:
                        issues.append('同一片段有多处相同的短引，请补足上下文或提供读回的起止位置')
                        break
                matches.append((chunk, span))
                if len(matches) == 2:
                    break
            if len(matches) == 1 and not issues:
                match, span = matches[0]
                if contract_review and isinstance(item.get('claim'), str):
                    if span:
                        start, end = span
                    else:
                        start = item.get('start', match['text'].find(quote))
                        end = start + len(quote)
                    if not whole_contract_number(match['text'], start, end):
                        issues.append('短引截断了原文数值、正负号或百分比单位，请引用完整数值')
                if archive and not named and link['link_id'] not in archived_links:
                    self._capture_material(db, link)
                    archived_links.add(link['link_id'])
                snapshot = None
                if named:
                    item['revision_mode'] = match['revision_mode']
                else:
                    snapshot = db.execute('''SELECT s.status,c.ordinal,c.location,c.page,c.text FROM legal_material_snapshots s
                                             LEFT JOIN legal_material_chunks c ON c.link_id=s.link_id AND c.ordinal=?
                                             WHERE s.link_id=?''', (match['ordinal'], link['link_id'])).fetchone()
                # A reparse can expose different text at the same ordinal (for example, Word revisions).
                if (snapshot and (snapshot['ordinal'] is not None or snapshot['status'] == 'ready')
                        and any(snapshot[key] != match[key] for key in ('ordinal', 'location', 'page', 'text'))):
                    issues.append('当前解析文字与该版本保存的原文片段不一致，请核对修订视图和已归档原文')
                else:
                    item.update(chunk=match['ordinal'], location=match['location'], page=match['page'])
                    if span and not issues:
                        start, end = span
                        item.update(start=start, end=end, quote=match['text'][start:end])
                        if 'exact_quote' in item:
                            item['exact_quote'] = item['quote']
            elif matches and not issues and named and contract_review and not explicit_mode:
                issues.append('逐字引文匹配多个片段或修订视图，请按读取回执指定 revision_mode 和片段号')
            elif matches and not issues:
                issues.append('逐字引文出现在多个片段，请指定片段号')
            elif not issues:
                issues.append('逐字引文或片段位置与读取回执不符' if receipt is not None else '逐字引文或片段位置未匹配')
            item['status'] = 'unverified' if issues else 'matched'
            results.append(item)
            warnings.extend(f'引文{index}：{reason}，正文已保留待核。' for reason in issues)
        if contract_review:
            for index, item in enumerate(results, 1):
                # Use the archived source match, never the caller's assessment.
                item.pop('claim_check', None)
                if 'claim' not in item:
                    continue
                claim = item['claim']
                if not isinstance(claim, str) or not claim.strip() or len(claim) > 2000:
                    warnings.append(f'引文{index}的结论需用1至2000字单列，已保留原始内容。')
                    continue
                quote = item.get('quote', item.get('exact_quote'))
                check = check_claim(claim, quote, item['status'])
                item['claim_check'] = check
                if check['status'] == 'needs_review':
                    missing = '、'.join(check['missing_literals'])
                    detail = f'本段引文未含结论中的数值或单位 {missing}' if missing else '请对照引文复核结论的主体、条件和例外'
                    warnings.append(f'引文{index}已定位，{detail}。')
        return results, warnings

    def validate_citations(self, case_id, citations):
        with self.db() as db:
            db.execute('BEGIN')
            values, warnings = self._citations(db, case_id, citations)
            return {'citations': values, 'warnings': warnings}

    @staticmethod
    def archived_citation(db, case_id, ref):
        """Return only the original archived chunk, never the current file at the same path."""
        if ref.get('status') != 'matched' or ref.get('case_id', case_id) != case_id:
            return
        mode = ref.get('revision_mode')
        if 'read_id' in ref:
            table, condition, args = 'legal_read_sources', ' AND read_id=? AND revision_mode IS ?', (ref['read_id'], mode)
        elif mode:
            table, condition, args = 'legal_word_revision_chunks', ' AND revision_mode=?', (mode,)
        else:
            table, condition, args = 'legal_material_chunks', '', ()
        row = db.execute(f'''SELECT c.text,c.location,c.page FROM {table} c JOIN legal_material_links l USING(link_id)
                             WHERE l.case_id=? AND l.link_id=? AND l.path=? AND l.sha256=? AND l.version=?
                             AND c.ordinal=? {condition}''', (case_id, ref.get('link_id'), ref.get('path'),
                             ref.get('sha256'), ref.get('version'), ref.get('chunk'), *args)).fetchone()
        if not row or any(ref.get(k, row[k]) != row[k] for k in ('location', 'page')):
            return
        quote = ref.get('quote') or ref.get('exact_quote')
        if not isinstance(quote, str) or not quote:
            return
        if 'start' in ref or 'end' in ref:
            start, end = ref.get('start'), ref.get('end')
            if not (type(start) is int and type(end) is int and 0 <= start < end <= len(row['text'])
                    and row['text'][start:end] == quote):
                return
        elif row['text'].count(quote) != 1:
            return
        return row['text']

    @staticmethod
    def _note(row, start=0, limit=4000):
        value = dict(row)
        for field in ('citations', 'warnings'):
            value[field] = json.loads(value[field])
        request_json = value.pop('request_json', '')
        if any('verified_clause' in c or 'summary_row' in c for c in value['citations']):
            request = json.loads(request_json)
            supplied = request.get('citations') or []
            # Older notes could contain caller-supplied arbitrary metadata.
            for submitted,stored in zip(supplied if isinstance(supplied,list) else [supplied],value['citations']):
                if isinstance(submitted,dict) and 'summary_row' in submitted:
                    stored.pop('summary_row',None)
            supplied_count = len(supplied) if isinstance(supplied, list) else 1
            verified = {}
            for index, citation in enumerate(value['citations']):
                clause = citation.get('verified_clause')
                if 'extra_clause_candidates_sha256' not in request or index < supplied_count:
                    citation.pop('verified_clause', None)
                elif clause:
                    verified.setdefault(clause['id'], {**clause, 'citation_indices': []})['citation_indices'].append(index)
            if verified:
                value['verified_clauses'] = list(verified.values())
        # The tool receipt paginates the original text. Render the saved summary in full on its first page.
        if start == 0 and value['kind'] in ('review', 'contract_review'):
            from contract_summary_sources import summary_items
            summary = summary_items(value['content'])
            if summary:
                value['contract_summary'] = summary
        content = value['content'];value['content'] = content[start:start+limit]
        value.update(content_chars=len(content), content_sha256=hashlib.sha256(content.encode('utf8')).hexdigest(), start=start,
                     next_start=start+limit if start+limit < len(content) else None,
                     review_status='unverified')
        return value

    def add_note(self, case_id, kind, content, source='', supersedes='', citations=None, request_id='', extra_clause_candidates=None):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            return self._add_note(db, case_id, kind, content, source, supersedes, citations, request_id, extra_clause_candidates)

    def _add_note(self, db, case_id, kind, content, source='', supersedes='', citations=None, request_id='', extra_clause_candidates=None):
        if not isinstance(content, str) or not isinstance(kind, str) or not kind.strip():
            raise ValueError('请提供笔记类别及文字正文。')
        payload = {'kind': kind, 'content': content, 'source': source,
                   'supersedes': supersedes, 'citations': citations or []}
        if extra_clause_candidates and kind in ('review', 'contract_review'):
            payload['extra_clause_candidates_sha256'] = hashlib.sha256(encoded(extra_clause_candidates).encode()).hexdigest()
        request = encoded(payload)
        self._case(db, case_id)
        if request_id:
            old = db.execute('SELECT * FROM legal_notes WHERE case_id=? AND request_id=?', (case_id, request_id)).fetchone()
            if old:
                if old['request_json'] != request:
                    raise ValueError('同一请求编号不能保存不同正文。')
                return self._note(old)
        if supersedes:
            old = db.execute('SELECT * FROM legal_notes WHERE id=?', (supersedes,)).fetchone()
            if old is None or old['case_id'] != case_id:
                raise ValueError('只能更正本案件已有笔记，不能跨案关联。')
            tips = db.execute('WITH RECURSIVE chain(id) AS (SELECT ? UNION ALL '
                'SELECT n.id FROM legal_notes n JOIN chain ON n.supersedes=chain.id WHERE n.case_id=?) '
                'SELECT id FROM chain WHERE NOT EXISTS(SELECT 1 FROM legal_notes n WHERE n.supersedes=chain.id AND n.case_id=?)',
                (supersedes, case_id, case_id)).fetchall()
            current_ids = [row['id'] for row in tips]
            if old['kind'] != kind or current_ids != [supersedes]:
                unsaved = {**payload, 'request_id': request_id}
                if unsaved.pop('extra_clause_candidates_sha256', None):
                    unsaved['extra_clause_candidates'] = extra_clause_candidates
                return {'recorded': False, 'case_id': case_id, 'current_note_ids': current_ids,
                        'reason': 'correction_kind_mismatch' if old['kind'] != kind else 'correction_conflict',
                        'message': '更正须沿用原类别，客户回复和内部底稿分别新增。' if old['kind'] != kind else '原记录已有更正，请回读当前记录后再续接更正。',
                        'unsaved_note': unsaved}
        review = kind in ('review', 'contract_review')
        values, warnings = self._citations(db, case_id, citations, archive=True, contract_review=review)
        if review:
            from contract_summary_sources import bind_summary_sources
            for entry in values:
                entry.pop('summary_row',None)
            values.extend(bind_summary_sources(self,db,case_id,content,values))
        if 'extra_clause_candidates_sha256' in payload:
            from verified_contract_clauses import verify_contract_clauses
            values.extend(verify_contract_clauses(self, db, case_id, extra_clause_candidates))
        if review:
            from contract_payment_review import saved_payment_warnings
            matches = ((i, ref, self.archived_citation(db, case_id, ref)) for i, ref in enumerate(values, 1)
                       if ref.get('status') == 'matched'
                       and '%' in (ref.get('quote') or ref.get('exact_quote', '')).replace('％', '%'))
            warnings.extend(saved_payment_warnings(db, content, matches))
        identifier = str(uuid4())
        db.execute('INSERT INTO legal_notes VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                   (identifier, case_id, kind, content, source, supersedes, encoded(values), encoded(warnings),
                    'matched' if values and not warnings else 'unverified', stamp(), request_id or None, request))
        return self._note(db.execute('SELECT * FROM legal_notes WHERE id=?', (identifier,)).fetchone())

    def record_reception(self, case_id, client_reply, internal_note, source='', request_id=''):
        if not isinstance(client_reply, str) or not isinstance(internal_note, str):
            raise ValueError('客户回复和内部底稿请分别提供自然语言正文。')
        request = encoded(dict(client_reply=client_reply, internal_note=internal_note, source=source))
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            self._case(db, case_id)
            old = db.execute('SELECT * FROM legal_receptions WHERE case_id=? AND request_id=?',
                             (case_id, request_id or None)).fetchone()
            if old:
                if old['request_json'] != request:
                    raise ValueError('同一请求编号不能保存不同接待正文。')
                client = self._note(db.execute('SELECT * FROM legal_notes WHERE id=?', (old['client_note_id'],)).fetchone())
                internal = self._note(db.execute('SELECT * FROM legal_notes WHERE id=?', (old['internal_note_id'],)).fetchone())
                identifier = old['id']
            else:
                client = self._add_note(db, case_id, 'client_reply', client_reply, source)
                internal = self._add_note(db, case_id, 'internal_note', internal_note, source)
                identifier = str(uuid4())
                db.execute('INSERT INTO legal_receptions VALUES(?,?,?,?,?,?)',
                           (identifier, case_id, client['id'], internal['id'], request_id or None, request))
            return {'recorded': True, 'reception_id': identifier, 'case_id': case_id,
                    'client_reply': client, 'internal_note': internal}

    def get(self, case_id, offset=0, limit=30, include_history=False):
        offset, limit = window(offset, limit)
        with self.db() as db:
            db.execute('BEGIN')
            case = self._case(db, case_id)
            condition = '' if include_history else ' AND NOT EXISTS(SELECT 1 FROM legal_notes newer WHERE newer.case_id=n.case_id AND newer.supersedes=n.id)'
            total = db.execute('SELECT COUNT(*) FROM legal_notes n WHERE case_id=?'+condition, (case_id,)).fetchone()[0]
            rows = db.execute('SELECT * FROM legal_notes n WHERE case_id=?'+condition+' ORDER BY n.created_at,n.rowid LIMIT ? OFFSET ?', (case_id, limit, offset))
            notes = [self._note(row) for row in rows]
            materials = self._materials(db, case_id, include_history)
        return {'case': case, 'notes': notes, 'total_notes': total, 'include_history': include_history,
                'next_offset': offset+limit if offset+limit < total else None,
                'materials': materials}

    def export_snapshot(self, case_id):
        with self.db() as db:
            db.execute('BEGIN')
            case = self._case(db, case_id)
            rows = db.execute('SELECT * FROM legal_notes n WHERE case_id=? AND NOT EXISTS('
                'SELECT 1 FROM legal_notes newer WHERE newer.case_id=n.case_id AND newer.supersedes=n.id) '
                'ORDER BY n.created_at,n.rowid', (case_id,)).fetchall()
            return {'case': case, 'notes': [self._note(row, limit=len(row['content'])) for row in rows],
                    'materials': self._materials(db, case_id)}

    def read_note(self, case_id, note_id, start=0, limit=8000):
        start, limit = window(start, limit, 16000)
        with self.db() as db:
            self._case(db, case_id)
            row = db.execute('SELECT * FROM legal_notes WHERE case_id=? AND id=?', (case_id, note_id)).fetchone()
            if row is None:
                raise ValueError('本案件不存在这条笔记。')
            return self._note(row, start, limit)

    def read_material(self, case_id, path, start=0, limit=6, page=None, version=None, revision_mode=None, *, issue_receipts=False):
        check_revision_mode(revision_mode)
        start, limit = window(start, limit, 12)
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            latest = self._linked(db, case_id, path)
            link = latest if version is None or version == latest['version'] else self._linked(db, case_id, path, version)
            if link['link_id'] == latest['link_id']:
                self._capture_material(db, link)
            if revision_mode is None:
                snapshot = db.execute('''SELECT s.*, l.revision_mode FROM legal_material_snapshots s
                                         LEFT JOIN legal_word_links l ON l.link_id=s.link_id AND l.is_default=1
                                         WHERE s.link_id=?''', (link['link_id'],)).fetchone()
                table, condition, args = 'legal_material_chunks', 'link_id=?', (link['link_id'],)
            else:
                snapshot = db.execute('''SELECT v.* FROM legal_word_links l JOIN word_revision_views v ON l.view_id=v.id
                                         WHERE l.link_id=? AND l.revision_mode=?''', (link['link_id'], revision_mode)).fetchone()
                table, condition, args = 'word_revision_chunks', 'view_id=?', (snapshot['id'] if snapshot else None,)
            if (version is not None or revision_mode is not None) and snapshot:
                page_info=unpaged_read_info(db,table,condition,args,page)
                if page is not None and not page_info:
                    condition += ' AND page=?'
                    args += (page,)
                total = db.execute('SELECT COUNT(*) FROM '+table+' WHERE '+condition, args).fetchone()[0]
                rows = db.execute('SELECT ordinal,page,location,text FROM '+table+' WHERE '+condition+
                                  ' ORDER BY ordinal LIMIT ? OFFSET ?', (*args, limit, start)).fetchall()
        status = self._material_status(link)
        if snapshot is not None and (version is not None or revision_mode is not None):
            warnings = json.loads(snapshot['warnings'])
            if snapshot['status'] == 'ready':
                # Older snapshots retained the first batch's failed-page warnings after recovery.
                warnings = [message for message in warnings if not message.startswith('未完成页 ')]
            chunks = [dict(row) for row in rows] if version is not None else read_chunks(rows)
            result = {'case_id': case_id, 'path': link['path'], 'sha256': link['sha256'], 'material_version': link['version'],
                      **({'revision_mode':snapshot['revision_mode']} if snapshot['revision_mode'] else {}),
                      'status': snapshot['status'], 'total_chunks': total, 'chunks':chunks, **page_info,
                      'next_start': start+len(chunks) if start+len(chunks) < total else None, 'warnings':warnings}
            if version is not None:
                result.update(historical_snapshot=True, material=status)
                warnings.append('返回登记版本的解析文字快照，不代表原始二进制文件仍存在。')
                return result
            result.update(page_count=None,page_out_of_range=False,next_page=None,failed_pages=[],warnings=warnings[:20],
                          warning_count=len(warnings))
        if revision_mode is not None and snapshot is None:
            return {'case_id':case_id, 'path':link['path'], 'sha256':link['sha256'], 'material_version':link['version'],
                    'revision_mode':revision_mode, 'status':'not_parsed', 'total_chunks':0, 'chunks':[], 'next_start':None,
                    'warnings':[*status['warnings'], '该版本尚无指定修订视图的解析文字。'], 'material':status}
        if link['link_id'] != latest['link_id'] or status['changed'] or status['missing']:
            return {'case_id': case_id, 'path': link['path'], 'chunks': [], 'next_start': None,
                    'warnings': status['warnings'] + (['该版本没有已保存的解析文字快照。'] if version is not None else []), 'material': status}
        if revision_mode is None:
            result = self.store.read(link['path'], start, limit, page)
            status = self._material_status(link)
            if result['sha256'] != link['sha256'] or status['changed'] or status['missing']:
                return {'case_id': case_id, 'path': link['path'], 'chunks': [], 'next_start': None,
                        'warnings': status['warnings'] or ['读取期间材料版本变化，请重新关联和读取。'], 'material': status}
            result.update(case_id=case_id, material_version=link['version'])
        if not issue_receipts or not result['chunks']:
            return result
        # Internal analyses may inspect extra paragraphs. Only the interactive
        # reader requests handles for the exact snapshot text returned to it.
        with self.db() as db:
            for chunk in result['chunks']:
                if result.get('revision_mode'):
                    receipt = db.execute('''INSERT INTO legal_word_read_receipts
                            SELECT l.link_id,l.view_id,c.ordinal,? FROM legal_word_links l JOIN word_revision_chunks c USING(view_id)
                            WHERE l.link_id=? AND l.revision_mode=? AND c.ordinal=? AND c.location=? AND c.page IS ? AND c.text=?
                            ON CONFLICT(link_id,view_id,ordinal) DO UPDATE SET read_id=legal_word_read_receipts.read_id RETURNING read_id''',
                            (str(uuid4()),link['link_id'],result['revision_mode'],chunk['ordinal'],chunk['location'],chunk['page'],chunk['text'])).fetchone()
                else:
                    receipt = db.execute('INSERT INTO legal_read_receipts SELECT link_id,ordinal,? '
                           'FROM legal_material_chunks WHERE link_id=? AND ordinal=? AND location=? '
                           'AND page IS ? AND text=? ON CONFLICT(link_id,ordinal) DO UPDATE '
                           'SET read_id=legal_read_receipts.read_id RETURNING read_id',
                           (str(uuid4()), link['link_id'], chunk['ordinal'], chunk['location'],
                            chunk['page'], chunk['text'])).fetchone()
                if receipt:
                    chunk['read_id'] = receipt['read_id']
        from contract_payment_review import payment_review
        rates = payment_review(result, start, None if result.get('page_filter_applied') is False else page)
        if rates:
            result['payment_review'] = rates
        return result

    def search(self, case_id, query, offset=0, limit=10):
        if not query.strip():
            raise ValueError('请输入检索词。')
        offset, limit = window(offset, limit, 30)
        materials = self.materials(case_id)
        allowed = {m['path']: m for m in materials if not m['changed'] and not m['missing']}
        warnings = [warning for m in materials for warning in m['warnings']]
        matches = []
        with self.db() as db:
            notes = db.execute('SELECT id,kind,content FROM legal_notes n WHERE case_id=? AND instr(content,?)>0 AND NOT EXISTS(SELECT 1 FROM legal_notes newer WHERE newer.case_id=n.case_id AND newer.supersedes=n.id) ORDER BY n.created_at,n.rowid', (case_id, query))
            for row in notes:
                left = max(0, row['content'].find(query)-120)
                matches.append({'kind': 'note', 'note_id': row['id'], 'note_kind': row['kind'], 'excerpt': row['content'][left:left+600]})
                if len(matches) > offset+limit:break
        if len(matches) <= offset+limit:
            for path in sorted(allowed):
                page_offset = 0
                while True:
                    try:found = self.store.search(query, path=path, offset=page_offset, limit=30)
                    except ValueError:break
                    status = self._material_status(allowed[path])
                    if status['changed'] or status['missing']:
                        matches = [item for item in matches if item.get('path') != path]
                        warnings.extend(status['warnings'])
                        break
                    matches.extend({'kind': 'material', **m} for m in found['matches'])
                    if len(matches) > offset+limit or found['next_offset'] is None:break
                    page_offset = found['next_offset']
                if len(matches) > offset+limit:break
        return {'case_id': case_id, 'query': query, 'matches': matches[offset:offset+limit],
                'next_offset': offset+limit if len(matches) > offset+limit else None,
                'warnings': list(dict.fromkeys(warnings))}
