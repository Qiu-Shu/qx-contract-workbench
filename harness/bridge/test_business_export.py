"""Actual Word exports from synthetic temporary cases; no model or live workspace."""
from docx import Document
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import threading
import pytest

import business_server as api
from business_store import CaseStore
from reader import parse


@pytest.fixture
def cases(tmp_path, monkeypatch):
    store = CaseStore(tmp_path)
    monkeypatch.setattr(api, 'cases', store)
    monkeypatch.setattr(api.material_server, 'store', store.store)
    return store


def word_text(result):
    return '\n'.join(paragraph.text for paragraph in Document(result['path']).paragraphs)


def test_internal_export_distinguishes_old_citation_from_current_material(cases):
    case_id = cases.create('虚构版本案例')['id']
    path = cases.root / 'evidence.txt'
    path.write_text('虚构原件：金额35000元。', encoding='utf-8')
    cases.store.register(path.name)
    parse(cases.store, path.name)
    cases.link_materials(case_id, [path.name])
    note = cases.add_note(case_id, 'fact', '仅记录原件陈述。', citations=[
        {'path': path.name, 'quote': '金额35000元', 'chunk': 0}])
    citation = note['citations'][0]

    path.write_text('虚构新版：金额36000元。', encoding='utf-8')
    cases.store.register(path.name)
    parse(cases.store, path.name)
    cases.link_materials(case_id, [path.name])
    current = cases.materials(case_id)[0]
    text = word_text(api.export_case(case_id, 'versions.docx', note_ids=[note['id']]))
    old_section, current_section = text.split('当前关联材料版本', 1)

    assert (citation['sha256'] in old_section and current['sha256'] not in old_section
            and '引用版本：1' in old_section and '片段：0' in old_section
            and '记录时原文匹配：matched' in old_section and '金额35000元' in old_section
            and current['sha256'] in current_section and '版本 2' in current_section)


def test_client_export_contains_only_latest_client_body(cases, monkeypatch):
    case_id = cases.create('虚构客户案例')['id']
    monkeypatch.setattr('business_store.stamp', lambda: '2026-11-28T00:00:00.000000+00:00')
    cases.add_note(case_id, 'internal_note', '内部策略标记771。')
    ids = iter(['ffffffff-ffff-4fff-8fff-ffffffffffff', '00000000-0000-4000-8000-000000000001'])
    monkeypatch.setattr('business_store.uuid4', lambda: next(ids))
    older = cases.add_note(case_id, 'client_reply', '付款旧回复标记772。')
    latest = cases.add_note(case_id, 'client_reply', '您好，请补充付款凭证。', source='内部来源标记773')
    saved = api.export_case(case_id, 'client.docx', audience='client')
    text = word_text(saved)

    assert saved['note_ids'] == [latest['id']]
    assert ('您好，请补充付款凭证。' in text
            and all(marker not in text for marker in ('771', '772', '773', '当前关联材料版本')))
    selected = api.export_case(case_id, 'selected.docx', audience='client', note_ids=[older['id']])
    assert selected['note_ids'] == [older['id']] and '旧回复标记772' in word_text(selected)
    ordered = [older['id'], latest['id']]
    assert [cases.get(case_id, offset=offset, limit=1)['notes'][0]['id'] for offset in (1, 2)] == ordered
    assert [row['note_id'] for row in cases.search(case_id, '付款')['matches']] == ordered


def test_client_export_rejects_selected_internal_note(cases):
    from mcp.server.mcpserver.exceptions import ToolError
    cid = cases.create('虚构客户导出隔离')['id']
    internal = cases.add_note(cid, 'internal_note', '内部策略不可导出')
    client = cases.add_note(cid, 'client_reply', '您好，请补材料。')
    with pytest.raises(ToolError, match='客户版只能'):
        api.export_case(cid, audience='client', note_ids=[client['id'], internal['id']])


def test_export_uses_one_current_record_snapshot_despite_correction(cases, monkeypatch):
    cid = cases.create('导出快照')['id']
    first = cases.add_note(cid, 'timeline', '旧日期记录')
    for number in range(105):
        cases.add_note(cid, 'todo', f'任务{number}唯一标记')
    original_get = cases.get
    def correct_between_pages(*args, **kwargs):
        page = original_get(*args, **kwargs)
        if page['next_offset'] is not None:
            cases.add_note(cid, 'timeline', '新日期记录', supersedes=first['id'])
        return page
    monkeypatch.setattr(cases, 'get', correct_between_pages)
    text = word_text(api.export_case(cid, filename='snapshot.docx'))
    assert all(f'任务{number}唯一标记' in text for number in range(105))
    assert ('旧日期记录' in text) != ('新日期记录' in text)


def test_card_refuses_restored_same_id_with_different_content_or_sources_before_writing(cases):
    from mcp.server.mcpserver.exceptions import ToolError
    cid = cases.create('独立恢复')['id']
    note = cases.add_note(cid, 'review', '意见正文')
    expected = {k: note[k] for k in ('id', 'kind', 'source', 'citations', 'warnings', 'content_sha256')}
    for column, replacement in [('source', '另一条来源'), ('content', '恢复后不同正文')]:
        with cases.db() as db:
            db.execute(f'UPDATE legal_notes SET {column}=? WHERE id=?', (replacement, note['id']))
        with pytest.raises(ToolError, match='已变化'):
            api.export_case(cid, note_ids=[note['id']], expected_note=expected)
        assert not (cases.root/'drafts').exists()
        with cases.db() as db:
            db.execute(f'UPDATE legal_notes SET {column}=? WHERE id=?', (note[column], note['id']))
    assert note['content'] in word_text(api.export_case(cid, note_ids=[note['id']], expected_note=expected))


def test_concurrent_same_filename_exports_each_keep_their_own_receipt(cases):
    cid = cases.create('并行导出')['id']
    notes = [cases.add_note(cid, 'review', marker) for marker in ('方案甲', '方案乙', '方案丙', '方案丁')]
    barrier = threading.Barrier(len(notes))
    def export(note):
        barrier.wait(timeout=10)
        return api.export_case(cid, '同名.docx', note_ids=[note['id']])
    with ThreadPoolExecutor(max_workers=len(notes)) as pool:
        receipts = list(pool.map(export, notes))
    assert len({receipt['path'] for receipt in receipts}) == len(notes)
    for note, receipt in zip(notes, receipts):
        assert note['content'] in word_text(receipt)
        assert receipt['sha256'] == sha256(Path(receipt['path']).read_bytes()).hexdigest()

def test_knowledge_reference_export_requires_current_case_and_unchanged_note_proof(cases):
    from types import SimpleNamespace
    case_id=cases.create('合成来源范围')['id']
    content='“逐字合成原句。” LAW:'+'e'*64
    note=cases.add_note(case_id,'fact',content)
    args=(case_id,'evidence.docx','internal',[note['id']])
    for project,digest in [('different',note['content_sha256']),(case_id,'0'*64)]:
        ctx=SimpleNamespace(request_context=SimpleNamespace(meta={'qxExportEvidence':{'project':project,'notes':{note['id']:digest}}}))
        with pytest.raises(Exception,match='本地引用'):api.export_case(*args,ctx=ctx)
    with pytest.raises(Exception,match='本地引用'):api.export_case(*args)
    ctx=SimpleNamespace(request_context=SimpleNamespace(meta={'qxExportEvidence':{'project':case_id,'notes':{note['id']:note['content_sha256']}}}))
    assert content in word_text(api.export_case(*args,ctx=ctx))
