"""Public upload/review checks using only independent fictional text."""
import json
from pathlib import Path
import re

import pytest
import privacy

GOLD=json.loads((Path(__file__).resolve().parents[1]/'experiments/candidate-admission/privacy-docling-fixtures.json').read_text(encoding='utf-8'))['privacy']


def upload(tmp_path, text, **options):
    source=tmp_path/'fictional.txt'
    source.write_text(text,encoding='utf-8',newline='')
    original=source.read_bytes()
    result=privacy.prepare_upload(str(source),str(tmp_path/'vault'),review=True,**options)
    assert result['status']=='ready',result
    review=json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    safe=Path(result['safe_path']).read_text(encoding='utf-8')
    inverse={item['token']:item['original'] for item in review['replacements']}
    restored=re.sub(r'【脱敏-[^】]+】',lambda match:inverse[match.group()],safe)
    assert restored==text
    assert source.read_bytes()==original
    assert review['original_text']==text
    return result,review,safe


@pytest.mark.parametrize('mode',['standard','deep'])
def test_explicit_receipt_and_transfer_contexts_hide_people_not_roles_or_facts(tmp_path,mode):
    text=('完全虚构：周景澄已签收材料，签收日期2026年12月1日，数量12份。\n'
          '完全虚构：沈沐言将8000元转交给许清禾，双方于2026年12月2日签字。\n'
          '客户已签收材料。工作人员将8000元转交给收款人。周三已签收材料。\n'
          '原告应承担举证责任，被告应在15日内答辩，法院应依法审理。\n'
          '本合同约定向东运输，平安送达，费用1000元，付款比例20%。')
    result,review,safe=upload(tmp_path,text,privacy_mode=mode)
    for name in ('周景澄','沈沐言','许清禾'):
        assert name not in safe
        assert name not in json.dumps(result,ensure_ascii=False)
    assert {item['original'] for item in review['replacements']}=={'周景澄','沈沐言','许清禾'}
    for fact in ('8000元','2026年12月1日','12份','2026年12月2日','客户已签收材料',
                 '工作人员将8000元转交给收款人','周三已签收材料','原告','被告','法院','15日','向东','平安','1000元','20%'):
        assert fact in safe


@pytest.mark.parametrize('mode',['standard','deep'])
def test_ocr_name_whitespace_and_company_suffix_restore_the_exact_original_span(tmp_path,mode):
    text=('完全虚构：姓名：林晓\n岚。联系人：许 清 禾。周 景 澄先生已签收。\n'
          '甲方：青屿合成设备有限\n公司。乙方：映川合成技术有限 公司。\n'
          '姓名：林晓\n金额：900元。姓名：\n地址：测试路。\n'
          '日期：2026-12-03，比例3.5%。普通学校；技术服务\n学校。')
    _,review,safe=upload(tmp_path,text,privacy_mode=mode)
    expected={'林晓\n岚','许 清 禾','周 景 澄','青屿合成设备有限\n公司','映川合成技术有限 公司','林晓','测试路'}
    assert {item['original'] for item in review['replacements']}==expected
    assert '岚' not in safe and '清' not in safe and '澄' not in safe and '有限' not in safe
    for fact in ('先生已签收','金额：900元','姓名：\n地址：','2026-12-03','3.5%','普通学校','技术服务\n学校'):
        assert fact in safe


def test_shared_dictionary_recognizes_ocr_variants_without_losing_their_exact_spacing(tmp_path):
    _,first,first_safe=upload(tmp_path,'姓名：林晓\n岚。甲方：青屿合成设备有限\n公司。',context_id='fictional-case',privacy_mode='deep')
    _,second,second_safe=upload(tmp_path,'林晓岚已到场。青屿合成设备有限公司付款8000元。',context_id='fictional-case')
    assert '林晓岚' not in second_safe and '青屿合成设备有限公司' not in second_safe
    _,third,third_safe=upload(tmp_path,'林 晓 岚已到场。林晓\n岚已到场。',context_id='fictional-case')
    assert '林' not in third_safe and '岚' not in third_safe
    tokens=lambda review:{entry['original']:entry['token'] for entry in review['replacements']}
    assert tokens(first)['林晓\n岚']==tokens(third)['林晓\n岚']
    assert tokens(first)['林晓\n岚']!=tokens(second)['林晓岚']
    assert tokens(third)['林 晓 岚']!=tokens(second)['林晓岚']
    assert '8000元' in second_safe
    # Reusing another case is opt-in; no name context means no inference in a different dictionary.
    _,_,isolated=upload(tmp_path,'林晓岚已到场。',context_id='another-case')
    assert isolated=='林晓岚已到场。'
    final=privacy.finalize_review(str(tmp_path/'vault'),third['document_id'],third['review_token'],third_safe)
    assert final['status']=='ready'
    assert Path(final['safe_path']).read_text(encoding='utf-8')==third_safe


@pytest.mark.parametrize('sample',GOLD,ids=lambda sample:sample['id'])
@pytest.mark.parametrize('mode',['standard','deep'])
def test_unchanged_frozen_gold_entities_and_facts_through_upload(tmp_path,sample,mode):
    _,review,safe=upload(tmp_path,sample['text'],privacy_mode=mode)
    assert {item['original'] for item in review['replacements']}==set(sample['entities'])
    assert review['replacement_count']==len(sample['entities'])
    for value in sample['preserve']:
        assert value in safe


@pytest.mark.parametrize('mode',['standard','deep'])
def test_contexts_do_not_promote_common_words_dates_or_roles_to_people(tmp_path,mode):
    text=('申请已签收材料。费用已签收材料。陈述已签收材料。许多企业将8000元转交给甲方。\n'
          '许多人已签收材料。王经理已签收材料。周末已签收材料。\n'
          '周一将8000元转交给王主管。工作人员已签收材料。收款人已签收材料。\n'
          '总价1234567890123456元，比例20%，2026-11-12至2027-11-12。')
    _,review,safe=upload(tmp_path,text,privacy_mode=mode)
    assert safe==text
    assert review['replacement_count']==0


def test_explicit_names_and_their_existing_dictionary_are_not_revoked_by_context_exclusions(tmp_path):
    _,first,_=upload(tmp_path,'姓名：向东。联系人：平安。姓名：周一。',context_id='confirmed-names')
    assert {item['original'] for item in first['replacements']}=={'向东','平安','周一'}
    _,later,safe=upload(tmp_path,'向东、平安、周一已到场。',context_id='confirmed-names')
    assert later['replacements']==first['replacements']
    for name in ('向东','平安','周一'):
        assert name not in safe


def test_ocr_line_breaks_do_not_join_new_fields_or_ordinary_next_line_text(tmp_path):
    text='姓名：林晓\n年龄：18岁。姓名：林晓\n付款。姓名：林晓\n签收。姓名：林晓\n岚。'
    _,review,safe=upload(tmp_path,text)
    assert {item['original'] for item in review['replacements']}=={'林晓','林晓\n岚'}
    for fact in ('年龄：18岁','\n付款。','\n签收。'):
        assert fact in safe


def test_title_name_limit_does_not_absorb_thanks_or_meeting_verbs(tmp_path):
    text='感谢周景澄先生，会见林晓岚女士。'
    _,_,safe=upload(tmp_path,text)
    assert safe==text
    upload(tmp_path,'姓名：周景澄。姓名：林晓岚。',context_id='known-titles')
    _,review,safe=upload(tmp_path,text,context_id='known-titles')
    assert {item['original'] for item in review['replacements']}=={'周景澄','林晓岚'}
    assert '感谢' in safe and '会见' in safe and '先生' in safe and '女士' in safe


def test_ocr_name_crossing_the_reader_chunk_boundary_remains_complete_and_reversible(tmp_path):
    text='普通说明，'*799+'姓名：林晓\n岚。金额900元，2026年12月3日。'
    _,review,safe=upload(tmp_path,text)
    assert {item['original'] for item in review['replacements']}=={'林晓\n岚'}
    assert safe.count('普通说明，')==799
    assert '金额900元，2026年12月3日。' in safe


@pytest.mark.parametrize('numbering',['一、','二.','三)','四）','五．','（六）','a.'])
def test_ocr_name_does_not_absorb_the_next_numbered_paragraph(tmp_path,numbering):
    text=f'姓名：朱宁\n{numbering}付款安排：12000元。'
    _,review,safe=upload(tmp_path,text)
    assert {item['original'] for item in review['replacements']}=={'朱宁'}
    assert f'\n{numbering}付款安排：12000元。' in safe


@pytest.mark.parametrize('comma',['，',','])
def test_ocr_name_final_character_before_a_comma_is_still_part_of_the_name(tmp_path,comma):
    text=f'姓名：朱宁\n一{comma}付款金额12000元。'
    _,review,safe=upload(tmp_path,text)
    assert {item['original'] for item in review['replacements']}=={'朱宁\n一'}
    assert f'{comma}付款金额12000元。' in safe


def test_existing_name_dictionary_does_not_absorb_numbered_paragraphs(tmp_path):
    upload(tmp_path,'姓名：朱宁一。',context_id='numbered-paragraphs')
    text='姓名：朱宁\n一、付款安排：12000元。'
    _,review,safe=upload(tmp_path,text,context_id='numbered-paragraphs')
    assert {item['original'] for item in review['replacements']}=={'朱宁'}
    assert '\n一、付款安排：12000元。' in safe


@pytest.mark.parametrize('table,words', [
    ('姓名,业务摘要\n沈小竹,完成验收\n周子明,收货', ['沈小竹', '周子明']),
    ('姓名,项目,金额\n沈小竹,合成项目,8400', ['沈小竹']),
    ('业务摘要,账户名\n完成验收,沈小竹', ['沈小竹']),
    ('姓名,沈小竹\n申请人,周子明', ['沈小竹', '周子明']),
])
def test_custom_columns_keep_headers_and_mask_names(tmp_path, table, words):
    source = tmp_path / '合成清单.tsv'
    source.write_text(table.replace(',', '\t'), encoding='utf-8')
    result = privacy.prepare_upload(str(source), str(tmp_path/'vault'), review=True)
    review = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    assert {r['original'] for r in review['replacements']} == set(words)
    assert not any(word in review['safe_text'] for word in words)


@pytest.mark.parametrize('escaped', [False, True])
def test_json_attachment_preserves_fields_and_original_spelling(tmp_path, escaped):
    contacts = [{'申请人（自然人）': '沈小竹', '家庭住址': '合成街15号', '联系电话': '01088889999',
                 '银行账号': '770001112233', '金额': 770001112233, '备注': '材料待补'},
                {'姓名': '李明', '身份证号': '', '金额': 8400, '业务日期': '2026-11-10'}]
    text = json.dumps({'列表': contacts}, indent='\t', ensure_ascii=escaped)
    source = tmp_path / '合成清单.json'
    source.write_text(text, encoding='utf-8', newline='')
    result = privacy.prepare_upload(str(source), str(tmp_path/'vault'), review=True)
    review = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    assert review['original_text'] == text
    expected = text
    for value in ('沈小竹', '合成街15号', '01088889999', '770001112233', '李明'):
        literal = json.dumps(value, ensure_ascii=escaped)[1:-1]
        token = next(r['token'] for r in review['replacements'] if r['original'] == literal)
        expected = expected.replace('"' + literal + '"', '"' + token + '"')
    assert review['safe_text'] == expected
    assert source.read_bytes() == text.encode()


def test_labeled_natural_person_and_registered_address(tmp_path):
    text = '申请人（自然人）：沈小竹，户籍地址：青苔路11号。申请人（自然人）：____。'
    _, _, safe = upload(tmp_path, text)
    assert '沈小竹' not in safe and '青苔路11号' not in safe
    assert safe.endswith('申请人（自然人）：____。')


def test_long_csv_note_does_not_block_redaction(tmp_path):
    import csv
    source = tmp_path / '合成清单.csv'
    before = csv.field_size_limit()
    note = 'a ' * 66000
    source.write_text(f'姓名,备注\n沈小竹,"{note}"', encoding='utf-8')
    result = privacy.prepare_upload(str(source), str(tmp_path/'vault'), review=True)
    assert csv.field_size_limit() == before
    assert result['status'] == 'ready'
    text = Path(result['safe_path']).read_text(encoding='utf-8')
    assert '沈小竹' not in text and note in text


@pytest.mark.parametrize('mode', ['standard', 'deep'])
@pytest.mark.parametrize('ext', ['docx', 'xlsx', 'csv', 'tsv'])
def test_contact_table_upload_and_review_preserve_headers_facts_and_original(tmp_path, mode, ext):
    source = tmp_path / ('合成清单.' + ext)
    rows = [['姓名', '银行账号', '住址', '电话', '金额', '日期', '备注'],
            ['张筱琪', '77665544332211', '月云街128号', '13888000000', '3000元', '2026-12-01', '甲,乙'],
            ['林恒海', '777222345543', '月云街129号', '13999000000', '5000元', '2026-12-03', '保留'],
            ['待填写', '____', '________', '', '20%', '2026-12-05', '未签收']]
    if ext == 'docx':
        from docx import Document
        doc = Document()
        table = doc.add_table(rows=len(rows), cols=len(rows[0]))
        for row, values in zip(table.rows, rows):
            for cell, value in zip(row.cells, values):
                cell.text = value
        doc.save(source)
    elif ext == 'xlsx':
        import xlsxwriter
        with xlsxwriter.Workbook(source) as book:
            sheet = book.add_worksheet('通讯录')
            for index, values in enumerate(rows):
                sheet.write_row(index, 0, values)
    else:
        import csv
        rows[1][2] = '月云街128号,合成楼'
        with source.open('w', encoding='utf-8', newline='') as stream:
            csv.writer(stream, delimiter=',' if ext == 'csv' else '\t', lineterminator='\n').writerows(rows)
    original = source.read_bytes()
    vault = str(tmp_path / 'vault')
    result = privacy.prepare_upload(str(source), vault, privacy_mode=mode, review=True)
    assert result['status'] == 'ready', result
    preview = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    mapping = {r['original']: r['token'] for r in preview['replacements']}
    assert set(mapping) == set(rows[1][:4] + rows[2][:4])
    expected = preview['original_text']
    for original_value, token in mapping.items():
        expected = expected.replace(original_value, token)
    assert preview['safe_text'] == expected
    approved = expected + '\n合成复核补充'
    final = privacy.finalize_review(vault, preview['document_id'], preview['review_token'], approved)
    assert final['status'] == 'ready'
    assert Path(final['safe_path']).read_text(encoding='utf-8') == approved
    assert source.read_bytes() == original


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_contact_format_variants_preserve_exact_spans_and_amounts(tmp_path, mode):
    values = ['１３８００１３８０００', '138\u00a00013\u00a08001', '138\u200b0080\u200b8800', '138 0013\n8010',
              '（010）85556666', '02112345678', '１１０１０１１９９００３０７１２３Ｘ', '６２２２０２１１２２３３４４５５６',
              'sender@example.test']
    text = ('手机：' + '；手机：'.join(values[:4]) + '。\n'
            f'座机：{values[4]}，传真：{values[5]}。身份证号码：{values[6]}；收款账号：{values[7]}。\n'
            '我方邮箱sender@example.test请查收。\n'
            f'金额：{values[0]}元，编号：02111112222，日期：2026-12-03。')
    _, review, safe = upload(tmp_path, text, privacy_mode=mode)
    assert {item['original'] for item in review['replacements']} == set(values)
    assert '我方邮箱【脱敏-' in safe and '】请查收' in safe
    assert safe.endswith(f'金额：{values[0]}元，编号：02111112222，日期：2026-12-03。')


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_additional_explicit_legal_roles_and_name_titles(tmp_path, mode):
    text = ('委托人：赵明，代理人：陈静；收件人：周一鸣。委托诉讼代理人：卢沐青。\n'
            '联系人：李明先生。收款人：孙玥。委托人：________。受托人：待填写。')
    _, review, safe = upload(tmp_path, text, privacy_mode=mode)
    assert {item['original'] for item in review['replacements']} == {'赵明','陈静','周一鸣','卢沐青','李明','孙玥'}
    assert '先生。' in safe and '委托人：________。受托人：待填写。' in safe


def test_bank_fields_and_numbered_lines_keep_nonidentifying_context(tmp_path):
    text = ('开户银行：合成星屿银行股份有限公司合成西城支行，账户名：李沐海。\n'
            '委托诉讼代理人：刘北辰、周舟。付款金额：17800元。\n'
            '账号：\n2026-12-13 签约。三项数量：138\n1234\n5678。')
    _, review, safe = upload(tmp_path, text)
    assert {item['original'] for item in review['replacements']} == {
        '合成星屿银行股份有限公司合成西城支行', '李沐海', '刘北辰', '周舟'}
    assert '开户银行：' in safe and '付款金额：17800元' in safe
    assert safe.endswith('账号：\n2026-12-13 签约。三项数量：138\n1234\n5678。')


def test_tabular_fields_stop_at_cell_edges_even_with_additional_columns(tmp_path):
    text = ('序号\t姓名\t行业\t住址\t银行账号\t金额\n'
            '1\t赵宜国\t金融\t岁月公寓\t13822000123\t13822000123\n'
            '\n姓名：吕晓\t付款\t地址：木槿路8号\t20400元\n'
            '地址：\t\t金额\t14700')
    _, review, safe = upload(tmp_path, text)
    assert {item['original'] for item in review['replacements']} == {
        '赵宜国', '岁月公寓', '13822000123', '吕晓', '木槿路8号'}
    assert safe.startswith('序号\t姓名\t行业\t住址\t银行账号\t金额\n')
    assert safe.count('13822000123') == 1 and '】\t13822000123\n' in safe
    assert '】\t付款\t地址：' in safe and '】\t20400元' in safe and safe.endswith('地址：\t\t金额\t14700')


def test_labeled_phone_variants_keep_separate_header_cells_and_wrapped_names(tmp_path):
    text = ('姓名\t行业\t联系电话\n张落兰\t合成测试\t02112345678\n'
            '住址\t林中巷15号\t联系电话\t01088888888\n'
            '姓名：黄\t霞。电话：1380013\n8855。手机：+86 1370013\n5363。')
    _, review, safe = upload(tmp_path, text)
    assert {item['original'] for item in review['replacements']} == {
        '张落兰', '02112345678', '林中巷15号', '01088888888', '黄\t霞', '1380013\n8855', '+86 1370013\n5363'}
    assert safe.startswith('姓名\t行业\t联系电话\n') and '\t合成测试\t' in safe


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_evidence_and_bank_headers_are_not_values(tmp_path, mode):
    text = ('交易日期\t对方户名\t对方账号\t余额\n'
            '2026-04-08\t陶月竹\t700103510023\t700103510023\n'
            '序号\t证人姓名\t证件号码\t证明目的\n'
            '07\t韦立冬\t990105 19950824 520X\t按时交付')
    _, review, safe = upload(tmp_path, text, privacy_mode=mode)
    assert {r['original'] for r in review['replacements']} == {
        '陶月竹', '700103510023', '韦立冬', '990105 19950824 520X'}
    assert safe.count('700103510023') == 1 and '】\t700103510023\n' in safe
    assert '2026-04-08' in safe and '按时交付' in safe


def test_parties_with_role_labels_and_empty_roles(tmp_path):
    text = ('授权代表：范孟竹。签收人：李欣园。提供人：孙立夏。证人：杨新秋、陆广南。\n'
            '付款人：于鸣。持有人：冉晨阳。证件号：990108-19960404-953X。\n'
            '签收人：待确认。证人：不详。证明目的：如期履行。')
    _, review, safe = upload(tmp_path, text)
    assert {r['original'] for r in review['replacements']} == {
        '范孟竹', '李欣园', '孙立夏', '杨新秋', '陆广南', '于鸣', '冉晨阳', '990108-19960404-953X'}
    assert safe.endswith('签收人：待确认。证人：不详。证明目的：如期履行。')


def test_reference_numbers_are_not_phone_numbers_without_contact_evidence(tmp_path):
    text = ('合同编号：13800009012。电话：13800009012。运单号：13900008012。'
            '交易流水号：13800007012。订单号：13800006012。账号：13800005012。')
    _, _, safe = upload(tmp_path, text, custom_terms=['13800006012'])
    for value in ('13800009012', '13800005012', '13800006012'):
        assert value not in safe
    assert '运单号：13900008012。交易流水号：13800007012。' in safe


def test_prior_phone_is_not_revealed_by_a_reference_label(tmp_path):
    upload(tmp_path, '联系电话：13800004115。', context_id='fictional-phone')
    _, _, safe = upload(tmp_path, '合同编号：13800004115。', context_id='fictional-phone')
    assert '13800004115' not in safe


def test_same_mobile_with_different_format_remains_private(tmp_path):
    text = '交易流水号：１３８０００００５５６。联系手机：+86 138 0000 0556。'
    _, _, safe = upload(tmp_path, text, context_id='one')
    assert '１３８０００００５５６' not in safe and '138 0000 0556' not in safe
    _, _, later = upload(tmp_path, '订单号：13800000556。', context_id='one')
    assert '13800000556' not in later


def test_balance_and_amount_columns_with_units(tmp_path):
    text = ('对方户名\t对方账号\t交易金额（元）\n冷晓川\t713002155003\t13800003129\n'
            '银行账号：713002155003，账户余额：713002155003。')
    _, _, safe = upload(tmp_path, text)
    assert '冷晓川' not in safe and '13800003129' in safe
    assert safe.count('713002155003') == 1 and safe.endswith('账户余额：713002155003。')


def test_evidence_status_is_not_a_person_and_deep_honors_preserve_bonus(tmp_path):
    text = ('证人：拒绝出庭。提供人：尚未确定。签约人：邵晨露。\n'
            '企业获得3200元奖金并荣获市级服务金奖。')
    _, _, safe = upload(tmp_path, text, privacy_mode='deep')
    assert safe.startswith('证人：拒绝出庭。提供人：尚未确定。')
    assert '邵晨露' not in safe and '市级服务金奖' not in safe
    assert '获得3200元奖金' in safe
