"""Only the fixed words immediately beside a built-in field belong to its template."""
import pytest
from docx import Document

import docx_delivery as api


@pytest.mark.parametrize('key, fields, phrases', [
    ('contract-finance-engagement', {'反馈期限': '5个工作日内'}, ['甲方应在5个工作日内汇总']),
    ('contract-diligence-mandate', {'事实更正期限': '收件后五日以内'}, ['甲方应在收件后五日以内一次性']),
    ('contract-diligence-service', {'验收与更正期限': '十日内'}, ['甲方在十日内集中']),
    ('contract-diligence-agreement', {'初稿期限': '七日内', '反馈期限': '三日内', '定稿期限': '一天内'},
     ['乙方于七日内交付初稿', '甲方在三日内一次', '乙方于一天内交付定稿']),
    ('contract-corporate-joint-venture',
     {'注册资本': '人民币100万元', '甲方认缴额': '人民币60万元（大写人民币陆拾万元）',
      '乙方认缴额': '人民币40万元', '僵局协商期限': '一周内'},
     ['注册资本为人民币100万元', '甲方认缴人民币60万元（大写人民币陆拾万元）', '乙方认缴人民币40万元', '于一周内协商']),
    ('contract-arbitration-agreement', {'仲裁庭组成': '三名仲裁员组成'}, ['\n仲裁庭由三名仲裁员组成。']),
    ('contract-arbitration-agreement', {'仲裁庭组成': '由三名仲裁员组成'}, ['\n仲裁庭由三名仲裁员组成。']),
    ('contract-arbitration-agreement', {'仲裁庭组成': '仲裁庭由一名仲裁员组成。'}, ['\n仲裁庭由一名仲裁员组成。']),
    ('proc-arbitral-award-enforcement', {'申请附件': '附件：裁决书复印件1份'}, ['附件　裁决书复印件1份']),
    ('app-judgment-enforcement', {'附件': '附件: 判决书1份，另见附件二'}, ['附件　判决书1份，另见附件二']),
    ('proc-arbitration-defence', {'处理请求': '请求驳回全部仲裁请求。'}, ['据此，答辩人请求驳回全部仲裁请求。']),
    ('proc-arbitration-defence', {'处理请求': '请求仲裁庭驳回其请求。'}, ['据此，答辩人请求仲裁庭驳回其请求。']),
    ('proc-arbitration-defence', {'处理请求': '请求权人提交凭据。'}, ['据此，答辩人请求请求权人提交凭据。']),
    ('app-admin-enforcement', {'附件': '附件一：原件1份'}, ['附件　附件一：原件1份']),
    ('practice-civil-claim', {'证据和附件': '附件：签收单1份'}, ['证据和附件　附件：签收单1份']),
    ('dd-property-transfer', {'价款和付款路径': '人民币100万元，收款后五日内交接。'},
     ['人民币100万元，收款后五日内交接。']),
])
def test_registered_field_boundaries(tmp_path, key, fields, phrases):
    template, = api.list_templates(template_id=key)['templates']
    original = {**dict.fromkeys(template['input_fields'], '合成值'), **fields}
    for automatic in (False, True):
        data = original.copy()
        result = api.generate_template_document(tmp_path, key, key + '.docx', data, defer_formalities=automatic)
        body = '\n'.join(p.text for p in Document(result['path']).paragraphs)
        for phrase in phrases:
            assert phrase in body
        assert data == original
