import asyncio
import json
from pathlib import Path

import pytest
from docx import Document

from business_store import CaseStore
from check_business_mcp import call, client
from procedure_remedies import prepare_remedy
from source_bound_litigation import build_source_bound_litigation
from test_source_bound_litigation import link
from verified_delivery import attach_delivery


def test_legal_reasoning_and_counterevidence_reach_their_respective_word_files(tmp_path):
    fixture = Path(__file__).resolve().parents[1] / 'evals/practice-specialties/qx-litigation-drafting.json'
    materials = json.loads(fixture.read_text(encoding='utf-8'))['materials']
    cases = CaseStore(tmp_path)
    case_id = cases.create('独立虚构诉讼专项')['id']
    refs = [link(cases, case_id, item['name'], item['text']) for item in materials]
    # Text attachments preserve paragraphs as separate chunks. Use the actual parser positions.
    def cite(index, phrase):
        material = cases.read_material(case_id, refs[index]['path'])
        chunk = next(row for row in material['chunks'] if phrase in row['text'])
        return {**refs[index], 'chunk': chunk['ordinal'], 'quote': phrase}

    request = cite(0, '暂不主张利息')
    condition = cite(0, '联合验收通过后支付余款')
    support = cite(1, '已完成全部设备交付')
    counter = cite(1, '设备仍缺控制器')
    rule = cite(2, '买受人应当按照约定的时间支付价款')
    analysis = '原作者手稿：本案无任何法院文书，举证责任在原告。'
    memo = cases.add_note(case_id, 'legal_research_issue_memo', analysis, source='附件法源摘录',
                          citations=[condition, support, counter, rule])
    selected = [{'section': 'requests', 'citation': request}, {'section': 'facts', 'citation': counter}]
    options = dict(issues=[{'claim': request, 'supporting': [support], 'opposing': [counter], 'legal_basis': [rule]}],
                   claims=[{'request': request, 'issue_indices': [0]}],
                   legal_review={'research_note_id': memo['id'], 'procedure': {'route': 'civil_first_instance'},
                       'claims': [{'claim_index': 0, 'basis': 'sale_price',
                       'elements': [{'key': 'due', 'supporting': [condition], 'opposing': [counter]}]}]})
    def build():
        return build_source_bound_litigation(cases, case_id, 'civil_complaint', '起诉状.docx', selected, **options)

    result = build()
    draft, internal = ('\n'.join(p.text for p in Document(result[key]).paragraphs) for key in ('path', 'internal_path'))
    assert all(fragment in draft for fragment in ('暂不主张利息', '已完成全部设备交付', '设备仍缺控制器', '买受人应当按照约定的时间支付价款'))
    for document in (draft, internal):
        assert '若交付范围及约定的付款条件均能证实' in document
        assert '双方验收记录和付款流水' in document
    assert analysis not in internal + draft and memo['id'] in internal
    assert cases.read_note(case_id, memo['id'])['content'] == analysis
    assert all(part in result['case_material_analysis'] for part in ('设备仍缺控制器', '暂不主张利息', '论证条件', '双方验收记录'))
    assert all(phrase not in draft + internal for phrase in ('民法典第509、579', '民诉法第85', 'samr.gov.cn', 'ipc.court.gov.cn'))
    receipt = attach_delivery(cases, case_id, result)['delivery']
    assert receipt['notes'] == []
    assert {entry['path'] for entry in receipt['sources']} == {ref['path'] for ref in refs}
    assert result['ready_to_submit'] is False and result['legal_verified'] is False
    options['legal_review']['authority_scope'] = 'reference_guides'
    guide_result = build()
    assert '民法典第509、579' in guide_result['body_text'] and '民诉法第85' in guide_result['body_text']
    assert analysis in guide_result['internal_text'] and analysis not in guide_result['body_text']
    assert attach_delivery(cases, case_id, guide_result)['delivery']['notes'][0]['id'] == memo['id']
    foreign_memo = cases.add_note(cases.create('另案')['id'], 'legal_research_issue_memo', analysis)
    wrong_kind = cases.add_note(case_id, 'client_reply', '给客户的回信')
    for identifier in (foreign_memo['id'], wrong_kind['id']):
        options['legal_review']['research_note_id'] = identifier
        with pytest.raises(ValueError, match='争点'):
            build()
    cases.add_note(case_id, 'legal_research_issue_memo', '更正', supersedes=memo['id'])
    options['legal_review']['research_note_id'] = memo['id']
    with pytest.raises(ValueError, match='争点'):
        build()
    with pytest.raises(ValueError, match='变化'):
        attach_delivery(cases, case_id, guide_result)


def test_real_litigation_tool_delivers_the_selected_current_memo(tmp_path):
    cases = CaseStore(tmp_path)
    case_id = cases.create('诉讼入口联调')['id']
    ref = link(cases, case_id, '交付记录.txt', '验收需双方共同确认，尚待提供签字件。')
    reasoning = '应先取得验收记录再核付款条件；当前仅有合同约定。'

    async def run():
        async with client('business_server.py', tmp_path) as legal:
            live = next(t for t in (await legal.list_tools()).tools if t.name == 'build_source_bound_litigation')
            catalog = Path(__file__).resolve().parents[1] / 'plugins/lazy-mcp/catalogs/qx_legal.json'
            entry = next(t for t in json.loads(catalog.read_text(encoding='utf-8'))['tools'] if t['name'] == live.name)
            assert entry['inputSchema'] == live.input_schema
            assert entry['description'] == live.description
            note = await call(legal, 'record_case_note', case_id=case_id, kind='legal_research_issue_memo',
                              content=reasoning, citations=[ref])
            return await call(legal, live.name, case_id=case_id, document_type='civil_defense', filename='答辩草稿.docx',
                              excerpts=[{'section': 'facts', 'citation': ref}], legal_review={'research_note_id': note['id']})

    result = asyncio.run(run())
    assert len(result['delivery']['documents']) == 2
    assert reasoning not in result['internal_text'] + result['body_text']
    assert ref['quote'] in result['case_material_analysis'] and result['delivery']['notes'] == []


@pytest.mark.parametrize(('receipt', 'has_calendar_reference'), [
    ('案号：演示甲号。送达文书：民事判决书。收件人：原告。收到日期：2026-04-13。', True),
    ('案号：演示乙号。送达文书：民事判决书。收件人：原告。收到日期：2026-04-13。', False),
    ('案号：演示甲号。送达文书：开庭传票。收件人：原告。收到日期：2026-04-13。', False),
    ('案号：演示甲号。送达文书：民事判决书。收件人：被告。收到日期：2026-04-13。', False),
])
def test_conditional_appeal_date_belongs_to_the_selected_decision_and_recipient(receipt, has_calendar_reference):
    decision = '案号：演示甲号。一审判决。救济主体：原告。'
    def bind(text, include_context):
        return {'quote': text, 'context': text}
    review = prepare_remedy({'decision_kind': 'civil_judgment', 'actor': 'party',
                             'classification_citations': [decision], 'service_citation': receipt}, 'civil_appeal', bind)
    point = review['calendar_reference']
    assert bool(point) == has_calendar_reference
    if point:
        assert point['date'] == '2026-04-28'
    assert review['legal_deadline'] is None


def test_case_materials_only_does_not_supply_a_statutory_period_from_a_template():
    decision = '一审判决。救济主体：原告。'
    def bind(text, include_context):
        return {'quote': text, 'context': text}
    result = prepare_remedy({'decision_kind': 'civil_judgment', 'actor': 'party', 'classification_citations': [decision],
                             'service_citation': '收件人：原告。收到日期：2026-04-13。'}, 'civil_appeal', bind,
                            reference_guides=False)
    assert result['candidate_action'] == 'appeal'
    assert result['days'] is None and result['calendar_reference'] is None
    assert not result['official_sources'] and '民诉法第' not in result['text']
