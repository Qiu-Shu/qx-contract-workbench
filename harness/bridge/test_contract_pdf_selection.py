import unittest
from contract_pdf_selection import visual_fields, crossed, attach_pdf_selection


def form(rows):
    return [(s, [(i*10,y,i*10+9,y+10) for i in range(len(s))]) for s,y in rows]


class SelectionGeometryTests(unittest.TestCase):
    def test_fee_checklist_requires_an_instruction_intact_marks_and_consistent_nesting(self):
        from contract_pdf_checklist import checked_fee_lists
        values=['收费项目（在适用者前加上「✔」号）','(c) 承租人须按本条支付以下费用：',
                '[ ] 交通','[✓] 联络服务 –','[ ] 电话','[✓] 网络','(d) 双方另订支付期限。']
        def read(items, blocked=(), hidden=(), indented=(4,5)):
            lines=form([(v,140-20*i) for i,v in enumerate(items)])
            for i in indented:
                s,boxes=lines[i];lines[i]=(s,[(l+20,b,r+20,t) for l,b,r,t in boxes])
            return list(checked_fee_lists(lines,blocked,lambda i: i not in hidden))
        mark,=read(values)
        self.assertEqual(mark['options'],['未勾选：交通','已勾选：联络服务','未勾选：联络服务 / 电话','已勾选：联络服务 / 网络'])
        for altered in ([*values[:3],'[ ] 联络服务 –',*values[4:]], [*values[:4],'[×] 电话',*values[5:]],
                        ['其他说明',*values[1:]], [*values[:-1],'另页续列'],[*values[:3],'[✓] 联络服务',*values[4:]]):
            self.assertEqual(read(altered),[])
        self.assertEqual(read(values,blocked=[(0,99,200,103)]),[])
        self.assertEqual(read(values,hidden=[4]),[])
        self.assertEqual(read(values,indented=()),[])
    def test_exclusive_alternative_requires_complete_single_visible_strike(self):
        lines=form([('第3项（*删去不适用者）',70),('* 甲方案／乙方案',50)])
        hit=[(20,55),(48,55)]
        self.assertEqual(next(visual_fields(lines,[hit]))['retained'],'乙方案')
        self.assertEqual(next(visual_fields(lines,[[(60,55),(88,55)]]))['retained'],'甲方案')
        for paths in [[], [[(20,49),(48,49)]], [[(20,55),(38,55)]], [[(20,62),(48,42)]],
                      [hit,[(60,55),(88,55)]], [[(0,55),(100,55)]]]:
            with self.subTest(paths=paths):
                self.assertEqual(list(visual_fields(lines,paths)),[])
        self.assertEqual(list(visual_fields(form([('通常表格',70),('* 甲方案／乙方案',50)]),[hit])),[])
        self.assertEqual(list(visual_fields(form([('（*删去不适用者）',70),('签名：____________',50)]),[hit])),[])

    def test_a_heading_line_alone_does_not_cancel_a_list(self):
        rows=[('第2部分 *删去不适用者',100),('保修范围：两年 *',85),('使用人须缴付下列附加费用 —',65),
              ('[ ] 水源检测',45),('[ ] 运输',25),('[ ] 储存',5)]
        lines=form(rows)
        strike=[(20,70),(143,70)]
        slash=[(2,53),(137,4)]
        self.assertEqual(next(visual_fields(lines,[strike,slash]))['kind'],'struck_unchecked_list')
        for paths in [[strike], [slash], [[(20,64),(143,64)],slash], [strike,[(2,51),(130,43)]]]:
            with self.subTest(paths=paths):
                self.assertEqual(list(visual_fields(lines,paths)),[])
        self.assertEqual(list(visual_fields(form([*rows[:4],('[✓] 运输',25),rows[5]]),[strike,slash])),[])

    def test_missing_identity_and_historical_plaintext_do_not_create_visual_claims(self):
        class NeverOpen:
            def safe(self, *args):
                raise AssertionError('not a current native PDF receipt')
        for result in [{'chunks':[{}]}, {'path':'draft.txt'}, {'historical_snapshot':True,'path':'old.pdf'},
                       {'path':'scan.pdf','chunks':[{'page':1,'read_id':'a','text':'删去不适用者',
                            'location':'page:1:ocr:chars:0-6'}]}]:
            attach_pdf_selection(NeverOpen(), result)
            self.assertNotIn('pdf_selection_review',result)

    def test_the_preserved_field_must_be_independently_clear(self):
        choices=form([('*删去不适用者',90),('* 甲方案／乙方案 —',65),('须预告十日。',45)])
        strike=[(20,70),(48,70)]
        self.assertEqual(next(visual_fields(choices,[strike]))['retained'],'乙方案 —')
        self.assertEqual(list(visual_fields(choices,[strike,[(2,50),(46,50)]])),[])
        rows=[('*删去不适用者',100),('保修期：已填 *',85),('使用人须缴付下列附加费用 —',65),
              ('[ ] 水源检测',45),('[ ] 运输',25),('[ ] 储存',5)]
        fee_strokes=[[(20,70),(143,70)],[(2,53),(137,4)]]
        record=next(visual_fields(form(rows),fee_strokes))
        self.assertEqual(record['retained_lead'],rows[1][0])
        for path in [[(8,90),(60,90)],[(30,99),(60,84)]]:
            self.assertNotIn('retained_lead',next(visual_fields(form(rows),[*fee_strokes,path])))

