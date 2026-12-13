"""Inventory original ZIP/RAR bytes and stage a local, unapproved review collection."""
import argparse
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import unicodedata
from tempfile import NamedTemporaryFile
import time
from uuid import NAMESPACE_URL, uuid5
from zipfile import BadZipFile, ZipFile

HARNESS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARNESS / 'bridge'))
os.environ.setdefault('QX_LEGACY_ROOT', str(HARNESS / 'legacy'))
sys.path.insert(0, str(Path(os.environ['QX_LEGACY_ROOT']) / 'src'))


def digest(raw):
    return sha256(raw).hexdigest()


def file_hash(path):
    with path.open('rb') as stream:
        h = sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
        return h.hexdigest()


def save_json(path, value):
    with NamedTemporaryFile('w', dir=path.parent, delete=False, encoding='utf-8') as stream:
        temporary = Path(stream.name)
        try:
            json.dump(value, stream, ensure_ascii=False, indent=2)
        except BaseException:
            stream.close()
            temporary.unlink()
            raise
    os.replace(temporary, path)


def relative_name(value):
    """Check Windows namespace, devices, streams and dot segments before any local read."""
    name = value.replace('\\', '/').rstrip('/')
    parts = name.split('/')
    if not name or any(p in ('', '.', '..') or re.search(r'[\x00-\x1f<>:"|?*]', p)
                       or p.endswith(('.', ' ')) or PureWindowsPath(p).is_reserved() for p in parts):
        raise ValueError('unsafe_member_path')
    return PurePosixPath(name)


def archive_members(path):
    if path.suffix.lower() == '.zip':
        with ZipFile(path) as archive:
            for item in archive.infolist():
                if stat.S_ISLNK(item.external_attr >> 16):
                    yield item.filename, ValueError('archive_link')
                    continue
                try:
                    raw = None if item.is_dir() else archive.read(item)
                except (BadZipFile, RuntimeError, OSError) as error:
                    raw = ValueError('zip_member_unreadable:' + type(error).__name__)
                yield item.filename, raw
    elif path.suffix.lower() == '.rar':
        # Windows bsdtar uses libarchive for RAR5. Convert to a sequential tar stream;
        # no member paths are ever passed to an extraction API.
        cmd = ['tar', '-cf', '-', '@' + str(path.resolve())]
        with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
            try:
                with tarfile.open(fileobj=process.stdout, mode='r|*') as archive:
                    for item in archive:
                        if item.isdir():
                            yield item.name, None
                        elif item.isfile():
                            yield item.name, archive.extractfile(item).read()
                        else:
                            yield item.name, ValueError('unsupported_archive_entry')
                if process.wait():
                    raise ValueError('rar_decode_failed')
            finally:
                if process.poll() is None:
                    process.kill()
    else:
        raise ValueError('expected_zip_or_rar')


def kind(raw, suffix):
    from cn_contract.documents.material_adapter import OLE_PARTS, ZIP_PARTS
    if raw.startswith(b'%PDF-'):
        return 'pdf'
    if raw.startswith(b'PK'):
        with ZipFile(BytesIO(raw)) as doc:
            names = set(doc.namelist())
            return next((fmt for fmt, member in ZIP_PARTS.items() if member in names), 'unknown')
    if raw.startswith(bytes.fromhex('d0cf11e0a1b11ae1')):
        import olefile
        with olefile.OleFileIO(BytesIO(raw)) as doc:
            return next((fmt for fmt, stream in OLE_PARTS.items() if doc.exists(stream)
                         or fmt == 'xls' and doc.exists('Book')), 'unknown')
    if suffix == '.md':
        raw.decode('utf-8', errors='strict')
        return 'md'
    if raw.lstrip().startswith(b'{\\rtf'):
        return 'rtf'
    return 'unknown'


def printed_title_check(title, original):
    def key(value):
        return re.sub(r'[\s_+《》、\u200b-\u200d\u2060\ufeff]', '', unicodedata.normalize('NFKC', value))
    heading = ''
    for line in original[:3600].splitlines():
        line = re.sub(r'\[(.*?)\]\{[^{}]{0,160}\}',r'\1',line).strip(' \t\u3000>*_#|[]\\\ufeff')
        if not line.strip():
            continue
        if (len(heading)+len(line)>240 or re.match(r'^(?:[（(]|\d{4}\s*年|目\s*录|第\s*[零〇一二三四五六七八九十百千万0-9]+\s*[编章节条款]|法[发释函][〔【(])',line)
                or '。' in line):
            break
        heading += line
        if key(heading) == key(title):
            return {'printed_title_check':'matched'}
    return ({'printed_title_check':'review','printed_title_candidate':heading} if heading else
            {'printed_title_check':'no_heading'})


def law_metadata(raw, name):
    from cn_contract.library.law_sections import law_article_count, law_fields, law_quality_locations
    original = raw.decode('utf-8')
    fields, warnings = law_fields(Path(name), original)
    attachments, report_start = law_quality_locations(original)

    return {'title': fields['title'], 'filename_date_candidate': fields['filename_date_candidate'],
            **printed_title_check(fields['title'],original),
            'region_candidate': fields['region_candidate'], 'legal_status': 'unknown',
            'article_markers': law_article_count(original), 'source_warnings': list(warnings),
            'missing_attachment_candidates': attachments, 'report_start_candidate': report_start,
            'has_replacement_or_nul': '\ufffd' in original or '\x00' in original,
            'empty': not original.strip()}


def matched_expanded(expanded, relative, raw):
    path = expanded
    for part in relative.parts:
        path = path / part
        if path.is_symlink() or path.is_junction():
            raise ValueError('redirected_expanded_member')
    if not path.is_file() or file_hash(path) != digest(raw):
        raise ValueError('expanded_bytes_differ')
    return path


def inventory(path, expanded):
    from cn_contract.library.catalog import checked_path
    path = checked_path(path)
    expanded = checked_path(expanded)
    batch = file_hash(path)
    files, directories, names = [], 0, set()
    for name, raw in archive_members(path):
        row = {'member': name}
        try:
            relative = relative_name(name)
            if isinstance(raw, ValueError):
                raise raw
            if raw is None:
                directories += 1
                continue
            if relative.as_posix().casefold() in names:
                raise ValueError('duplicate_member_path')
            names.add(relative.as_posix().casefold())
            row.update(bytes=len(raw), sha256=digest(raw))
            row['format'] = kind(raw, relative.suffix.lower())
            local = matched_expanded(expanded, relative, raw)
            row['expanded'] = str(local)
            if row['format'] == 'md':
                row['metadata'] = law_metadata(raw, relative.name)
            if row['format'] == 'unknown':
                row['issue'] = 'unknown_format'
        except (ValueError, OSError, BadZipFile) as error:
            row['issue'] = str(error) or type(error).__name__
        files.append(row)
    if file_hash(path) != batch:
        raise ValueError('archive_changed')
    files.sort(key=lambda row: row['member'])
    unique = {f['sha256']: f['bytes'] for f in files if 'sha256' in f}
    return {'archive': path.name, 'archive_bytes': path.stat().st_size, 'sha256': batch,
            'expanded_root': str(expanded), 'directories': directories, 'files': files,
            'summary': {'files': len(files), 'unique': len(unique), 'unique_bytes': sum(unique.values()),
                        'member_bytes': sum(row.get('bytes', 0) for row in files),
                        'formats': dict(Counter(f.get('format', 'unread') for f in files)),
                        'issues': dict(Counter(f['issue'] for f in files if 'issue' in f))}}


def stage_laws(report, output, snapshot=None, activate=False):
    from cn_contract.library.law_sections import LAW_SPLITTER_VERSION, import_laws
    from cn_contract.library.index import build_generation, validate_generation
    members = report['files']
    if any('issue' in item or item['format'] != 'md' for item in members) or not members:
        raise ValueError('incomplete_inventory')
    top = {relative_name(item['member']).parts[0] for item in members}
    root = Path(report['expanded_root'])
    if len(top) == 1 and (root / next(iter(top))).is_dir():
        root /= next(iter(top))
    observed = {str(p) for p in root.rglob('*.md')}
    expected = {item['expanded'] for item in members}
    if observed != expected:
        raise ValueError('expanded_law_members_differ')
    for item in members:
        if file_hash(Path(item['expanded'])) != item['sha256']:
            raise ValueError('expanded_bytes_differ')
    started = time.monotonic()
    library = output / 'law-library'
    from cn_contract.library.catalog import connection
    batch = 'zip-' + report['sha256']
    # A published index and its catalog use the same fragment boundaries. Keep
    # them together for existing readers while rebuilding the supplied archive.
    if (library/'catalog.sqlite').is_file():
        with connection(library) as db:
            legacy = db.execute("""SELECT 1 FROM records r JOIN sources s USING(source_id)
                WHERE s.kind='law_markdown' AND s.batch_id LIKE 'zip-%' AND
                      COALESCE(json_extract(r.record_json,'$.fields.splitter_version'),'') != ? LIMIT 1""",
                (LAW_SPLITTER_VERSION,)).fetchone()
        if legacy:
            library = output / ('law-library-' + LAW_SPLITTER_VERSION)
    complete = set()
    if (library/'catalog.sqlite').is_file():
        with connection(library) as db:
            for row in db.execute('SELECT s.sha256,s.source_json FROM sources s JOIN records r USING(source_id) WHERE s.batch_id=?', (batch,)):
                for alias in json.loads(row[1])['aliases']:
                    complete.add((row[0], alias))
    remaining = [Path(m['expanded']) for m in members if (m['sha256'],m['expanded']) not in complete]
    result = import_laws(library, root, batch, members=remaining)
    result.update(files=len(members), reused_member_paths=len(members)-len(remaining),
                  unique_records=len({m['sha256'] for m in members}))
    # Verify imported original hashes against the archive before building the frozen generation.
    with connection(library) as db:
        registered = {row[0] for row in db.execute('SELECT sha256 FROM sources WHERE batch_id=?', ('zip-' + report['sha256'],))}
    if registered != {item['sha256'] for item in members} or result['failed']:
        raise ValueError('staged_law_hashes_differ')
    if snapshot:
        from cn_contract.library.json_laws import import_snapshot
        result['upstream'] = import_snapshot(library,snapshot,['civil-code','criminal-law'])
        if result['upstream'].get('failed') or result['upstream'].get('issues'):
            raise ValueError('snapshot_stage_incomplete')
    stamp = output / 'law-stage.json'
    prior = json.loads(stamp.read_text('utf-8')) if stamp.exists() else {}
    result.update(seconds=round(time.monotonic()-started, 3), activated=False, batch=report['sha256'],
                  library_root=str(library.resolve()))
    if (prior.get('batch') == report['sha256'] and prior.get('generation') and
            prior.get('library_root',str((output/'law-library').resolve())) == result['library_root']):
        from cn_contract.library.index import _catalog_fingerprint
        previous = validate_generation(library,prior['generation'])
        if previous['catalog_fingerprint'] == _catalog_fingerprint(library,None):
            result['generation'] = prior['generation']
    progress = output/'law-stage.progress.json'
    save_json(progress, result)
    if 'generation' not in result:
        pending = [p.name for p in (library/'generations').glob('*')
                   if (p/'search.sqlite').is_file() and not (p/'manifest.json').exists()]
        try:
            result['generation'] = build_generation(library, resume=pending[0] if len(pending)==1 else None)
        except ValueError as error:
            if len(pending)!=1 or str(error)!='CATALOG_CHANGED_SINCE_BUILD':
                raise
            result['generation'] = build_generation(library)
    result['validation'] = validate_generation(library, result['generation'])
    from cn_contract.library.index import activate_generation, current_generation
    if activate:
        activate_generation(library,result['generation'])
    active = current_generation(library)
    result['activated'] = bool(active and active['generation_id'] == result['generation'])
    result['total_seconds'] = round(time.monotonic()-started, 3)
    save_json(stamp, result)
    progress.unlink()
    return result


def mk_metadata(names, chunks, fmt, warnings, state):
    paths = [PurePosixPath(name) for name in names]
    roles = set()
    markers = {}
    formulas = {}
    article_references = []
    body_title = None
    for chunk in chunks:
        value = chunk['text']
        location = chunk['location']
        if fmt=='xlsx' and ':layout:' in location:
            layout = json.loads(location.split(':layout:',1)[1].rsplit(':chars:',1)[0])
            for cell in layout.get('cells',[]):
                if cell.get('formula'):
                    formulas[(layout.get('part'),cell.get('ref'))] = bool(cell.get('cached'))
        if not body_title:
            body_title = next((line.strip()[:200] for line in value.splitlines() if line.strip()), None)
        for match in re.finditer(r'《([^》\n]{1,60}(?:法|条例|规定))》\s*(第[一二三四五六七八九十百千万零〇0-9]+条(?:之[一二三四五六七八九十0-9]+)?)',value):
            article_references.append({'law':match[1], 'article':match[2], 'ordinal':chunk['ordinal'],
                                       'location':chunk['location'], 'offset':match.start(), 'status':'needs_version_check'})
        for term in ('民法通则','经济合同法','技术合同法','涉外经济合同法','合同法','征求意见稿','试行','仅供',
                     '内部使用','不得传阅','不得披露','不得复制','保密'):
            if term in value and term not in markers:
                markers[term] = {'ordinal': chunk['ordinal'], 'location': chunk['location'], 'offset': value.index(term)}
    titles = ' '.join([*(path.stem for path in paths),body_title or ''])
    categories = {part for path in paths for part in path.parts[:-1]}
    form_folder = any(re.fullmatch(r'.*(?:申请书|裁定书|判决书|公证书|起诉状|答辩状|调解书|担保书|申诉书|身份证明书|'
                                   r'反诉状|上诉状|委托书|刑事诉状|见证书|代理词|声明书|控告状|辩护词|证据清单|举报信|自诉状)', part)
                      for part in categories)
    if re.search(r'范本|模板|示范文本|填写样式|空白表|表格样式|样本格式',titles) or (form_folder and fmt in ('doc','docx','rtf')):
        roles.add('template')
    if re.search(r'实务|指南|指引|手册|指导|指要|操作规程|工作方法|技巧|培训|要点',titles):
        roles.add('practice_guide')
    if ('尽调' in titles or '尽职调查' in titles or any('尽职调查' in part for part in categories)) and re.search(r'清单|提纲|问卷|核查表',titles):
        roles.add('due_diligence_checklist')
    if '报告' in titles and not roles.intersection({'template','due_diligence_checklist','practice_guide'}):
        roles.add('example_report')
    if '征求意见稿' in markers:
        roles.add('draft_rule')
    if 'template' in roles and any(term.endswith('法') or term == '民法通则' for term in markers):
        roles.add('historical_form')
    if not roles:
        roles.add('unknown')
    normalize_title = lambda title: re.sub(r'[\s_\W]+','',unicodedata.normalize('NFKC',title or '')).casefold()
    body = normalize_title(body_title)
    conflicts = []
    for name in names:
        filename = normalize_title(PurePosixPath(name).stem)
        # Flag close, differing titles for comparison. Unrelated first lines remain unknown.
        if (min(len(filename),len(body)) >= 5 and filename not in body and body not in filename
                and SequenceMatcher(None,filename,body,autojunk=False).ratio() >= .75):
            conflicts.append(name)
    directories = sorted({str(PurePosixPath(name).parent) for name in names})
    return {'type_candidates': sorted(roles), 'body_title_candidate': body_title, 'article_references': article_references,
            'directory_topic_candidates': directories, 'title_conflict_members': conflicts,
            'title_conflict_candidate': bool(conflicts), 'markers': markers,
            'contains_project_data': 'candidate' if 'example_report' in roles else 'unknown',
            'rights_status': 'local_review_only', 'allowed_use': 'private_review', 'legal_status': 'unknown',
            'parse_state': state, 'review_state': 'needs_review', 'warnings': warnings,
            **({'spreadsheet':{'indexed_formula_cells':len(formulas), 'indexed_formula_cells_with_cached_value':sum(formulas.values()),
                               'formulas_executed':False}} if fmt=='xlsx' else {}),
            'limitations': {'doc': '旧 Word 的版式、修订和嵌入对象需要对照原件。',
                            'ppt': '图片、备注和文本框阅读顺序需要对照幻灯片。',
                            'xls': '保留工作表行与列范围，读取值。公式、缓存和合并关系仍须核对原件。',
                            'xlsx': '保留单元格坐标。公式和外部链接不执行，已有缓存可能过期，缺缓存不推算数值。'}.get(fmt)}


def parse_staged(store, key, fmt, parse):
    if fmt != 'pdf':
        parsed = parse(store,key)
        return parsed['status'],parsed['warnings']
    with store.db() as db:
        done = {r[0] for r in db.execute('SELECT page FROM parsed_pages WHERE path=?',(key,))}
        material = db.execute('SELECT page_count,status,warnings FROM materials WHERE path=?',(key,)).fetchone()
    total = material['page_count'] or 1
    state, warnings = material['status'], json.loads(material['warnings'])
    # Commit one physical page at a time so a crash cannot discard an entire OCR volume.
    n = 1
    while n <= total:
        if n not in done:
            parsed = parse(store,key,start_page=n,page_count=1)
            total = parsed.get('total_pages') or total
            state, warnings = parsed['status'],parsed['warnings']
        n += 1
    return state,warnings


def stage_kb(report, output, retry_failed=False):
    from knowledge import KnowledgeStore
    from reader import parse
    workspace = output / 'review-workspace'
    project = 'archive-review-' + report['sha256'][:12]
    kb = KnowledgeStore(workspace, project=project)
    groups = defaultdict(list)
    for row in report['files']:
        if 'issue' not in row:
            groups[row['sha256']].append(row)
    # This dedicated workspace has no serving process, account, matter or shared visibility.
    # Do not publish documents to another workspace by reusing these content identifiers.
    states = Counter()
    with kb.store.db() as db:
        db.execute('CREATE TABLE IF NOT EXISTS archive_origins(batch TEXT,member TEXT,sha256 TEXT,document_id TEXT,scope TEXT,PRIMARY KEY(batch,member))')
        db.execute('CREATE TABLE IF NOT EXISTS archive_qualities(document_id TEXT PRIMARY KEY,metadata_json TEXT NOT NULL)')
    for sha, group in sorted(groups.items(), key=lambda pair:(pair[1][0]['format']=='pdf', pair[0])):
        row = group[0]
        from cn_contract.library.catalog import checked_path
        source_path = checked_path(Path(report['expanded_root']) / relative_name(row['member']))
        if source_path != Path(row['expanded']):
            raise ValueError('inventory_path_changed')
        with kb.store.db() as db:
            prior = db.execute('SELECT document_id FROM archive_origins WHERE batch=? AND sha256=? LIMIT 1',
                               (report['sha256'], sha)).fetchone()
        doc_id = prior[0] if prior else str(uuid5(NAMESPACE_URL, 'qx-private-archive-review/'+report['sha256']+'/'+sha))
        from store import SUPPORTED
        if '.'+row['format'] not in SUPPORTED:
            raise ValueError('unsupported_inventory_format')
        target_dir = kb.store.safe(kb.store.root / 'documents' / doc_id, internal=True, must_exist=False)
        target_dir.mkdir(parents=True, exist_ok=True)
        target = kb.store.safe(target_dir / ('source.' + row['format']), must_exist=False)
        if not target.exists():
            with kb.store.db() as db:
                duplicate = db.execute('SELECT d.path FROM kb_documents d JOIN archive_origins a ON d.id=a.document_id '
                                       'WHERE d.sha256=? AND a.sha256=? LIMIT 1',(sha,sha)).fetchone()
            if duplicate:
                shared_bytes = kb.store.safe(duplicate[0])
                if file_hash(shared_bytes) == sha:
                    try:
                        os.link(shared_bytes, target)
                    except OSError:
                        pass  # A filesystem without hard links still gets a verified private copy.
        if not target.exists():
            with NamedTemporaryFile('wb', dir=kb.store.internal, prefix='archive-stage-', delete=False) as out:
                temporary = Path(out.name)
                with source_path.open('rb') as source:
                    shutil.copyfileobj(source, out)
            if file_hash(temporary) != sha:
                temporary.unlink()
                raise ValueError('source_changed')
            os.replace(temporary, target)
        if file_hash(target) != sha:
            raise ValueError('staged_bytes_differ')
        if prior:
            # Private staging data created before ACLs: exact original and origin must both agree.
            with kb.store.db() as db:
                db.execute('INSERT OR IGNORE INTO kb_access(document_id,project) SELECT d.id,? FROM kb_documents d '
                           'JOIN archive_origins a ON a.document_id=d.id AND a.sha256=d.sha256 '
                           'WHERE d.id=? AND d.sha256=? AND a.batch=?',(project,doc_id,sha,report['sha256']))
        document = kb.register(doc_id, PurePosixPath(row['member']).name, 'MK26 本地复核')
        with kb.store.db() as db:
            db.executemany('INSERT OR IGNORE INTO archive_origins VALUES(?,?,?,?,?)',
                           [(report['sha256'], r['member'], sha, doc_id, project) for r in group])
            db.execute("UPDATE archive_origins SET scope=? WHERE batch=? AND document_id=? AND scope='private_review'",
                       (project, report['sha256'], doc_id))
            existing = db.execute('SELECT metadata_json FROM archive_qualities WHERE document_id=?',(doc_id,)).fetchone()
        key = kb.store.key(target)
        old_sheet_locator = False
        if existing and row['format'] == 'xls':
            with kb.store.db() as db:
                old_sheet_locator = bool(db.execute("SELECT 1 FROM chunks WHERE path=? AND location LIKE 'sheet:%:row[%' "
                    "AND instr(location,':cells:R')=0 LIMIT 1", (key,)).fetchone())
        if existing and not old_sheet_locator and (document['state'] == 'ready' or not retry_failed):
            state, warnings = document['state'], json.loads(existing[0])['warnings']
        else:
            try:
                state, warnings = parse_staged(kb.store, key, row['format'], parse)
            except Exception as error:
                state, warnings = 'error', [type(error).__name__ + ': ' + str(getattr(error, 'code', error))[:240]]
        with kb.store.db() as db:
            coverage = None
            if row['format'] == 'pdf':
                done = {r[0] for r in db.execute('SELECT page FROM parsed_pages WHERE path=?',(key,))}
                texts = {r[0] for r in db.execute('SELECT DISTINCT page FROM chunks WHERE path=?',(key,))}
                total = db.execute('SELECT page_count FROM materials WHERE path=?',(key,)).fetchone()[0]
                coverage = {'total':total, 'pages_with_text':len(texts), 'seen_without_text':sorted(done-texts),
                            'unparsed':sorted(set(range(1,(total or 0)+1))-done)}
                if state=='ready' and (coverage['seen_without_text'] or coverage['unparsed']):
                    state = 'partial' if texts else 'no_text'
            chunks = db.execute('SELECT * FROM chunks WHERE path=? ORDER BY ordinal', (key,))
            metadata = mk_metadata([r['member'] for r in group], chunks, row['format'], warnings, state)
            if coverage:
                metadata['page_coverage'] = coverage
            kb._document(db,doc_id)
            db.execute('UPDATE kb_documents SET state=?,error=? WHERE id=?',
                       (state,warnings[0][:500] if state=='error' and warnings else '',doc_id))
            db.execute('INSERT OR REPLACE INTO archive_qualities VALUES(?,?)',(doc_id,json.dumps(metadata,ensure_ascii=False)))
        states[state] += 1
    save_json(output/'kb-stage.json', {'unique':len(groups), 'parse_states':dict(states), 'scope':project,
                                       'activated':False, 'origin_count':sum(map(len,groups.values())),
                                       'inventory_members':len(report['files']), 'inventory_issues':report['summary']['issues']})


OUTLINE_HEADINGS = frozenset('调查目的 调查范围 尽职调查范围 公司概况 基本情况 历史沿革 业务情况 调查方法 主要财产 股权结构 '
    '对外投资 关联交易 同业竞争 财务情况 公司治理 知识产权 资产情况 组织结构 劳动用工 重大合同 税务情况 环境保护 '
    '诉讼与仲裁 重大诉讼 风险提示 声明 特别声明 基本结论 释义 附件 法律意见'.split())


def preview_outline(report, output):
    """Write a restricted review preview containing only complete, whitelisted heading lines."""
    from knowledge import KnowledgeStore, citation_for
    project = 'archive-review-' + report['sha256'][:12]
    kb = KnowledgeStore(output/'review-workspace', project)
    best, headings = None, []
    with kb.store.db() as db:
        records = db.execute('SELECT DISTINCT d.id,d.path,d.sha256,q.metadata_json FROM kb_documents d '
                             'JOIN archive_origins o ON d.id=o.document_id JOIN archive_qualities q ON d.id=q.document_id '
                             'JOIN kb_access a ON d.id=a.document_id WHERE a.project=? AND o.scope=? AND o.batch=? '
                             'AND d.archived=0 AND d.state=\'ready\' ORDER BY d.id',(project,project,report['sha256']))
        for row in records:
            quality = json.loads(row['metadata_json'])
            if 'example_report' not in quality['type_candidates'] or quality['allowed_use']!='private_review':
                continue
            found = {}
            for chunk in db.execute('SELECT * FROM chunks WHERE path=? ORDER BY ordinal',(row['path'],)):
                pos = 0
                for line in chunk['text'].splitlines(keepends=True):
                    label = re.sub(r'^(?:第[一二三四五六七八九十百\d]+(?:章|节|项|部分)|[一二三四五六七八九十百\d]+[、.．])\s*','', line.strip())
                    if label in OUTLINE_HEADINGS and label not in found:
                        start = pos + line.index(label)
                        found[label] = {'heading':label,'citation':citation_for(row['id'],row['sha256'],chunk),
                                        'char_start':start,'char_end':start+len(label)}
                    pos += len(line)
            if len(found)>len(headings):
                best, headings = row, list(found.values())
    if not best or len(headings)<2:
        raise ValueError('no_report_with_locatable_generic_headings')
    for entry in headings:
        read = kb.citation(entry['citation'])
        if read['sha256']!=best['sha256'] or read['text'][entry['char_start']:entry['char_end']]!=entry['heading']:
            raise ValueError('outline_source_changed')
        entry.update(ordinal=read['ordinal'], page=read['page'], location_sha256=digest(read['location'].encode()),
                     snapshot_sha256=read['receipt']['snapshot_sha256'])
    folder = kb.store.safe(kb.store.internal/'archive-derived'/project,internal=True,must_exist=False)
    folder.mkdir(parents=True,exist_ok=True)
    target = kb.store.safe(folder/'outline.json',internal=True,must_exist=False)
    save_json(target,{'kind':'redacted_outline_preview','project':project,'allowed_use':'private_review',
                      'review_state':'needs_review','archive_sha256':report['sha256'],'source_sha256':best['sha256'],
                      'source_document_id':best['id'],'headings':headings})
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['inventory','stage-laws','stage-kb','preview-outline'])
    parser.add_argument('--retry-failed', action='store_true', help='retry previously failed or partial KB parses')
    parser.add_argument('--json-snapshot', type=Path, help='fixed snapshot to include in the review law generation')
    parser.add_argument('--activate-review',action='store_true', help='publish the checked generation only inside the private review output')
    parser.add_argument('archive', type=Path)
    parser.add_argument('expanded_root', type=Path, help='directory containing the member paths as listed in the archive')
    parser.add_argument('output', type=Path, help='dedicated private review output directory')
    args = parser.parse_args()
    from cn_contract.library.catalog import checked_path, validate_locations
    output = checked_path(args.output)
    validate_locations(output, args.expanded_root)
    validate_locations(output, args.archive)
    output.mkdir(parents=True, exist_ok=True)
    marker = output/'archive-review-v1'
    if not marker.is_file():
        if any(output.iterdir()):
            raise ValueError('review_output_must_be_new_or_recognized')
        marker.touch(exist_ok=True)
    inv = output/(args.archive.stem+'-inventory.json')
    if args.mode == 'inventory' or not inv.exists():
        result = inventory(args.archive,args.expanded_root)
        save_json(inv,result)
    else:
        result = json.loads(inv.read_text('utf-8'))
        if result['sha256'] != file_hash(args.archive) or result['expanded_root'] != str(args.expanded_root.resolve()):
            raise ValueError('inventory_input_changed')
    if args.mode == 'stage-kb':
        # The live KB and this staging script both use a single writer; release on process exit.
        with checked_path(output/'kb-import.lock').open('a+b') as lock:
            lock.seek(0)
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX|fcntl.LOCK_NB)
            stage_kb(result,output,args.retry_failed)
    elif args.mode == 'stage-laws':
        staged = stage_laws(result,output,args.json_snapshot,args.activate_review)
        print(json.dumps({**result['summary'], **{key:staged[key] for key in ('library_root','generation','activated')}}, ensure_ascii=False))
        return
    elif args.mode == 'preview-outline':
        preview_outline(result, output)
    print(json.dumps(result['summary'], ensure_ascii=False))


if __name__ == '__main__':
    main()
