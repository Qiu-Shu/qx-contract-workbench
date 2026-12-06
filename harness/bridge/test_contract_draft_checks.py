import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from contract_obligations import obligation_review


def checks(lines):
    chunks=[{'ordinal':0,'text':'\n'.join(lines)}]
    return obligation_review(chunks).get('draft_checks',[])


class DraftChecksTest(unittest.TestCase):
    def test_live_html_menu_closed_in_next_read_uses_only_this_cases_preceding_receipts(self):
        import business_server
        from business_store import CaseStore
        from reader import parse

        with TemporaryDirectory() as tmp:
            cases=CaseStore(tmp)
            p=Path(tmp)/'公路协议.html'
            ps=['第一条 运输内容','1.运输方式','□公路： 。','□水运： 。','第二条 价款']
            p.write_text('<meta charset="utf-8">'+''.join(f'<p>{s}</p>' for s in ps),encoding='utf8')
            cases.store.register(p.name)
            parse(cases.store,p.name)
            with patch.object(business_server,'cases',cases):
                first=cases.create('案甲')['id']
                second=cases.create('案乙')['id']
                for cid in (first,second):
                    cases.link_materials(cid,[p.name])
                def read(cid,start,count):
                    return business_server.read_case_material(cid,p.name,start=start,limit=count,contract_review=True)
                old=read(first,0,4)
                self.assertFalse(old['obligation_review'].get('draft_checks'))
                boundary=read(first,4,1)
                menu,=boundary['obligation_review']['draft_checks']
                self.assertEqual([s['text'] for s in menu['spans']],ps[2:4])
                issued={c['ordinal']:c for c in old['chunks']}
                for s in menu['sections']+menu['spans']:
                    c=issued[s['chunk']]
                    self.assertTrue(c['read_id'])
                    self.assertEqual(c['text'][s['start']:s['end']],s['text'])
                self.assertFalse(read(second,4,1)['obligation_review'].get('draft_checks'))
    def test_closed_unselected_menu_keeps_all_fields_and_numbered_siblings(self):
        rows=['第一条 运输内容','1.运输方式','□公路： 。','□水运： 。','2.交付标准','1.双方应验收货物。']
        [menu]=[c for c in checks(rows) if c['kind']=='choice_set']
        self.assertEqual([s['text'] for s in menu['spans']],rows[2:4])
        self.assertEqual([s['text'] for s in menu['sections']],rows[:2])
        for variant in [rows[:4],rows[:3]+['☑水运： 。']+rows[4:],
                        rows[:3]+['其他见补充协议。']+rows[4:]]:
            self.assertFalse(any(c['kind']=='choice_set' for c in checks(variant)))

    def test_closed_clause_keeps_implicit_actor_exception_and_raw_offsets(self):
        rows=['第四条 承运方的权利与义务','2.承运方的义务','2.6保证货物单独存放（冷链货物除外），不得露天存放。',
              '2.7如设备起火，承运方应当采取必要救助措施并通知托运方。','第五条 费用结算']
        result=checks(rows)
        both=[c for c in result if c['spans'][0]['text'] in rows[2:4]]
        self.assertEqual(len(both),2)
        self.assertEqual(both[0]['sections'][-1]['text'],rows[1])
        for c in both:
            for s in c['sections']+c['spans']:
                self.assertEqual('\n'.join(rows)[s['start']:s['end']],s['text'])

    def test_unselected_superordinate_never_confirms_an_indented_duty(self):
        for head in ['□选用以下服务：','☑选用以下服务：','例如：','如选择本项：']:
            rows=['第一条 运输方式',head,'1.甲方应当提前报备车辆。','2.乙方不得露天存放。','第二条 价款']
            self.assertFalse(any(c['kind']=='clause' for c in checks(rows)))
        for title in ['第一条 可选服务','第一条 备选服务（未采用）','第一条 仅对续签适用的服务','1.备选服务（未采用）']:
            rows=['第一条 运输',title,'2.工作内容','1.甲方应当提前报备车辆。','2.乙方不得露天存放。','第二条 价款']
            if title.startswith('1.'):
                rows.remove('2.工作内容')  # It would be a new peer, outside the blocked subsection.
            self.assertFalse(any(c['kind']=='clause' for c in checks(rows)),title)

    def test_two_distinct_quality_commitments_retain_separate_exact_spans(self):
        rows=['三、质量保证：','1.供货方保证交付的货物均为原装正品。',
              '2.供货方应按照本合同约定提供维修服务。',
              '3.供货方保证交付的货物符合国家相关标准，并在出厂前完成检测。','四、运输：']
        quality=[c for c in checks(rows) if c['group']=='acceptance']
        self.assertEqual(len(quality),1)
        self.assertEqual([s['text'] for s in quality[0]['spans']],[rows[1],rows[3]])

    def test_adjacent_pdf_pages_retain_separate_locations_and_no_unread_gap(self):
        first=['第一条 承运方的义务','1.承运方应持有效的道路运输证、']
        second=['驾驶证。','第二条 价款']
        def page(n,lines):
            text='\r\n'.join(lines)
            return dict(page=n,ordinal=n*1000000,text=text,location=f'page:{n}:native:chars:0-{len(text)}')
        live=obligation_review([page(1,first),page(2,second)]).get('draft_checks',[])
        annotated=checks([f'[P00{n}-L{i:03d}] '+line for n,rows in [(1,first),(2,second)] for i,line in enumerate(rows,1)])
        for result in [live,annotated]:
            self.assertEqual([s['text'] for s in result[0]['spans']],[first[-1],second[0]])
        self.assertFalse(obligation_review([page(1,first),page(3,second)]).get('draft_checks'))

    def test_later_conditional_or_supplement_does_not_cancel_completed_prior_terms(self):
        term='1.订货要求：供货方提供样品供采购方参考，采购方书面下订单，订单内容包括品名、数量及包装要求。'
        for later in ['关于包装的其他约定如下：','□如选用以下服务：','如货物另行投保：']:
            rows=['第一条 交付内容',term,later,'。','第二条 价款']
            self.assertEqual([c['spans'][0]['text'] for c in checks(rows)],[term])
