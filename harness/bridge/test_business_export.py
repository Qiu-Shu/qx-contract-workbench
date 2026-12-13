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
            and '引用版本：1' in old_section and '正文第 1 至' in old_section
            and '记录时原文核对：已匹配' in old_section and '金额35000元' in old_section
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
    assert Path(saved['path']).parent == cases.root / 'drafts' / case_id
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


def test_same_named_exports_and_audits_are_separated_by_case(cases):
    from draft_review import save_review_audit
    for marker in ('甲', '乙'):
        cid = cases.create(marker)['id']
        cases.add_note(cid, 'internal_note', marker)
        result = api.export_case(cid, '工作稿.docx')
        assert Path(result['path']) == cases.root / 'drafts' / cid / '工作稿.docx'
        audit = save_review_audit(cases, cid, [dict(label='核对', original=marker, replacement='待核',
                                                      reason='资料缺失', citations=[])])
        assert Path(audit['internal_path']).parent == cases.root / 'drafts' / cid


def test_first_case_directory_survives_a_competing_drafts_creation(cases, monkeypatch):
    import ntpath
    if not hasattr(ntpath, '_getfinalpathname'):
        pytest.skip('Windows path resolution')
    cid = cases.create('首次并发导出')['id']
    note = cases.add_note(cid, 'review', '合成意见')
    drafts = cases.root / 'drafts'
    original = ntpath._getfinalpathname
    created = []
    def resolve(name):
        try:
            return original(name)
        except FileNotFoundError:
            # Simulate a concurrent export creating only the parent while Path.resolve is running.
            if not created and name in (str(drafts), str(drafts / cid)):
                drafts.mkdir()
                created.append(name)
            raise
    monkeypatch.setattr(ntpath, '_getfinalpathname', resolve)
    result = api.export_case(cid, '并行稿.docx', note_ids=[note['id']])
    assert created and Path(result['path']).parent == drafts / cid
    assert note['content'] in word_text(result)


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
    visible = word_text(api.export_case(*args,ctx=ctx))
    assert '逐字合成原句。' in visible and '法规出处待核对' in visible and 'LAW:' not in visible
    ref = 'LAW:'+'e'*64
    ctx.request_context.meta['qxExportEvidence']['labels'] = {note['id']:{ref:'《合成登记办法》第二条'}}
    assert '《合成登记办法》第二条' in word_text(api.export_case(*args,ctx=ctx))
    assert note['content'] == content


def test_export_formats_material_coordinates():
    from material_scan import location_label
    assert location_label({'location':'word/document.xml:body/tbl[2]/tr[3]/tc[1]/p[4]:chars:0-10'}) == 'Word 表格 2，第 3 行第 1 列，第 4 段'
    assert location_label({'location':'word/document.xml:/w:document/w:body/w:p[6]:chars:0-4'}) == 'Word 正文第 6 段'
    assert location_label({'location':'page:3:native:chars:2-8'}) == '第 3 页，第 3 至 8 个字符'
    assert location_label({'location':'text:10:chars:2-8'}) == '正文第 13 至 18 个字符'


def test_case_word_titles_are_readable_and_the_original_record_can_still_be_located(cases):
    cid=cases.create('例案')['id']
    first=cases.add_note(cid,'timeline','（2026）京01民终123号。',source='oral')
    second=cases.add_note(cid,'old_plugin_kind','已有正文',source='Alice (case team)')
    result=api.export_case(cid,note_ids=[first['id'],second['id']])
    doc=Document(result['path'])
    headings=[p.text for p in doc.paragraphs if p.style.name=='Heading 2']
    assert headings[:2]==['记录 1 · 时间线','记录 2 · 案件记录']
    text='\n'.join(p.text for p in doc.paragraphs)
    assert '记录来源：当事人口述' in text and 'Alice (case team)' in text and '（2026）京01民终123号。' in text
    assert first['id'] not in text and second['id'] not in text and 'old_plugin_kind' not in text
    names=doc.element.xpath('.//w:bookmarkStart/@w:name')
    assert names==['QxNote'+n['id'].replace('-','') for n in (first,second)]
    assert result['note_ids']==[first['id'],second['id']]


def test_word_draft_formats_citations_without_rewriting_examples_or_court_numbers(cases):
    from case_export_evidence import citation_text
    law = 'LAW:'+'a'*64
    case = 'CASE:'+'b'*64
    kb = 'KB:12345678-1234-1234-1234-123456789abc:2:'+'c'*12+':'+'d'*16
    href = 'http://127.0.0.1:5001/api/qx-knowledge/answer-evidence?reference=LAW%3A'+'a'*64
    example = f'示例：`{law}`'
    code = f'```text\n{case}\n```'
    relative=href.removeprefix('http://127.0.0.1:5001')
    external='https://court.example.invalid/case?no=123'
    assert citation_text(f'[{law}]({external})', {law:'《已核对法规》第二条'}) == f'[法规出处待核对]({external})'
    body = f'（2026）京01民终123号。 [**{law}**]({href})\n“已登记。” `{kb}`\n据案例 {case}\n{example}\n{code}\n| 引文 | `word/document.xml:body/p[3]:chars:0-12` |\n另见 {href}。和 [同一法条]({relative})。[法院网页]({external})'
    text = word_text(api.material_server.write_word_draft('显示.docx','引用',body))
    assert '（2026）京01民终123号。 法规出处待核对' in text and '“已登记。” 资料出处待核对' in text
    assert '据案例 案例出处待核对' in text and href not in text
    assert example in text and code in text and '| 引文 | Word 正文第 3 段 |' in text
    assert f'另见 法规出处待核对。和 同一法条。[法院网页]({external})' in text and '/api/qx-knowledge/' not in text


def test_media_scripts_and_printed_exports_project_the_same_source_without_rewriting_the_source_ledger():
    from io import BytesIO
    from types import SimpleNamespace
    from media.exports import render_files
    token='CASE:'+'e'*64
    speech='合成案例。 '+token
    shot=dict(script_segment_ids=['one'],shot_size='近景',camera_position='正面',estimated_duration_ms=3000,
              subject_action='',movement_intent='',lighting_note='',audio_note='',equipment_required=[],simple_alternative='')
    claim=dict(source_ref='source',evidence_quote=speech,law_name='',law_status='',applicability='',effective_at='')
    values={'project':{'title':'题目'},'script':{'segments':[{'id':'one','text':speech}],'titles':['题目'],'caption':'发布','cover_text':'封面'},
            'brief':{'audience':'律师','angle':'案例','pending':[speech],'claims':[claim]},
            'shooting_plan':{'shots':[shot],'shooting_checklist':[speech]},
            'source':dict(title='案例',url='https://court.example.invalid',published_at='',event_at='',fetched_at='',
                          content_origin='',content_scope='',verification='')}
    store=SimpleNamespace(load=lambda ref:{'value':values[ref if isinstance(ref,str) else ref.kind]})
    files=render_files(store,[SimpleNamespace(kind=kind) for kind in ('project','script','brief','shooting_plan')],'draft')
    for name in ('script.md','teleprompter.txt','brief.md','shooting_checklist.md','shot_list.csv'):
        assert '合成案例。 案例出处待核对' in files[name].decode('utf-8-sig') and token.encode() not in files[name]
    assert '合成案例。 案例出处待核对' in [p.text for p in Document(BytesIO(files['script.docx'])).paragraphs]
    assert token.encode() in files['sources.json'] and values['script']['segments'][0]['text']==speech
