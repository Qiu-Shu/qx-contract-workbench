import asyncio
from docx import Document
import pytest

from business_store import CaseStore
from reader import parse
from source_bound_registers import save_source_bound_register


def prepare(tmp_path, excerpts):
    store = CaseStore(tmp_path)
    case_id = store.create('独立虚构专项案')['id']
    entries = []
    for i, (field, quote) in enumerate(excerpts):
        name = f'材料{i}.txt'
        (tmp_path / name).write_text(quote, encoding='utf-8')
        store.store.register(name)
        parse(store.store, name)
        store.link_materials(case_id, [name])
        view = store.read_material(case_id, name)
        entries.append({'field': field, 'citation': {
            'path': name, 'quote': quote, 'sha256': view['sha256'], 'chunk': 0}})
    return store, case_id, entries


@pytest.mark.parametrize('domain,key,excerpts,conditional,missing_key', [
    ('corporate', 'vote', [('agenda', '议题为采购泵件。'), ('votes', '表决栏记载一票同意。'),
        ('participants', '另一名到场者为观察员。')], '只能确认一票同意，需查表决门槛。', 'signature'),
    ('compliance', 'implementation', [('scope', '限定南厂试用。'), ('implementation', '业务称已完成。'),
        ('acceptance', '抽检表记载待复验。')], '业务自报完成与抽检待复验分别保留。', 'deadline'),
    ('ip', 'roles', [('asset_type', '项目代号竹石。'), ('claimant', '顾问乙来函主张享有该权利。'),
        ('registered_holder', '旧证记载登记人为甲。')], '乙的主张与旧证记载分列，需补转让记录。', 'current_status'),
])
def test_review_and_counterevidence_survive_reopen_and_word_export(
        tmp_path, monkeypatch, domain, key, excerpts, conditional, missing_key):
    import business_server as api
    store, case_id, entries = prepare(tmp_path, excerpts)
    groups = [{'subject_entry': 0, 'entries': [0, 1, 2]}]
    review = [{'subject_entry': 0, 'checks': [{'key': key, 'source_entries': [1],
        'counter_entries': [2], 'assessment': conditional}]}]
    result = save_source_bound_register(store, case_id, domain, entries,
                                        source_groups=groups, specialty_review=review)
    checks = {c['key']: c for c in result['specialty_review'][0]['checks']}
    assert checks[key]['source_entries'] == [1] and checks[key]['counter_entries'] == [2]
    assert not checks[key]['verified']
    assert not checks[missing_key]['source_entries'] and not checks[missing_key]['assessment']
    store = CaseStore(tmp_path)
    note = store.read_note(case_id, result['id'], limit=16000)
    monkeypatch.setattr(api, 'cases', store)
    monkeypatch.setattr(api.material_server, 'store', store.store)
    word = api.export_case(case_id, note_ids=[result['id']])
    document = '\n'.join(p.text for p in Document(word['path']).paragraphs)
    for body in (note['content'], document, result['user_summary']):
        assert conditional in body
        assert excerpts[1][1] in body and excerpts[2][1] in body
        assert '材料1.txt' in body and '材料2.txt' in body
        assert '待核' in body
    assert not result['legal_verified']


def test_missing_decision_cannot_be_archived_as_a_negative_outcome(tmp_path, monkeypatch):
    import business_server as api
    store, cid, entries = prepare(tmp_path, [
        ('agenda', '转让议案已送交股东会。本批未附股东会决议。'),
        ('decision', '采购议题的会议记录明确载明董事会未通过采购议案。未附表决票。')])
    review = [{'subject_entry': 0, 'checks': [{'key': 'effect', 'source_entries': [0],
               'assessment': '本批未附股东会决议，故尚未形成有权机关决定，更谈不上生效。'}]},
              {'subject_entry': 1, 'checks': [{'key': 'vote', 'source_entries': [1],
               'assessment': '会议记录明确载明董事会未通过采购议案，需另核表决票。'}]}]
    args = dict(specialty_review=review, document_type='minutes', filename='转让来源纪要.docx')
    with pytest.raises(ValueError, match='摘录.*材料范围'):
        save_source_bound_register(store, cid, 'corporate', entries, **args)
    assert not store.get(cid)['total_notes']
    assert not list(tmp_path.rglob('*.docx'))
    conditional = '材料只证明送交。股东会是否另行审议、作出决定并生效待核，需调取股东会档案。'
    review[0]['checks'][0]['assessment'] = conditional
    result = save_source_bound_register(store, cid, 'corporate', entries, **args)
    assert '来源纪要' in result['user_summary'] and '正文与本次内部底稿一致' not in result['user_summary']
    assert conditional not in '\n'.join(p.text for p in Document(result['path']).paragraphs)
    note = store.read_note(cid, result['id'], limit=16000)
    monkeypatch.setattr(api, 'cases', store)
    monkeypatch.setattr(api.material_server, 'store', store.store)
    word = api.export_case(cid, note_ids=[result['id']], audience='internal', filename='内部分析.docx')
    for body in (result['user_summary'], note['content'], '\n'.join(p.text for p in Document(word['path']).paragraphs)):
        assert conditional in body and review[1]['checks'][0]['assessment'] in body


def test_filed_document_and_scope_of_missing_records_require_the_right_citations(tmp_path):
    store, cid, entries = prepare(tmp_path, [
        ('agenda', '第三议题的议案已提交。'), ('signature', '随附正本载有两名监票人的签字。'),
        ('mandate', '移交清单列有送达回执。仅旧年度签字页未入卷。')])
    check = {'key': 'effect', 'source_entries': [0, 1], 'assessment': '通知、正本及送达回执未入卷。'}
    review = [{'subject_entry': 0, 'checks': [check]}]
    for assessment, error in [
            ('通知、正本及送达回执未入卷。', '未入卷'),
            ('现有回执可证明送达。', '回执.*2'),
            ('回执本身未入卷。', '未入卷')]:
        check['assessment'] = assessment
        with pytest.raises(ValueError, match=error):
            save_source_bound_register(store, cid, 'corporate', entries, specialty_review=review)
    assert not store.get(cid)['total_notes']
    check.update(source_entries=[0, 1, 2],
                 assessment='随附正本载有两名监票人的签字。移交清单列有送达回执。仅旧年度签字页未入卷。'
                            '其余签字页是否另行保存待核；可调取签字页与回执原件。')
    result = save_source_bound_register(store, cid, 'corporate', entries, specialty_review=review)
    assert check['assessment'] in result['user_summary']


@pytest.mark.parametrize('error', ['outside_group', 'invented_quote', 'no_sources', 'unrecognized_key', 'duplicate_key', 'unknown_group'])
def test_invalid_or_unattributed_review_is_never_archived(tmp_path, error):
    store, cid, entries = prepare(tmp_path, [('agenda', '只讨论议题甲。'), ('votes', '议题乙两票赞成。')])
    check = {'key': 'vote', 'source_entries': [0], 'assessment': '该议题表决记录待补。'}
    review = [{'subject_entry': 0, 'checks': [check]}]
    groups = [{'subject_entry': 0, 'entries': [0]}, {'subject_entry': 1, 'entries': [1]}]
    if error == 'outside_group': check['counter_entries'] = [1]
    if error == 'invented_quote': entries[0]['citation']['quote'] = '股东一致同意'
    if error == 'no_sources': check['source_entries'] = []
    if error == 'unrecognized_key': check['key'] = 'passed'
    if error == 'duplicate_key': review[0]['checks'].append(check)
    if error == 'unknown_group': review[0]['subject_entry'] = 10
    error_hint = r'subject_entry=0.*vote.*1.*source_groups' if error == 'outside_group' else None
    with pytest.raises(ValueError, match=error_hint):
        save_source_bound_register(store, cid, 'corporate', entries, source_groups=groups, specialty_review=review)
    assert store.get(cid)['total_notes'] == 0


def test_two_topics_can_explicitly_cite_the_same_previously_unassigned_roster(tmp_path):
    store, cid, entries = prepare(tmp_path, [
        ('roster', '当期董事为钟青、陈禾。'), ('agenda', '事项丙审议加装棚架。'),
        ('agenda', '事项丁讨论场地续租。')])
    groups = [{'subject_entry': i, 'entries': [i]} for i in (1, 2)]
    reviews = [{'subject_entry': i, 'checks': [{'key': 'roster', 'source_entries': [0],
        'assessment': '本期名册记载钟青、陈禾，须另核本议题的出席和投票。'}]} for i in (1, 2)]
    result = save_source_bound_register(store, cid, 'corporate', entries, source_groups=groups, specialty_review=reviews)
    assert [r['additional_entries'] for r in result['specialty_review']] == [[0], [0]]
    assert all(r['checks'][0]['source_entries'] == [0] for r in result['specialty_review'])
    assert '两项表决均通过' not in result['user_summary']


def test_reviews_alone_define_source_groups_with_shared_dates_and_missing_receipt(tmp_path):
    store, cid, entries = prepare(tmp_path, [
        ('scope', '北区参加试点。'), ('submission', '业务组已寄送报告。'), ('evidence_status', '未附收件证明。'),
        ('feedback_deadline', '咨询期限另行通知。')])
    review = [{'subject_entry': 0, 'checks': [{'key': 'submission', 'source_entries': [1], 'counter_entries': [2],
               'assessment': '业务组已寄送，收件待核。'}]},
              {'subject_entry': 3, 'checks': [{'key': 'deadline', 'source_entries': [3],
               'assessment': '新日期待核。'}]}]
    result = save_source_bound_register(store, cid, 'compliance', entries, specialty_review=review)
    assert [g['entries'] for g in result['grouping']['groups']] == [[0, 1, 2], [3]]
    assert result['specialty_review'][0]['checks'][4]['counter_entries'] == [2]


def test_ip_report_only_uses_dates_from_the_current_status_evidence(tmp_path):
    store, cid, entries = prepare(tmp_path, [('asset_type', '虚构装置软件。'),
        ('date_context', '核查截至2028年12月14日，这一天没有取得官方登记结果。')])
    check = {'key': 'current_status', 'source_entries': [1], 'assessment': '截至本次核查（2028-12-09），当前状态待核。'}
    review = [{'subject_entry': 0, 'checks': [check]}]
    groups = [{'subject_entry': 0, 'entries': [0, 1]}]
    with pytest.raises(ValueError, match=r'current_status.*2028-12-09'):
        save_source_bound_register(store, cid, 'ip', entries, source_groups=groups, specialty_review=review)
    assert store.get(cid)['total_notes'] == 0
    check['assessment'] = '截至本次核查（2028-12-14），当前状态待核。'
    result = save_source_bound_register(store, cid, 'ip', entries, source_groups=groups, specialty_review=review)
    assert not result['rule_cards']
    assert '外观设计' not in store.read_note(cid, result['id'], limit=16000)['content']


def test_existing_register_keeps_its_previous_output_without_specialty_review(tmp_path):
    store, cid, entries = prepare(tmp_path, [('agenda', '材料记载一个议题。')])
    result = save_source_bound_register(store, cid, 'corporate', entries)
    assert '专项核对' not in store.read_note(cid, result['id'])['content']
    assert '专项核对' not in result['user_summary']


def test_stdio_exports_exact_specialty_note_and_returns_a_bound_receipt(tmp_path):
    from check_business_mcp import call, client
    excerpts = [('asset_type', '虚构专利标识松果。'), ('claimant', '乙来函主张该权利，未附转让文本。')]
    store, cid, entries = prepare(tmp_path, excerpts)

    async def run():
        async with client('business_server.py', store.root) as legal:
            tools = {tool.name: tool.input_schema for tool in (await legal.list_tools()).tools}
            assert 'RegisterCheck' in tools['save_source_bound_register']['$defs']
            result = await call(legal, 'save_source_bound_register', case_id=cid, domain='ip', entries=entries,
                                source_groups=[{'subject_entry': 0, 'entries': [0, 1]}],
                                specialty_review=[{'subject_entry': 0, 'checks': [{
                                    'key': 'roles', 'source_entries': [1], 'assessment': '乙的来函记载其主张，变更链待核。'}]}])
            assert result['delivery']['notes'][0]['id'] == result['id']
            assert result['delivery']['summary'] == result['user_summary']
            note = await call(legal, 'read_case_note', case_id=cid, note_id=result['id'])
            doc = await call(legal, 'export_case', case_id=cid, note_ids=[result['id']], audience='internal')
            body = '\n'.join(p.text for p in Document(doc['path']).paragraphs)
            assert '乙的来函记载其主张，变更链待核。' in note['content'] and note['content'] in body
            assert doc['note_versions'] == result['delivery']['notes']
    asyncio.run(run())
