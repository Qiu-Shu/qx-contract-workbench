"""Regression for source-first review of compound contractual duties."""
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import business_server
from business_store import CaseStore
from contract_obligations import obligation_review
from grounded_extraction import ground_case_extractions
from reader import parse


class ObligationReviewTest(unittest.TestCase):
    def test_timed_service_levels_keep_the_contract_scope_and_each_complete_condition(self):
        header='（三）运维服务标准'
        basis='运维服务标准应符合平台原厂的企业级服务要求。'
        first='每周七天技术支持，三十分钟内响应，四小时内到场。'
        second='平台故障报修后六小时内恢复，无法恢复的，提供备用设备。'
        third='二十日内同一部件反复故障时，须于三日内更换同型设备。'
        lines=[header,'1.'+basis,'2.'+first,'3.'+second,'4.'+third[:-2],third[-2:],'四、签字']
        numbered='\n'.join(f'[P008-L{i:03d}] '+s for i,s in enumerate(lines,1))
        for text in ('\n'.join(lines),numbered):
            levels=[x for x in obligation_review([{'ordinal':0,'text':text}]).get('literal_clauses',[]) if x['mechanism']=='service_level']
            self.assertEqual([x['text'] for x in levels],[first,second,third])
            for x in levels:
                self.assertEqual(x['scope']['text'],basis)
                self.assertEqual(text[x['scope']['start']:x['scope']['end']],basis)
            self.assertEqual(text[levels[0]['start']:levels[0]['end']],first)
        for bad in [numbered.replace(header,'（三）可选运维服务标准'),numbered.replace(header,'以下套餐任选其一：\n'+header),
                    numbered.replace('1.'+basis,'□ '+basis),numbered.replace(header,'（三）项目价格')]:
            self.assertFalse([x for x in obligation_review([{'ordinal':0,'text':bad}]).get('literal_clauses',[]) if x['mechanism']=='service_level'])
        # No source proof for an unqualified assertion when an exception follows or the relevant part is blank.
        for bad in ['1.接到报修后__小时内响应。','1.接到报修后七小时内响应。\n但节假日除外。','1.建议在四小时内到场。',
                    '1.无须在四小时内到场。','1.可选：五小时内恢复。','1.每月十日提交报告。',
                    '2.5小时内响应。','1.'+basis+'\n2.5小时内响应。']:
            self.assertFalse([x for x in obligation_review([{'ordinal':0,'text':header+'\n'+bad}]).get('literal_clauses',[]) if x['mechanism']=='service_level'])

    def test_separate_page_quotes_require_a_complete_prohibition_and_numbered_continuity(self):
        head = '受托方不得将委托方交付的设计'
        tail = '资料披露给第三方或用于其他项目。'
        text = f'[P008-L019] 第三条 资料使用\n[P008-L020] 数据由委托方移交。{head}\n[P009-L001] — 9 —\n[P009-L002] {tail}\n[P009-L003] 第四条 费用'
        result = obligation_review([{'ordinal':0,'text':text}])
        [pair] = result['literal_continuations']
        self.assertEqual((pair['text'],pair['group'],pair['mechanism']), (head+tail,'confidentiality','information_use'))
        self.assertEqual([(s['paragraph_id'],s['text'],text[s['start']:s['end']]) for s in pair['spans']],
                         [('P008-L020',head,head),('P009-L002',tail,tail)])
        self.assertFalse(result.get('literal_clauses'))
        for bad in [text.replace('— 9 —','— 8 —'),text.replace('P009-L002','P011-L002'),
                    text.replace('P009-L002','P009-L003'),text.replace(head,'□ ' + head),
                    text.replace('第三条 资料使用','以下两种任选一种：'),text.replace('。'+head,'，如验收通过，'+head),
                    text.replace('第三方或用于其他项目。','第三方或用于其他项目，但'),text.replace('第四条 费用','但经批准可以例外。'),
                    text.replace(tail,'甲方不得将资料披露给第三方。')]:
            with self.subTest(bad=bad):
                self.assertFalse(obligation_review([{'ordinal':0,'text':bad}]).get('literal_continuations'))

    def test_stated_tax_price_is_only_a_populated_form_field(self):
        sentence='固定总价合同。约定的含税服务费用为：人民币（大写）元（陆万叁仟元）。'
        text='[A-03] 第三条 费用\n[A-04] 固定单价合同。含税单价为：人民币（大写）元（元）。\n[A-05] '+sentence
        [row]=obligation_review([{'ordinal':0,'text':text}])['literal_clauses']
        self.assertEqual((row['context_only'],row['mechanism'],row['amount'],row['qualifier']),
                         (True,'stated_amount_field','陆万叁仟元','含税服务费用为：人民币（大写）元（陆万叁仟元）'))
        self.assertEqual(text[row['start']:row['end']],sentence)
        for bad in [sentence.replace('陆万叁仟元','元'),sentence.replace('含税','未税'), '示例：'+sentence,
                    sentence.replace('。约定','。\n[X-08] 约定'),sentence.replace('陆万叁仟元','陆万叁仟元或捌万元')]:
            self.assertFalse(obligation_review([{'ordinal':0,'text':bad}]).get('literal_clauses'))

    def test_literal_clauses_are_complete_typed_spans_and_preserve_review_cues(self):
        text = ('[P001-L001] 第六条 交割\n[P001-L002] 剩余押金在保管期届满后由受托方无息退还委托方。\n'
                '[P001-L003] 2．受托方收到经委托人签署的确认书后，应 —\n'
                '[P001-L004] (a) 办理登记；及\n[P001-L005] (b) 在七日内将登记后的确认书交回委托人。\n'
                '[P001-L006] 第七条 计费\n[P001-L007] 1．清单项目的数量调整的，按清单载明的单价结算。\n'
                '[P001-L008] 2．双方应另行签订信息保密协议，明确保密期限及违约责任。\n'
                '[P001-L009] 3．本附表自双方签署之日起生效。')
        chunk = {'ordinal':1,'text':text}
        result = obligation_review([chunk])
        rows = result['literal_clauses']
        self.assertEqual({r['group'] for r in rows},{'payment','delivery','price','confidentiality','term'})
        for row in rows:
            raw = text[row['start']:row['end']]
            self.assertEqual(''.join(line.split('] ',1)[-1].strip() for line in raw.splitlines()), row['text'])
        self.assertTrue(any('办理登记；及(b)' in r['text'] for r in rows))
        self.assertTrue(any(r.get('kind')=='conditional_effect' for r in result['candidates']))

    def test_direct_extracts_do_not_promote_options_examples_partial_sentences_or_broken_pages(self):
        texts = [
            '□ 以下方案：\n双方须另行签署保密协议，明确义务与期限。',
            '仅供参考的示例：\n双方须另行签署保密协议，明确义务与期限。',
            '剩余押金在保管期届满后由受托方无息返回委托方，但仅在',
            '[P001-L006] 剩余押金在保管期届满后由受托方无息返还委托方\n[P002-L001] — 2 —\n[P002-L002] 另指定的人。',
            '[P001-L006] 剩余押金在保管期届满后由受托方无息\n[P002-L001] 返还委托方。',
            '双方须另行签署保密协议，明确义务与期限。但该安排仅为备选，尚未确定。',
            '可供参考的附件写道：“双方须另行签署保密协议。”',
            '本条所列示例不代表双方须另行签署保密协议。',
            '请在以下两种安排中任选一种：\n1.1双方须另行签署保密协议。',
            '双方须另行签署保密协议吗？',
        ]
        for text in texts:
            with self.subTest(text=text):
                self.assertFalse(obligation_review([{'ordinal':0, 'text':text}]).get('literal_clauses'))

    def test_independent_child_clause_and_price_sentence_have_their_own_location(self):
        text=('[H-L001] 9.5其他约定\n[H-L002] 费用按报价结算，不再浮动。\n'
              '[H-L003] (b) 当月汇率为负数时则相应调减；及\n'
              '[H-L004] (c) 买方有权要求卖方支付以下款项 — (i) 货款差额；及\n'
              '[H-L005] (ii) 因卖方违反约定引致的损害赔偿。')
        rows=obligation_review([{'ordinal':0,'text':text}])['literal_clauses']
        self.assertEqual([(r['mechanism'],r['start']) for r in rows],
                         [('price_basis',text.index('费用按')),('recoverable_damages',text.index('(c)'))])

    def test_an_embedded_qualification_is_only_supplied_to_complete_its_existing_finding(self):
        source='受托方应确认检验结果（检验结果以双方签认的记录为准，如双方另有约定，从其约定），并承担检验费。'
        rows=obligation_review([{'ordinal':0,'text':source}])['literal_clauses']
        [row]=rows
        self.assertEqual((row['group'],row['mechanism'],row['context_only']),('acceptance','stated_qualifier',True))
        self.assertEqual((row['text'],row['qualifier']),(source,'检验结果以双方签认的记录为准，如双方另有约定，从其约定'))
        other=source.replace('（检验结果','（修订日期')
        self.assertFalse(obligation_review([{'ordinal':0,'text':other}]).get('literal_clauses'))

    def test_material_read_exposes_chain_before_model_selects_claims(self):
        text = ('第一条 合作内容\n[P002-L010] 2．受托方负责按委托人的要求制作样品，\n'
                '[P002-L011] 交委托人核定，并在核定后按期完成生产和保养。\n'
                '[P002-L012] 3．总价由双方确认。')
        chunk = {'ordinal': 7, 'location': '第二页', 'text': text}
        with patch.object(business_server, 'cases') as cases:
            cases.read_material.return_value = {'chunks': [chunk]}
            self.assertNotIn('obligation_review', business_server.read_case_material('id', '文档.pdf'))
            result = business_server.read_case_material('id', '文档.pdf', contract_review=True)
        review = result['obligation_review']
        [row] = review['candidates']
        self.assertEqual(row['chunk'], 7)
        self.assertEqual(row['text'], '2．受托方负责按委托人的要求制作样品，交委托人核定，并在核定后按期完成生产和保养。')
        self.assertIn('[P002-L011]', text[row['start']:row['end']])
        self.assertNotIn('3．', text[row['start']:row['end']])
        self.assertEqual(obligation_review([chunk], [{'status':'matched', 'start':row['start'],
            'end':row['end']}])['candidates'], [])
        self.assertEqual(len(obligation_review([chunk], [{'status':'matched', 'start':row['start'],
            'end':row['end']-5}])['candidates']), 1)

    def test_heading_introduces_unmarked_tasks_across_paragraphs_and_semicolons(self):
        chunks = [
            {'ordinal': 0, 'text': '第二条 承运人义务'},
            {'ordinal': 1, 'text': '（一）收取货物；核对箱封；交接后向托运人发送凭证。'},
            {'ordinal': 2, 'text': '第三条 价格\n对价为七元，同时列入估值。\n日期：春季；秋季。'},
        ]
        [row] = obligation_review(chunks)['candidates']
        self.assertEqual(row['heading'], chunks[0]['text'])
        self.assertEqual(row['text'], chunks[1]['text'])
        self.assertEqual(row['chunk'], 1)

    def test_prices_definitions_dates_options_and_plain_lists_do_not_establish_a_duty(self):
        chunk = {'ordinal': 3, 'text': '甲方地址：南路；北路。\n'
                 '交付物包括报告、表格及附录。\n甲方有权访问资料，并可保留备份。\n'
                 '乙方已提供清单，并已提交发票。\n□ 乙方负责生产，并提供样品。'}
        self.assertEqual(obligation_review([chunk])['candidates'], [])

    def test_per_piece_limit_is_explicit_and_source_stays_available(self):
        chunk = {'ordinal': 2, 'text': '\n'.join(f'{i}．受托方负责提交材料，并提供副本。' for i in range(1,14))}
        review = obligation_review([chunk])
        self.assertGreater(review['omitted_in_preview'], 0)
        self.assertEqual(len(review['candidates']) + review['omitted_in_preview'], 13)

    def test_conditional_effects_keep_source_scope_and_actual_offsets(self):
        chunk = {'ordinal': 8, 'text': '[X-01] 第六条 交割安排\n'
                 '[X-02] 保管款在交割完成后，由保管人\n[X-03] 退还出资方。\n'
                 '[X-04] 附件一：《点收表》\n[X-05] 本清单自双方盖章之日起生效。\n'
                 '[X-06] 如获准查阅档案，则记入访客台账。\n'
                 '[X-07] □ 合作期满后由受托人退还设备。'}
        found = obligation_review([chunk])['candidates']
        self.assertEqual([(r.get('kind'), r['text']) for r in found], [
            ('conditional_effect', '保管款在交割完成后，由保管人退还出资方。'),
            ('conditional_effect', '本清单自双方盖章之日起生效。')])
        self.assertIn('[X-03]', chunk['text'][found[0]['start']:found[0]['end']])

    def test_receipt_of_counted_goods_is_a_completed_fact(self):
        source = '[M-03] 受托方确认已收到样本三份\n[M-04] 李华 __________\n'
        lines = ['若乙方确认收到四件器材，则办理移交。','受托方应确认已收到三件样品。',
                 '受托方尚未确认收到五件样品。','受托方承诺收到货款后签收样品。',
                 '受托方确认收到   件样本。','□ 受托方确认收到三件样本。']
        chunk = {'ordinal': 4, 'text': source + '\n'.join(lines)}
        [row] = obligation_review([chunk])['candidates']
        self.assertEqual((row['kind'],row['text']),('acknowledged_delivery','受托方确认已收到样本三份'))
        self.assertEqual(chunk['text'][row['start']:row['end']],row['text'])

    def test_receipt_amount_and_right_extension_keep_only_their_clause(self):
        chunk = {'ordinal': 7, 'text': '[X-01] 甲方确认收到履约保证金\n[X-02] 人民币 12,300 元\n'
                 '[X-03] 乙方确认收到货款\n[X-04] 第三方估价为四万元。\n'
                 '[X-05] (a) 连续两个使用期，每期三年。换言之，受托方有权取得下一期使用权。\n'
                 '[X-06] (b) 乙方有权申请续约，具体方案由双方另行协商。'}
        rows = obligation_review([chunk])['candidates']
        self.assertEqual([(r['kind'],r['text']) for r in rows],[
            ('acknowledged_payment','甲方确认收到履约保证金人民币 12,300 元'),
            ('continuing_right','(a) 连续两个使用期，每期三年。换言之，受托方有权取得下一期使用权。')])

    def test_a_split_right_never_loses_its_condition_or_exception(self):
        for boundary in ('，但仅在已清偿', '；', '，从而可以继续使用设备，但只在'):
            tail = '全部欠款且取得担保人同意时方可行使。'
            head = '承租人有权续租三年' + boundary
            chunks = [{'ordinal': 0, 'text': head}, {'ordinal': 1, 'text': tail}]
            self.assertEqual(obligation_review(chunks)['candidates'], [])
            whole = {'ordinal': 0, 'text': head + tail}
            [candidate] = obligation_review([whole])['candidates']
            self.assertEqual(candidate['text'], whole['text'])

    def test_preview_leaves_room_for_distinct_effects_within_the_same_piece(self):
        documents = [f'承运人逾期交付第{i}批，须赔偿买方一百元。' for i in range(1, 6)]
        documents += ['受托方负责核对货物，并在验收后提供签收回单。',
                      '使用许可自交接完成后生效。','修订清单自双方签署后生效。']
        chunk = {'ordinal': 1, 'text': '\n'.join(documents)}
        result = obligation_review([chunk])
        self.assertEqual(len(result['candidates']), 6)
        self.assertEqual(result['omitted_in_preview'], 2)
        retained = [r['text'] for r in result['candidates']]
        self.assertTrue(all(s in retained for s in documents[-3:]))
        self.assertTrue(all(chunk['text'][r['start']:r['end']] == r['text'] for r in result['candidates']))

    def test_prohibition_using_an_unstated_object_keeps_its_antecedent(self):
        previous = '甲方交付的样品仅限在厂内检测。'
        clause = '未经甲方同意，乙方不得挪作他用。'
        [row] = obligation_review([{'ordinal': 0, 'text':previous + clause}])['candidates']
        self.assertEqual(row['text'], previous + clause)
        self.assertEqual(obligation_review([{'ordinal':0,'text':clause}])['candidates'], [])

    def test_review_of_selected_claims_finds_unsubmitted_source_without_recording_it(self):
        duty = '承运人负责接收货物，并在交接后提供签收凭证。'
        with TemporaryDirectory() as folder:
            workspace = Path(folder)
            cases = CaseStore(workspace)
            cid = cases.create('虚构运输约定')['id']
            path = workspace / '运单.txt'
            path.write_text('运费为十元。' + duty, encoding='utf8')
            cases.store.register(path.name)
            parse(cases.store, path.name)
            cases.link_materials(cid, [path.name])
            view = cases.read_material(cid, path.name)
            args = (cases, cid, path.name, view['sha256'], view['chunks'][0]['ordinal'])
            price = {'label':'价格', 'quote':'运费为十元。'}
            self.assertNotIn('obligation_review', ground_case_extractions(*args, [price]))
            result = ground_case_extractions(*args, [dict(price, claim=price['quote'])])
            self.assertEqual(result['obligation_review']['candidates'][0]['text'], duty)
            self.assertEqual(result['extractions'][0]['status'], 'matched')
            self.assertEqual(len(result['extractions']), 1)
            self.assertFalse(cases.get(cid)['notes'])

    def test_grounding_returns_checked_literals_even_without_a_preview_candidate(self):
        with TemporaryDirectory() as folder:
            workspace = Path(folder)
            cases = CaseStore(workspace)
            cid = cases.create('虚构设备租赁')['id']
            path = workspace / '设备清单.txt'
            path.write_text('型号为甲型。费用按报价结算。', encoding='utf8')
            cases.store.register(path.name)
            parse(cases.store,path.name)
            cases.link_materials(cid,[path.name])
            view = cases.read_material(cid,path.name)
            result = ground_case_extractions(cases,cid,path.name,view['sha256'],view['chunks'][0]['ordinal'],
                                            [{'label':'型号','claim':'型号为甲型。','quote':'型号为甲型。'}])
            self.assertEqual(result['obligation_review']['candidates'],[])
            self.assertEqual([row['text'] for row in result['obligation_review']['literal_clauses']],['费用按报价结算。'])
