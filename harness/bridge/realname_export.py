"""Owner-only Word export using confirmed local review records and producer receipts."""
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from uuid import UUID
from zipfile import ZIP_DEFLATED, ZipFile

from docx_delivery import _bytes, _load, _w, _xml
from privacy import _private_child, _reject_links
from store import MaterialStore

TOKEN = re.compile(r'【脱敏-[^】\r\n]{1,240}】')
REVIEW_NAME = re.compile(r'已复核脱敏文字-([0-9a-f]{16})\.txt')
WORD_TEXT = re.compile(r'word/(?:document|header[0-9]+|footer[0-9]+|comments|endnotes|footnotes)\.xml')
XML_SPACE = '{http://www.w3.org/XML/1998/namespace}space'


class ExportError(ValueError):
    pass


def require(check, message):
    if not check:
        raise ExportError(message)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def fingerprint(value):
    return digest(json.dumps(value, ensure_ascii=False, sort_keys=True).encode())


def current_materials(store, scope):
    """A case link identifies both the artifact name and the exact reviewed bytes."""
    refs = {}
    case_id = scope['case_id']
    with store.db() as db:
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if case_id:
            require('legal_cases' in tables and db.execute('SELECT 1 FROM legal_cases WHERE id=?', (case_id,)).fetchone(),
                    '当前案件已变化，请重新打开文稿。')
            for n in scope['notes']:
                row = db.execute('SELECT content FROM legal_notes WHERE id=? AND case_id=? AND NOT EXISTS '
                                 '(SELECT 1 FROM legal_notes WHERE supersedes=? AND case_id=?)',
                                 (n['id'], case_id, n['id'], case_id)).fetchone()
                require(row and digest(row[0].encode()) == n['sha256'], '文稿引用的案件记录已更正，请重新生成。')
            links = list(db.execute('SELECT path,sha256 FROM legal_material_links l WHERE case_id=? AND version='
                                    '(SELECT MAX(version) FROM legal_material_links WHERE case_id=l.case_id AND path=l.path)',
                                    (case_id,)))
            current = dict(links)
            for s in scope['sources']:
                if 'link_id' in s:
                    # Saved opinions cite the archived version, even after a same-name reimport.
                    require(db.execute('SELECT 1 FROM legal_material_links WHERE case_id=? AND link_id=? '
                                       'AND version=? AND path=? AND sha256=?',
                                       (case_id, s['link_id'], s['version'], s['path'], s['sha256'])).fetchone(),
                            '文稿引文与本案保存的材料版本不符，请重新核对。')
                    continue
                require(current.get(s['path']) == s['sha256'] and digest(store.safe(s['path']).read_bytes()) == s['sha256'],
                        '文稿引用的材料版本已变化，请重新生成。')
            for path, sha in links:
                name = Path(path).name
                if REVIEW_NAME.fullmatch(name):
                    require(digest(store.safe(path).read_bytes()) == sha, '案件脱敏附件已变化，请核对登记版本。')
                    refs[(name, sha)] = False
        for a in scope['attachments']:
            path = Path(a['path'])
            _reject_links(path)
            if not path.is_file() or digest(path.read_bytes()) != a['sha256']:
                continue
            # A registered material of another case cannot supply this session's dictionary.
            needs_owner = True
            if path.resolve().is_relative_to(store.root) and 'legal_material_links' in tables:
                rel = path.resolve().relative_to(store.root).as_posix()
                owners = list(db.execute('SELECT case_id,sha256 FROM legal_material_links l WHERE path=? AND version='
                                         '(SELECT MAX(version) FROM legal_material_links WHERE case_id=l.case_id AND path=l.path)', (rel,)))
                if owners and (scope['project'], a['sha256']) not in map(tuple, owners):
                    continue
                if owners:
                    needs_owner = False
            refs.setdefault((a['name'], a['sha256']), needs_owner)
        # A shared review cannot by itself prove ownership of an unstamped or pre-case original.
        if case_id:
            for (name, sha), needs_owner in refs.items():
                if not needs_owner and db.execute('SELECT 1 FROM legal_material_links WHERE case_id<>? '
                                                  'AND sha256=? AND (path=? OR path LIKE ?) LIMIT 1',
                                                  (case_id, sha, name, '%/'+name)).fetchone():
                    refs[(name, sha)] = True
    return refs


def reviewed_mapping(vault, refs, scope):
    """Look up the exact reviewed revision, including historical records and manual corrections."""
    expected = {REVIEW_NAME.fullmatch(n)[1]: (n, sha, stamp) for (n, sha), stamp in refs.items() if REVIEW_NAME.fullmatch(n)}
    choices = {}
    if not expected:
        return choices
    documents = _private_child(vault, 'documents')
    for record_path in documents.glob('*/reviewed-*.json'):
        revision = record_path.stem.removeprefix('reviewed-')
        if not re.fullmatch('[a-f0-9]{32}', revision) or revision[:16] not in expected:
            continue
        name, sha, needs_owner = expected[revision[:16]]
        _reject_links(record_path)
        record = json.loads(record_path.read_text(encoding='utf-8'))
        if record.get('document_id') != record_path.parent.name or record.get('revision') != revision or record.get('sha256') != sha:
            continue
        manifest = _private_child(vault, 'documents', record_path.parent.name, 'manifest.json')
        owner = json.loads(manifest.read_text(encoding='utf-8')).get('owner_scope')
        # Before automatic case creation the same session owns a private task. Only an exact case link can adopt it.
        if owner is not None and owner.get('project') != scope['project']:
            if needs_owner or owner != {'session':scope['session'], 'revision':0,
                                        'project':'task-'+digest(scope['session'].encode())[:32]}:
                continue
        if needs_owner and (not owner or owner.get('session') != scope['session'] or
                            (not scope['case_id'] and owner.get('revision') != scope['revision'])):
            continue
        require(record.get('safe_file') == 'safe/' + name, '脱敏附件复核记录已变化，请重新核对。')
        safe = _private_child(vault, 'safe', name).read_bytes()
        require(digest(safe) == sha, '本机脱敏附件复核版本已变化。')
        tokens = set(TOKEN.findall(safe.decode('utf-8')))
        review = json.loads(_private_child(vault,'documents',record_path.parent.name,'review.json').read_text(encoding='utf-8'))
        for row in [*review['replacements'], *record['manual_replacements']]:
            if row['token'] in tokens:
                choices.setdefault(row['token'],set()).add(row['original'])
    return choices


def text_groups(paragraph):
    """Word splits a single token across formatting runs. A break or field separates text."""
    group = []
    for elem in paragraph.iterdescendants():
        if next(elem.iterancestors(_w('p')), None) is not paragraph:
            continue
        if elem.tag in {_w('br'), _w('cr'), _w('tab'), _w('fldChar'), _w('drawing')}:
            if group:
                yield group
                group = []
        elif elem.tag in {_w('t'), _w('delText'), _w('instrText')}:
            group.append(elem)
    if group:
        yield group


def replace_range(nodes, start, end, value):
    offset = 0
    for node in nodes:
        old = node.text or ''
        limit = offset + len(old)
        if offset < end and limit > start:
            leading = old[:max(0, start - offset)]
            trailing = old[max(0, end - offset):]
            node.text = leading + (value if offset <= start < limit else '') + trailing
            if node.text[:1].isspace() or node.text[-1:].isspace():
                node.set(XML_SPACE,'preserve')
        offset = limit


def occurrences(parts, choices):
    rows, operations, trees = [], [], {}
    for part, content in parts.items():
        if not WORD_TEXT.fullmatch(part):
            continue
        tree = _xml(content)
        for paragraph in tree.iter(_w('p')):
            for nodes in text_groups(paragraph):
                text = ''.join(node.text or '' for node in nodes)
                for m in TOKEN.finditer(text):
                    token = m.group()
                    candidates = sorted(choices.get(token, ()))
                    row = {'id': str(len(rows)+1), 'token': token,
                           'context': text[max(0,m.start()-42):m.end()+42], 'candidates': candidates,
                           'contextBefore': text[max(0,m.start()-42):m.start()], 'contextAfter': text[m.end():m.end()+42],
                           'status': ('unknown' if not candidates else 'matched' if len(candidates)==1 else 'conflict')}
                    rows.append(row)
                    operations.append((part,nodes,m.start(),m.end()))
                    require(len(rows)<=1500, '此文稿脱敏位置过多，请拆分后逐份核对。')
        trees[part] = tree
    return rows, operations, trees


def chosen(row, decision):
    require(isinstance(decision,dict) and decision.get('id') == row['id'], '请逐处确认脱敏标记。')
    action, value = decision.get('action'), decision.get('value')
    if action == 'keep':
        return None
    if action == 'restore':
        require(value in row['candidates'], '该处原值已变化，请重新核对。')
    else:
        require(action == 'manual' and isinstance(value,str) and value.strip() and len(value)<=2000,
                '请输入该处的实名文字，或选择保留标记。')
    require(not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', value), '实名文字含无法写入 Word 的控制字符。')
    return value


def realname(action, workspace_dir, vault_dir, scope, expected=None, decisions=None):
    """Real values only cross the owner-only local HTTP boundary."""
    try:
        workspace, vault = Path(workspace_dir), Path(vault_dir)
        _reject_links(workspace)
        _reject_links(vault)
        workspace, vault = workspace.resolve(), vault.resolve()
        require(not vault.is_relative_to(workspace) and not workspace.is_relative_to(vault), '本机脱敏库位置无效。')
        store = MaterialStore(workspace)
        path = store.safe(scope['path'])
        case_id = scope['case_id']
        drafts = workspace/'drafts'
        if case_id:
            require(case_id == scope['project'] and str(UUID(case_id)) == case_id, '当前案件与文稿归属不符。')
        require(path.suffix.lower()=='.docx' and
                (path.parent == drafts or case_id and path.parent == drafts/case_id),
                '仅支持当前案件或会话生成的 Word 文稿。')
        _, _, parts, _, sha = _load(store, path)
        if scope.get('legacy'):
            from word_render import document_from_text
            rebuilt = BytesIO()
            document_from_text(**scope['legacy']).save(rebuilt)
            with ZipFile(rebuilt) as archive:
                require(set(archive.namelist())==set(parts) and all(archive.read(n)==v for n,v in parts.items()),
                        '旧版 Word 与生成记录不符，请在原会话重新生成。')
        else:
            require(scope['sha256'] == sha, 'Word 文件已变化，请在原会话重新生成需要核对的版本。')
        mapping = reviewed_mapping(vault, current_materials(store,scope), scope)
        rows, operations, trees = occurrences(parts, mapping)
        version = fingerprint([scope, sha, rows])
        if action == 'realname-preview':
            require(len(json.dumps(rows,ensure_ascii=False).encode('utf-8')) < 768*1024,
                    '预览内容过大，请拆分文稿后逐份核对。')
            return {'status':'ready','version':version,'occurrences':rows}
        require(expected == version, '案件、文稿或原值已变化，请重新预览。')
        require(rows and isinstance(decisions,list) and len(decisions)==len(rows), '请逐处核对全部标记后再导出。')
        by_id = {d.get('id'):d for d in decisions if isinstance(d,dict)}
        modified = set()
        for row, (part, nodes, start, end) in reversed(list(zip(rows,operations))):
            value = chosen(row, by_id.get(row['id']))
            if value is not None:
                replace_range(nodes,start,end,value)
                modified.add(part)
        for name in modified:
            parts[name] = _bytes(trees[name])
        folder = _private_child(vault,'exports')
        folder.mkdir(parents=True,exist_ok=True)
        with NamedTemporaryFile(dir=folder, suffix='.docx', delete=False) as target:
            output = Path(target.name)
            try:
                with ZipFile(target,'w',compression=ZIP_DEFLATED) as archive:
                    for name, data in parts.items():
                        archive.writestr(name,data)
            except BaseException:
                target.close()
                output.unlink(missing_ok=True)
                raise
        return {'status':'ready','export_path':str(output)}
    except ExportError as error:
        return {'status':'failed','error':str(error)}
    except Exception:
        return {'status':'failed','error':'无法核验当前文稿或本机脱敏资料，请检查材料后重试。'}
