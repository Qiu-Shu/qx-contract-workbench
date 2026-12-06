from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from business_store import CaseStore
from reader import parse
from verified_contract_clauses import excerpt_claim, verify_contract_clauses


class VerifiedClausesTests(unittest.TestCase):
    def test_rendered_unfilled_fields_preserve_source_quotes_and_completed_values(self):
        def render(lines, kind='clause'):
            found = [('clause', str(i), {'text': s}, 0, len(s)) for i, s in enumerate(lines)]
            return excerpt_claim({'kind':kind}, found)
        choices = ['□清洁服务： \u00a0 。', '□采购服务：每周一次。']
        self.assertEqual(render(choices, 'choice_set'), '下列选项均未勾选。\n□清洁服务：〔未填写〕。\n□采购服务：每周一次。')
        self.assertEqual(render(['费用未付超过 日并经催告后超过','日仍未补足。']),
                         '费用未付超过〔未填写〕日并经催告后超过〔未填写〕日仍未补足。')
        self.assertEqual(render(['延误超过两','天的应通知。']), '延误超过两天的应通知。')
        self.assertEqual(render(['累计耗用超过','日均限额的应通知。']), '累计耗用超过日均限额的应通知。')

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.store = CaseStore(Path(work.name))
        self.case = self.store.create('补充条款')['id']

    def material(self, path, text):
        if path.endswith('.html'):
            text = '<html><head><meta charset="utf-8"></head><body>'+text+'</body></html>'
        (self.store.root/path).write_text(text, encoding='utf-8')
        self.store.store.register(path)
        parse(self.store.store, path)
        self.store.link_materials(self.case, [path])
        return self.store.read_material(self.case, path, issue_receipts=True)

    def test_all_source_positions_and_the_entire_numbered_copy_must_match(self):
        text = '双方须先协商一致，乙方方可转让。'
        wrong = '乙方无条件转让。'
        numbered = self.material('摘录.txt', '[H-L001] 合同条款\n[H-L002] '+text)
        self.material('归档.html', '<meta charset="utf-8"><main><p>合同条款</p><p>'+text+'</p></main>')
        source = dict(path=numbered['path'], version=1, sha256=numbered['sha256'])
        row = dict(key='delivery', value=wrong, source=source, paragraph_id='H-L002', quote=text,
                   source_quotes=[dict(location='H-L002', quote=text)])
        with self.store.db() as db:
            checked = verify_contract_clauses(self.store, db, self.case, [row])
            self.assertEqual(len(checked), 1)
            self.assertIn(text, checked[0]['verified_clause']['claim'])
            self.assertNotIn(wrong, checked[0]['verified_clause']['claim'])
            self.assertEqual(checked[0]['path'], '归档.html')
            self.assertEqual(verify_contract_clauses(self.store, db, self.case,
                [{**row, 'source_quotes':row['source_quotes']+[dict(location='H-L001', quote=text)]}]), [])
        self.material('另一版本.html', '<meta charset="utf-8"><main><p>合同条款</p><p><s>'+text+'</s></p></main>')
        with self.store.db() as db:
            self.assertEqual(verify_contract_clauses(self.store, db, self.case, [row]), [])

    def test_archive_uses_the_pdf_selected_branch_and_all_of_its_native_lines(self):
        path = self.store.root/'选择.pdf'
        path.write_bytes((Path(__file__).resolve().parents[2]/'tests/fixtures/task-pdf-v1/native-sales.pdf').read_bytes())
        self.store.store.register(path.name)
        parse(self.store.store,path.name)
        lines = ['*刪去不適用者','(b) * 不適用／使用者有權要求退款 —','須以書面通知供應商。']
        native = '\r\n'.join(lines)
        with self.store.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=? AND page=1',(native,path.name))
        self.store.link_materials(self.case,[path.name])
        read = self.store.read_material(self.case,path.name,issue_receipts=True)
        spans = [dict(start=native.index(s),end=native.index(s)+len(s),quote=s) for s in lines[1:]]
        mark = dict(kind='struck_alternative',anchor=0,lines=spans,dropped='不適用',retained='使用者有權要求退款 —',
                    retained_continuation=lines[2])
        row = dict(key='payment',kind='pdf_alternative',value='一律退款。',source=dict(path=path.name,version=1,sha256=read['sha256']),
                   source_quotes=[dict(role='clause',location='P001-L002',quote=lines[1])])
        def verify(db,marks,row=row):
            with patch('verified_contract_clauses.Original.prepare_pdf',lambda doc,pages:setattr(doc,'visual_selections',{'1':marks})):
                return verify_contract_clauses(self.store,db,self.case,[row])
        with self.store.db() as db:
            refs=verify(db,[mark])
            self.assertEqual([c['quote'] for c in refs],lines[1:])
            self.assertEqual([c['source_label'] for c in refs],['P001-L002','P001-L003'])
            self.assertIn('使用者有權要求退款',refs[0]['claim'])
            self.assertIn(lines[2],refs[0]['claim'])
            self.assertNotIn(row['value'],refs[0]['claim'])
            for rejected in ([],[mark,mark],[dict(mark,dropped=mark['retained'],retained='不適用')],
                             [dict(mark,retained_continuation=None)],[dict(mark,lines=[dict(spans[0],start=0),spans[1]])]):
                self.assertEqual(verify(db,rejected),[])
            self.assertEqual(verify(db,[mark],dict(row,source_quotes=[dict(role='clause',location='P001-L003',quote=lines[1])])),[])

    def test_pdf_fee_checklist_uses_native_options_and_exact_offsets_for_the_complete_group(self):
        path=self.store.root/'勾选.pdf'
        path.write_bytes((Path(__file__).resolve().parents[2]/'tests/fixtures/task-pdf-v1/native-sales.pdf').read_bytes())
        self.store.store.register(path.name)
        parse(self.store.store,path.name)
        lines=['费用（在适用者前加上「✔」号）','(a) 承租人须按本条支付以下费用：','[ ] 电话','[✓] 邮递','(b) 付款应另行结算。']
        native='\r\n'.join(lines)
        with self.store.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=? AND page=1',(native,path.name))
        self.store.link_materials(self.case,[path.name])
        read=self.store.read_material(self.case,path.name,issue_receipts=True)
        spans=[dict(start=native.index(s),end=native.index(s)+len(s),quote=s) for s in lines[:4]]
        mark=dict(kind='checked_fee_list',anchor=1,lines=spans,options=['未勾选：电话','已勾选：邮递'])
        anchor=dict(location='P001-L002',quote=lines[1],role='clause')
        row=dict(key='payment',kind='pdf_checked_fees',source=dict(path=path.name,version=1,sha256=read['sha256']),
                 source_quotes=[anchor],options=['已勾选：电话'],value='所有费用均应支付')
        with self.store.db() as db:
            def verify(marks,candidate):
                with patch('verified_contract_clauses.Original.prepare_pdf',lambda doc,pages:setattr(doc,'visual_selections',{'1':marks})):
                    return verify_contract_clauses(self.store,db,self.case,[candidate])
            refs=verify([mark],row)
            self.assertEqual([c['quote'] for c in refs],lines[:4])
            self.assertEqual(refs[0]['claim'],lines[1]+'\n原件勾选情况\n未勾选：电话\n已勾选：邮递')
            self.assertEqual(verify([],row),[])
            self.assertEqual(verify([mark,mark],row),[])
            self.assertEqual(verify([dict(mark,lines=[*spans[:3],dict(spans[3],start=0)])],row),[])
            self.assertEqual(verify([mark],dict(row,source_quotes=[dict(anchor,location='P001-L003')])),[])

    def test_a_blank_other_field_ends_only_at_a_new_pdf_schedule(self):
        path=self.store.root/'费用附件.pdf'
        path.write_bytes((Path(__file__).resolve().parents[2]/'tests/fixtures/task-pdf-v1/native-sales.pdf').read_bytes())
        self.store.store.register(path.name)
        parse(self.store.store,path.name,page_count=2)
        pages=[['附表一','[ ] 其他（请指明）：','(a) 乙方须另付培训费。'],
               ['附表二','(b) 如甲方已提交两份凭证，乙方须在九日内付款。']]
        with self.store.db() as db:
            for i,lines in enumerate(pages,1):
                db.execute('UPDATE chunks SET text=? WHERE path=? AND page=?',('\r\n'.join(lines),path.name,i))
        self.store.link_materials(self.case,[path.name])
        read=self.store.read_material(self.case,path.name,issue_receipts=True)
        source=dict(path=path.name,version=1,sha256=read['sha256'])
        def candidate(page,number):
            return dict(key='payment',source=source,source_quotes=[
                dict(location=f'P{page:03}-L{number:03}',quote=pages[page-1][number-1])])
        with self.store.db() as db, patch('verified_contract_clauses.Original.prepare_pdf',
                lambda doc,pages:setattr(doc,'visual_blocks',{'1':[],'2':[]})):
            refs=verify_contract_clauses(self.store,db,self.case,[candidate(1,3),candidate(2,2)])
            self.assertEqual([r['quote'] for r in refs],[pages[1][1]])
            # A checkbox gating an entire attachment outlives its page boundary.
            pages[0][1]='[ ] 选用本附件则：'
            db.execute('UPDATE chunks SET text=? WHERE path=? AND page=1',('\r\n'.join(pages[0]),path.name))
            self.assertEqual(verify_contract_clauses(self.store,db,self.case,[candidate(2,2)]),[])

    def test_struck_html_cannot_become_an_obligation(self):
        text = '乙方须另付一千元。'
        read = self.material('原件.html','<meta charset="utf-8"><p><del>'+text+'</del></p>')
        label = read['chunks'][0]['location']
        row = dict(key='payment', value=text, paragraph_id=label, quote=text,
                   source=dict(path=read['path'],sha256=read['sha256'],version=1),
                   source_quotes=[dict(location=label, quote=text)])
        with self.store.db() as db:
            self.assertEqual(verify_contract_clauses(self.store, db, self.case, [row]), [])

    def test_line_wrap_recovers_the_condition_and_actor_and_keeps_the_rate_blank(self):
        path = self.store.root/'跨行.pdf'
        fixture = Path(__file__).resolve().parents[2]/'tests/fixtures/task-pdf-v1/native-sales.pdf'
        path.write_bytes(fixture.read_bytes())
        self.store.store.register(path.name)
        parse(self.store.store, path.name)
        lines = ['第八条 服务责任', '(二)如交付的材料不符合要求，委托方有',
                 '权要求受托方承担价款 %的违约金。', '3、双方另行约定的事项：  。']
        with self.store.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=? AND page=1', ('\r\n'.join(lines),path.name))
        self.store.link_materials(self.case, [path.name])
        native = self.store.read_material(self.case,path.name,issue_receipts=True)
        copy = self.material('编号.txt','\n'.join(f'[P001-L{i:03}] '+line for i,line in enumerate(lines,1)))
        def row(read,i):
            return dict(key='breach',source=dict(path=read['path'],version=1,sha256=read['sha256']),
                        source_quotes=[dict(location=f'P001-L{i+1:03}',quote=lines[i])])
        with self.store.db() as db, patch('verified_contract_clauses.Original.prepare_pdf',
                lambda doc,pages: setattr(doc,'visual_blocks',{'1':[]})):
            for read in (native,copy):
                refs = verify_contract_clauses(self.store,db,self.case,[row(read,2),row(read,3)])
                self.assertEqual([c['quote'] for c in refs],lines[1:3])
                self.assertEqual(refs[0]['claim'],lines[1]+lines[2].replace(' %','〔未填写〕%'))
                self.assertEqual([c['source_label'] for c in refs],['P001-L002','P001-L003'])
                self.assertTrue(all(c['path']==path.name for c in refs))
            with patch('verified_contract_clauses.Original.visual_ok',
                       lambda doc,chunk,start,end: not chunk['text'][start:end].startswith('(二)')):
                self.assertEqual(verify_contract_clauses(self.store,db,self.case,[row(native,2)]),[])

    def test_orphan_html_fragment_and_empty_field_are_withheld(self):
        words = ['如交付的材料不符合约定，甲方有','权要求乙方承担价款 10 %的违约金。',
                 '3、双方另行约定的事项：  。','4、甲方有权要求乙方承担价款 10 %的违约金。']
        read = self.material('跨段.html',''.join('<p>'+s+'</p>' for s in words))
        def row(i):
            return dict(key='breach',source=dict(path=read['path'],version=1,sha256=read['sha256']),
                        source_quotes=[dict(location=read['chunks'][i]['location'],quote=words[i])])
        with self.store.db() as db:
            refs=verify_contract_clauses(self.store,db,self.case,[row(1),row(2),row(3)])
            self.assertEqual([c['claim'] for c in refs],[words[3]])

    def test_page_break_does_not_detach_or_attach_a_remote_condition(self):
        path = self.store.root/'跨页.pdf'
        fixture = Path(__file__).resolve().parents[2]/'tests/fixtures/task-pdf-v1/native-sales.pdf'
        path.write_bytes(fixture.read_bytes())
        self.store.store.register(path.name)
        parse(self.store.store,path.name,page_count=2)
        lines = ['此前另有约定的，','应听取监理意见。','（一）如擅自改变运输路线，','由乙方承担额外费用。']
        with self.store.db() as db:
            for page,raw in enumerate(('\r\n'.join(lines[:3]),lines[3]),1):
                db.execute('UPDATE chunks SET text=? WHERE path=? AND page=?',(raw,path.name,page))
        self.store.link_materials(self.case,[path.name])
        read=self.store.read_material(self.case,path.name,issue_receipts=True)
        source=dict(path=path.name,version=1,sha256=read['sha256'])
        parts=[dict(location=f'P001-L{i+1:03}' if i<3 else 'P002-L001',quote=s) for i,s in enumerate(lines)]
        def row(*parts):
            return dict(key='payment',source=source,source_quotes=list(parts))
        with self.store.db() as db, patch('verified_contract_clauses.Original.prepare_pdf',
                lambda doc,pages: setattr(doc,'visual_blocks',{'1':[],'2':[]})):
            for unresolved in (row(parts[3]), row(parts[2]), row(dict(parts[0],role='context'),parts[3]),
                               row(parts[0],parts[3])):
                self.assertEqual(verify_contract_clauses(self.store,db,self.case,[unresolved]),[])
            both=verify_contract_clauses(self.store,db,self.case,[row(parts[2],parts[3])])
            self.assertEqual([c['quote'] for c in both],lines[2:])

    def test_disconnected_quotes_cannot_lend_another_section_their_party(self):
        lines=['1.甲方的权利','1.1甲方可以提出变更。','2.乙方的义务','工时按约定计算。','应向对方发出书面通知。']
        read=self.material('范围.html',''.join('<p>'+s+'</p>' for s in lines))
        source=dict(path=read['path'],version=1,sha256=read['sha256'])
        parts=[dict(location=c['location'],quote=s) for c,s in zip(read['chunks'],lines)]
        def checked(db,*parts):
            row=dict(key='delivery',source=source,source_quotes=list(parts))
            return verify_contract_clauses(self.store,db,self.case,[row])
        with self.store.db() as db:
            self.assertEqual(checked(db,dict(parts[0],role='context'),parts[4]),[])
            self.assertEqual(checked(db,parts[1],parts[4]),[])
            self.assertEqual(checked(db,parts[4]),[])
            self.assertEqual(len(checked(db,dict(parts[2],role='context'),parts[4])),2)

    def test_table_cell_signed_reference_needs_the_entire_live_paragraph(self):
        from docx import Document
        name = '技术条件.docx'
        word=Document()
        table=word.add_table(rows=1,cols=2)
        table.cell(0,0).text='履约要求'
        cell=table.cell(0,1)
        cell.text='双方已订立下列约定。'
        text='定作服务的，见双方另行签署的方案'
        cell.add_paragraph(text)
        cell.add_paragraph('补充事项。')
        removed='定作服务的，见双方另行签署的清单'
        cell.add_paragraph().add_run(removed).font.strike=True
        duplicate='定作服务的，见双方另行签署的附件'
        cell.add_paragraph(duplicate)
        cell.add_paragraph(duplicate)
        revised=cell.add_paragraph()
        from docx.oxml import OxmlElement
        insertion=OxmlElement('w:ins')
        inserted='定作服务的，见双方另行签署的图纸'
        insertion.append(revised.add_run(inserted)._r)
        revised._p.append(insertion)
        word.save(self.store.root/name)
        self.store.store.register(name)
        parse(self.store.store,name)
        self.store.link_materials(self.case,[name])
        read=self.store.read_material(self.case,name,issue_receipts=True)
        def check(db,quote,label):
            return verify_contract_clauses(self.store,db,self.case,[dict(key='delivery',
                        source=dict(path=name,sha256=read['sha256'],version=1),source_quotes=[dict(location=label,quote=quote)])])
        with self.store.db() as db:
            self.assertEqual([r['quote'] for r in check(db,text,'D-P003')],[text])
            self.assertEqual([r['quote'] for r in check(db,text,read['chunks'][0]['location'])],[text])
            self.assertEqual(check(db,text[7:],'D-P003'),[])
            self.assertEqual(check(db,removed,'D-P005'),[])
            self.assertEqual(check(db,duplicate,'D-P006'),[])
            self.assertEqual(check(db,inserted,'D-P008'),[])

    def test_optional_parent_does_not_activate_nested_service_levels(self):
        lines=['第一条 可选配置','（一）维保服务要求','1.五日内提供备机服务。',
               '第二条 服务约定','（一）定期服务要求','1.三日内提供检修服务。']
        read=self.material('可选范围.html',''.join('<p>'+s+'</p>' for s in lines))
        def candidate(i):
            return dict(key='delivery',source=dict(path=read['path'],sha256=read['sha256'],version=1),
                        source_quotes=[dict(location=read['chunks'][k]['location'],quote=lines[k],role=role)
                                       for k,role in ((i,'clause'),(i-1,'context'))])
        with self.store.db() as db:
            self.assertEqual(verify_contract_clauses(self.store,db,self.case,[candidate(2)]),[])
            refs=verify_contract_clauses(self.store,db,self.case,[candidate(5)])
            self.assertEqual([r['quote'] for r in refs], [lines[5],lines[4]])

    def test_single_cell_word_fallback_resolves_its_actual_paragraph(self):
        from docx import Document
        word=Document()
        cell=word.add_table(rows=1,cols=1).cell(0,0)
        cell.text='双方约定如下。'
        target='定制产品的，见双方签署确认的附件'
        cell.add_paragraph(target)
        name='附件约定.docx'
        word.save(self.store.root/name)
        self.store.store.register(name)
        parse(self.store.store,name)
        self.store.link_materials(self.case,[name])
        read=self.store.read_material(self.case,name,issue_receipts=True)
        row=dict(key='delivery',source=dict(path=name,sha256=read['sha256'],version=1),
                 source_quotes=[dict(location='D-P002',quote=target)])
        with self.store.db() as db:
            self.assertEqual([r['quote'] for r in verify_contract_clauses(self.store,db,self.case,[row])],[target])

    def test_service_list_marker_is_disambiguated_only_by_neighboring_numbered_items(self):
        heading='（一）值班服务要求'
        line='2.7×12小时检修服务。'
        def render(next_item):
            source='1.全年提供服务。\n'+line+'\n'+next_item
            start=source.index(line)
            found=[('clause','p',{'text':source},start,start+len(line)),('context','h',{'text':heading},0,len(heading))]
            return excerpt_claim({},found)
        self.assertEqual(render('3.接报后上门检查。'),heading+'\n（2）7×12小时检修服务。')
        self.assertEqual(render('另按双方约定履行。'),heading+'\n'+line)

    def test_unquoted_exception_truncated_condition_and_partial_choice_group(self):
        words = ['经双方书面同意，乙方可转让。','但涉及第三人时，须经其同意。',
                 '3.服务方式','□全日制住家。','☑计时服务。']
        read = self.material('条件.html',''.join('<p>'+s+'</p>' for s in words))
        def row(indices, kind='clause'):
            return dict(key='delivery',kind=kind,source=dict(path=read['path'],sha256=read['sha256'],version=1),
                        source_quotes=[dict(location=read['chunks'][i]['location'],quote=words[i]) for i in indices])
        cut = row([0])
        cut['source_quotes'][0]['quote']='乙方可转让。'
        with self.store.db() as db:
            for incomplete in (row([0]), cut, row([3],'choice_set'), row([3,4],'choice_set')):
                self.assertEqual(verify_contract_clauses(self.store,db,self.case,[incomplete]),[])
            verified = verify_contract_clauses(self.store,db,self.case,[row([0,1])])
            self.assertEqual(len(verified),2)
            self.assertIn(words[1],verified[0]['verified_clause']['claim'])

if __name__ == '__main__':
    unittest.main()
