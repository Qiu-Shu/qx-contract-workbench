import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from business_store import CaseStore
from reader import parse


class ContractCitationTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.workspace = Path(directory.name)
        self.cases = CaseStore(self.workspace)

    def test_verified_extras_persist_without_replacing_notes_or_accepting_submitted_labels(self):
        case = self.cases.create('展开和原引文索引')['id']
        claim = '检验后开具收据。'
        clause = {'id': 'extra-1', 'group': 'payment', 'claim': claim}
        summary = {'doc_id': '合同', 'items': [{'key': 'payment', 'value': '分三次支付。', 'quote': '分三次支付。', 'paragraph_id': 'A-1'}]}
        content = json.dumps(summary, ensure_ascii=False)
        supplied = [{'quote': '其他位置', 'verified_clause': clause}]
        extra = [{'value': claim}]
        empty = self.cases.add_note(case, 'contract_review', content, citations=supplied)
        self.assertNotIn('verified_clauses', empty)
        self.assertNotIn('verified_clause', empty['citations'][0])
        checked = [{'status': 'matched', 'quote': q, 'verified_clause': clause} for q in ('检验后', '开具收据。')]
        with patch('verified_contract_clauses.verify_contract_clauses', return_value=checked) as gate:
            note = self.cases.add_note(case, 'contract_review', content, citations=supplied,
                                       request_id='retry', extra_clause_candidates=extra)
            retry = self.cases.add_note(case, 'contract_review', content, citations=supplied,
                                        request_id='retry', extra_clause_candidates=extra)
            self.assertEqual(note, retry)
            gate.assert_called_once()
            with self.assertRaisesRegex(ValueError, '同一请求编号'):
                self.cases.add_note(case, 'contract_review', content, citations=supplied,
                                    request_id='retry', extra_clause_candidates=[{'value': '其他条款'}])
        reopened = CaseStore(self.workspace).read_note(case, note['id'], limit=4)
        self.assertEqual(reopened['content'], content[:4])
        self.assertEqual(reopened['contract_summary'], summary['items'])
        self.assertEqual(reopened['verified_clauses'], [{**clause, 'citation_indices': [1, 2]}])
        self.assertEqual(reopened['citations'][0], empty['citations'][0])
        self.assertEqual(self.cases.get(case)['notes'][-1]['verified_clauses'], reopened['verified_clauses'])
        with self.cases.db() as db:
            # Pre-feature saves could contain arbitrary citation metadata. A fresh read must ignore that label.
            db.execute('UPDATE legal_notes SET citations=? WHERE id=?', (json.dumps(supplied), empty['id']))
        legacy = self.cases.read_note(case, empty['id'])
        self.assertNotIn('verified_clauses', legacy)
        self.assertNotIn('verified_clause', legacy['citations'][0])

    def test_summary_fences_unique_original_and_ambiguous_copy(self):
        case=self.cases.create('核对原件')['id']
        text='乙方应在约定日期交付设备。'
        files={'编号.txt':'[H-L001] '+text,'原件.html':'<html><body><p>'+text+'</p></body></html>'}
        for name,value in files.items():
            (self.workspace/name).write_text(value,'utf8')
            self.cases.store.register(name)
            parse(self.cases.store,name)
        self.cases.link_materials(case,list(files))
        content='~~~json\n'+json.dumps({'items':[dict(key='delivery',value=text,paragraph_id='H-L001',quote=text)]},ensure_ascii=False)+'\n~~~'
        content=content.replace('~~~',chr(96)*3)
        def save():
            return self.cases.add_note(case,'contract_review',content,citations=[{'path':'编号.txt','quote':text,'summary_row':4}])
        saved=save()
        self.assertNotIn('summary_row',saved['citations'][0])
        reopened=CaseStore(self.workspace).read_note(case,saved['id'])
        self.assertEqual(reopened['contract_summary'][0]['value'],text)
        self.assertEqual([(c['summary_row'],c['path'],c['quote']) for c in reopened['citations'] if 'summary_row' in c],[(0,'原件.html',text)])
        direct=self.cases.add_note(case,'contract_review',content,citations=[{'path':'原件.html','quote':text,'claim':text}])
        self.assertEqual(len(direct['citations']),1)
        self.assertEqual((direct['citations'][0]['summary_row'],direct['citations'][0]['source_label']),(0,'H-L001'))
        other='相同原件.html'
        (self.workspace/other).write_text(files['原件.html'],'utf8')
        self.cases.store.register(other)
        parse(self.cases.store,other)
        self.cases.link_materials(case,[other])
        self.assertFalse(any('summary_row' in c for c in save()['citations']))

    def test_numbered_secondary_receipt_must_confirm_its_physical_line_in_the_original(self):
        from docx import Document
        case = self.cases.create('签字栏原件消歧')['id']
        form = Document()
        table = form.add_table(rows=1, cols=2)
        box, signature = '□已验收', '签字确认：'
        table.cell(0,0).text = box
        table.cell(0,0).add_paragraph(signature)
        table.cell(0,1).text = signature
        form.save(self.workspace/'验收.docx')
        copy = '\n'.join('[D-P%03d] %s' % (i,text) for i,text in enumerate((box,signature,signature),1))
        (self.workspace/'编号.txt').write_text(copy,'utf8')
        for name in ('验收.docx','编号.txt'):
            self.cases.store.register(name)
            parse(self.cases.store,name)
        self.cases.link_materials(case,['验收.docx','编号.txt'])
        read = self.cases.read_material(case,'编号.txt',issue_receipts=True)['chunks'][0]
        claim = '验收框未勾选，签字栏留空。'
        row = dict(key='acceptance',value=claim,paragraph_id='D-P001',quote=box)
        start = read['text'].index(signature)
        receipt = dict(path='编号.txt',chunk=read['ordinal'],read_id=read['read_id'],claim=claim,
                       start=start,end=start+len(signature),quote=signature,source_label='D-P002')
        def native(rows,citation):
            saved = self.cases.add_note(case,'contract_review',json.dumps({'items':rows},ensure_ascii=False),
                                        citations=[citation])
            reopened = CaseStore(self.workspace).read_note(case,saved['id'])
            return [(c['source_label'],c['start'],c['end']) for c in reopened['citations']
                    if c.get('path')=='验收.docx' and 'summary_row' in c]
        self.assertEqual(native([row],receipt), [('D-P001',0,len(box)),('D-P002',len(box)+1,len(box)+1+len(signature))])
        for altered in (dict(receipt,source_label='D-P003'),dict(receipt,claim='另一结论'),
                        {k:v for k,v in receipt.items() if k!='read_id'}):
            self.assertEqual(native([row],altered),[('D-P001',0,len(box))])
        self.assertEqual(native([row,row],receipt),[('D-P001',0,len(box))]*2)

    def test_long_review_without_extras_displays_all_rows_in_both_case_views(self):
        case = self.cases.create('长篇合同笔记')['id']
        items = [dict(key='payment', paragraph_id='第三条', quote='分三次支付。', value='双方约定分三次支付。' * 450)]
        content = json.dumps({'items': items}, ensure_ascii=False)
        self.assertGreater(len(content), 4000)
        note = self.cases.add_note(case, 'contract_review', content)
        for first in [self.cases.get(case)['notes'][0], self.cases.read_note(case, note['id'], limit=4000)]:
            self.assertEqual(first.get('contract_summary'), items)
            self.assertNotIn('verified_clauses', first)
            self.assertEqual(first['content'], content[:4000])
            tail = self.cases.read_note(case, note['id'], start=first['next_start'])
            self.assertEqual(first['content'] + tail['content'], content)
            self.assertNotIn('contract_summary', tail)

    def test_archived_claim_rechecked_against_its_own_quote(self):
        path = self.workspace / '采购约定.txt'
        path.write_text('验收合格后支付尾款。尾款为合同总价的20%。', encoding='utf8')
        case = self.cases.create('合同摘录复核')['id']
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        quote = '验收合格后支付尾款。'
        citation = {'path': path.name, 'quote': quote, 'chunk': 0}
        items = [
            {**citation, 'claim': '验收合格后支付20%的尾款。', 'claim_check': {'status': 'quote_repeated'}},
            {**citation, 'claim': quote},
            {'quote': quote, 'claim': quote, 'claim_check': {'status': 'quote_repeated'}},
            {**citation, 'claim_check': {'status': 'quote_repeated'}},
        ]
        note = self.cases.add_note(case, 'contract_review', '尾款条款复核', citations=items)
        reopened = CaseStore(self.workspace).read_note(case, note['id'])
        partial, repeated, unlocated, original = reopened['citations']
        self.assertEqual(partial['status'], 'matched')
        self.assertEqual(partial['claim_check']['status'], 'needs_review')
        self.assertIn('20%', partial['claim_check']['missing_literals'])
        self.assertTrue(any('20%' in warning for warning in reopened['warnings']))
        self.assertEqual(repeated['claim_check']['status'], 'quote_repeated')
        self.assertEqual(unlocated['claim_check']['status'], 'source_unlocated')
        self.assertNotIn('claim_check', original)
        self.assertEqual(reopened['content'], '尾款条款复核')

    def test_claim_on_a_repeated_phrase_needs_an_unambiguous_span(self):
        path = self.workspace / '交付条款.txt'
        phrase = '收到货后付款。'
        text = '甲方：' + phrase + '乙方：' + phrase
        path.write_text(text, encoding='utf8')
        case = self.cases.create('重复付款短句')['id']
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        citation = {'path': path.name, 'quote': phrase, 'claim': phrase, 'chunk': 0}
        start = text.rindex(phrase)
        note = self.cases.add_note(case, 'contract_review', '需区分义务主体',
                                   citations=[citation, {**citation, 'start':start, 'end':start+len(phrase)}])
        first, second = note['citations']
        self.assertEqual((first['status'], first['claim_check']['status']), ('unverified', 'source_unlocated'))
        self.assertEqual((second['status'], second['start']), ('matched', start))

    def test_direct_contract_pdf_citations_preserve_unique_raw_spans(self):
        from test_privacy import native_pdf

        path = self.workspace / '交接.pdf'
        path.write_bytes(native_pdf())
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        source = '甲方在收货后\r\n支付尾款。支付\r\n费用。支付费用。不得\n\n转包。金额1\n0元。签字后\n生效。'
        other = '另一份约定：支付\r\n费用。签字后生效。'
        with self.cases.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=?', (source, path.name))
            db.execute('INSERT INTO chunks(path,ordinal,page,location,text) VALUES(?,?,?,?,?)',
                       (path.name, 2000000, 2, 'page:2:native:chars:0-20', other))
        case = self.cases.create('交接条款引文')['id']
        self.cases.link_materials(case, [path.name])
        first_read, second_read = self.cases.read_material(case, path.name, issue_receipts=True)['chunks']
        chunk = first_read['ordinal']

        def cite(quote, **coords):
            return {'path': path.name, 'quote': quote, 'claim': quote, **coords}

        quote = '收货后支付尾款'
        raw = '收货后\r\n支付尾款'
        repeated = '支付费用'
        pos = source.index(repeated)
        examples = [
            (cite(quote), raw), (cite(quote, chunk=chunk), raw),
            (cite(quote, page=2), None), (cite(quote, chunk=2000000), None),
            (cite(quote, start=0, end=3), None), (cite(quote, start=None, end=None), None),
            (cite(repeated), None), (cite(repeated, chunk=chunk), None),
            (cite(repeated, chunk=chunk, start=pos, end=pos+len(repeated)), repeated),
            (cite(repeated, page=2), '支付\r\n费用'), (cite('签字后生效'), None),
            (cite('不得转包'), None), (cite('金额10元'), None), (cite('收货前支付尾款'), None),
            (cite(quote, read_id=first_read['read_id']), raw),
            (cite(quote, read_id=second_read['read_id']), None),
            (cite(quote, read_id=None), None), (cite(quote, read_id='错误回执'), None),
            (cite(repeated, read_id=second_read['read_id']), '支付\r\n费用'),
        ]
        note = self.cases.add_note(case, 'contract_review', '核对交接条款',
                                   citations=[ref for ref, expected in examples])
        saved = CaseStore(self.workspace).read_note(case, note['id'])['citations']
        self.assertEqual(len(saved), len(examples))
        for (given, expected), ref in zip(examples, saved):
            with self.subTest(citation=given):
                if expected is None:
                    self.assertEqual((ref['status'], ref['claim_check']['status']), ('unverified', 'source_unlocated'))
                else:
                    self.assertEqual((ref['status'], ref['claim_check']['status']), ('matched', 'quote_repeated'))
                    page_text = source if ref['page'] == 1 else other
                    self.assertEqual(page_text[ref['start']:ref['end']], expected)
                    self.assertEqual(ref['quote'], expected)
                    if 'read_id' in given:
                        self.assertEqual(ref['read_id'], given['read_id'])

    def test_archived_word_receipt_constrains_view_and_case(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        for mode in ('original', 'accepted_view'):
            parse(cases.store, path.name, revision_mode=mode)
        first = cases.read_material(cid, path.name, revision_mode='original', issue_receipts=True)['chunks'][0]
        other = cases.create('另一份审查')['id']
        cases.link_materials(other, [path.name])
        foreign = cases.read_material(other, path.name, revision_mode='original', issue_receipts=True)['chunks'][0]
        ref = {'path': path.name, 'quote': '付款比例', 'read_id': first['read_id']}
        note = cases.add_note(cid, 'review', '付款证明', citations=[
            ref, dict(ref, revision_mode='accepted_view'), dict(ref, read_id=foreign['read_id']),
        ])
        saved = CaseStore(self.workspace).read_note(cid, note['id'])['citations']
        self.assertEqual([r['status'] for r in saved], ['matched', 'unverified', 'unverified'])
        self.assertEqual((saved[0]['revision_mode'], saved[0]['chunk']), ('original', first['ordinal']))

    def test_pdf_search_skips_unrelated_pages_and_preserves_each_folded_span(self):
        from grounded_extraction import _pdf_line_text, pdf_quote_spans

        table = '金额' + ' ' * 3900 + '元。'
        with patch('grounded_extraction._pdf_line_text', wraps=_pdf_line_text) as layout:
            for page in (table, table + '交付\r\n货物'):
                self.assertEqual(list(pdf_quote_spans(page, '保修条件')), [])
            layout.assert_not_called()
        first = '甲方支 \t\r\n 付乙方定金'
        second = '甲方支付乙方 \r 定金'
        text = table + first + '。' + second + '。'
        spans = list(pdf_quote_spans(text, '甲方支付乙方定金'))
        self.assertEqual([text[start:end] for start, end in spans], [first, second])
        self.assertEqual(_pdf_line_text(text)[0], table + '甲方支付乙方定金。甲方支付乙方定金。')
        self.assertEqual(list(pdf_quote_spans('金额1\n0元', '金额10元')), [])
        self.assertEqual(list(pdf_quote_spans('金额1 0元', '金额10元')), [])

    def test_numbered_soft_wraps_in_notes_resolve_to_the_archived_text(self):
        path = self.workspace / '逐行摘录.txt'
        text = ('[P004-L011] 乙方按设计方案编制预算\n[P004-L012] 供甲方确认。\n'
                '[P004-L013] 数额1\n[P004-L014] 0元。\n[P004-L016] 不得\n[P005-L001] 分包。\n'
                '[P005-L002] 预留   空格，另附[P004-L010]。')
        path.write_bytes(text.encode('utf8'))
        case = self.cases.create('换行摘引')['id']
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        quotes = ['编制预算供甲方确认', '预留 空格', '编制预算\r\n供甲方确认',
                  '数额10元', '不得分包', '另附。', '预留空格', '编制预算\n\n供甲方确认', '不得\n分包']
        note = self.cases.add_note(case, 'contract_review', '追加审查', citations=[
            {'path':path.name, 'quote':q} for q in quotes])
        saved = self.cases.read_note(case, note['id'])['citations']
        self.assertEqual([c['status'] for c in saved], ['matched'] * 3 + ['unverified'] * 6)
        for ref in saved[:3]:
            self.assertEqual(text[ref['start']:ref['end']], ref['quote'])
        self.assertIn('[P004-L012]', saved[0]['quote'])
        self.assertEqual(saved[0]['quote'], saved[2]['quote'])
        from grounded_extraction import ground_case_extractions
        read = self.cases.read_material(case, path.name)
        rows = ground_case_extractions(self.cases, case, path.name, read['sha256'], read['chunks'][0]['ordinal'],
                                       [{'label':'条款', 'quote':q, 'claim':q} for q in quotes])['extractions']
        self.assertEqual([r['status'] for r in rows], ['matched'] * 3 + ['unmatched'] * 6)
        self.assertEqual(rows[0]['quote'], saved[0]['quote'])

    def test_numbered_pdf_quotes_must_agree_with_every_native_line(self):
        from test_privacy import native_pdf
        path = self.workspace / '意见原件.pdf'
        path.write_bytes(native_pdf())
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        raw = '合同\r\n乙方提交书面方案，\r\n由甲方确认。\r\n此句重复。\r\n此句重复。'
        with self.cases.db() as db:
            db.execute('UPDATE chunks SET text=?,location=? WHERE path=?', (raw,f'page:1:native:chars:0-{len(raw)}',path.name))
        case = self.cases.create('按原件复核')['id']
        self.cases.link_materials(case, [path.name])
        quote = '[P001-L002] 乙方提交书面方案，\n[P001-L003] 由甲方确认。'
        quotes = [quote, '[P001-L005] 此句重复。', quote.replace('L003','L004'), quote.replace('P001','P002'),
                  quote.replace('甲方','乙方'), '[P001-L002] 乙方提交\n[P001-L003] 由甲方确认。', '此句重复。']
        saved = self.cases.add_note(case, 'review', '补充', citations=[
            {'path':path.name,'quote':q} for q in quotes])['citations']
        self.assertEqual([c['status'] for c in saved], ['matched'] * 2 + ['unverified'] * 5)
        self.assertEqual(saved[0]['quote'], '乙方提交书面方案，\r\n由甲方确认。')
        self.assertEqual(saved[1]['start'], raw.rindex('此句重复。'))
        unlabelled_first = '提交书面方案，\n[P001-L003] 由甲方'
        variants = [unlabelled_first, unlabelled_first.replace('L003', 'L004'),
                    unlabelled_first.replace('方案，', '方案'), unlabelled_first.replace('书面', '口头')]
        pinned = self.cases.add_note(case, 'review', '首末行部分摘引', citations=[
            {'path':path.name,'quote':q} for q in variants])['citations']
        self.assertEqual([row['status'] for row in pinned], ['matched'] + ['unverified'] * 3)
        self.assertEqual(pinned[0]['quote'], '提交书面方案，\r\n由甲方')
        from grounded_extraction import ground_case_extractions
        read = self.cases.read_material(case, path.name)
        rows = ground_case_extractions(self.cases, case, path.name, read['sha256'], read['chunks'][0]['ordinal'],
                                       [{'label':'条款', 'quote':q} for q in quotes])['extractions']
        self.assertEqual([r['status'] for r in rows], ['matched'] * 2 + ['unmatched'] * 4 + ['ambiguous'])
        self.assertEqual(rows[1]['start'], saved[1]['start'])

        transcript = self.workspace / '编号读件.txt'
        transcript.write_bytes('\n'.join(f'[P001-L{i:03}] {line}' for i,line in enumerate(raw.splitlines(),1)).encode('utf-8'))
        self.cases.store.register(transcript.name)
        parse(self.cases.store,transcript.name)
        self.cases.link_materials(case,[transcript.name])
        spans = [('P001-L002',unlabelled_first), ('P001-L002',quote),
                 ('P001-L003',unlabelled_first), ('P001-L002',variants[1]),
                 ('P001-L002',variants[2]), ('P001-L002',variants[3]),
                 ('P001-L002',unlabelled_first.replace('P001','P002'))]
        items = [dict(key='delivery',paragraph_id=label,quote=q,value='第'+str(i)+'项') for i,(label,q) in enumerate(spans)]
        content = json.dumps({'items':items},ensure_ascii=False)
        saved = self.cases.add_note(case,'contract_review',content,citations=[{'path':transcript.name,'quote':unlabelled_first}])
        reopened = CaseStore(self.workspace).read_note(case,saved['id'])
        self.assertEqual(reopened['contract_summary'],items)
        typed = [c for c in reopened['citations'] if 'summary_row' in c]
        self.assertEqual([(c['summary_row'],c['quote']) for c in typed],
                         [(0,'提交书面方案，\r\n由甲方'), (1,'乙方提交书面方案，\r\n由甲方确认。')], reopened['citations'])
        for c in typed:
            self.assertEqual((c['path'],c['source_label'],c['status']),(path.name,'P001-L002','matched'))
            self.assertEqual(raw[c['start']:c['end']],c['quote'])

    def test_payment_conflict_is_bound_to_two_returned_original_spans(self):
        path = self.workspace / '合同.txt'
        path.write_text('第一条 合同总价200000元，预付款按总价35%支付。\n第二条 交付前支付预付款。\n附件一 同一预付款按合同总价55%支付。', encoding='utf8')
        case = self.cases.create('支付条件')['id']
        self.cases.store.register(path.name)
        parse(self.cases.store,path.name)
        self.cases.link_materials(case,[path.name])
        result=self.cases.read_material(case,path.name,issue_receipts=True)
        review=result['payment_review']
        self.assertEqual([t['percent'] for t in review['terms']], ['35','55'])
        self.assertEqual(review['conflicts'],[{'left':0,'right':1,'status':'different_rates_for_same_payment'}])
        for term in review['terms']:
            ref=term['source']
            chunk=next(c for c in result['chunks'] if c['read_id']==ref['read_id'])
            self.assertEqual(chunk['text'][ref['start']:ref['end']],ref['quote'])
            self.assertEqual((ref['sha256'],ref['case_id'],ref['path'],ref['version']),
                             (result['sha256'],case,result['path'],result['material_version']))
        self.assertNotIn('payment_review',self.cases.read_material(case,path.name))

    def test_balance_timing_does_not_separate_two_rates_for_the_same_advance(self):
        path = self.workspace / '购销订单.txt'
        first = '预付款按合同总价的60%支付。'
        second = '附件一：同一笔预付款按合同总价的50%支付。'
        case = self.cases.create('购销订单（合成）')['id']
        for gap, expected in [('验收后支付余款。', True), ('验收后支付尾款。', True),
                              ('验收后支付余款。以下另为采购订单乙。', False),
                              ('验收后支付余款。原预付款约定作废。', False)]:
            with self.subTest(gap=gap):
                text = '\n'.join(['购销订单（合成）', '买方甲公司，卖方乙公司。合同总价101元。', first, gap, second])
                path.write_text(text, 'utf8')
                self.cases.store.register(path.name)
                parse(self.cases.store, path.name)
                self.cases.link_materials(case, [path.name])
                review = self.cases.read_material(case, path.name, issue_receipts=True)['payment_review']
                refs = [t['source'] for t in review['terms']]
                self.assertEqual([r['quote'] for r in refs], [first, second])
                note = self.cases.add_note(case, 'contract_review', '购销订单付款条款。', citations=refs)
                self.assertEqual([c['status'] for c in note['citations']], ['matched', 'matched'])
                warned = any('60%' in w and '50%' in w and '适用比例待核' in w for w in note['warnings'])
                self.assertEqual((bool(review['conflicts']), warned), (expected, expected))

    def test_payment_receipts_can_be_saved_and_reopened_without_losing_the_conflict(self):
        from docx import Document
        import business_server as legal

        case = self.cases.create('合成采购订单')['id']
        source = self.workspace / '采购订单.docx'
        first = '第七段：预付款按合同总价的60%支付。'
        second = '附件一：同一笔预付款按合同总价的50%支付。'
        document = Document()
        lines = ['采购订单', '合同总价101元。', '双方确认订单。', '按清单发货。', '包装完好。', '送货单随附。',
                 first, '交付前通知。', '双方各执一份。', '附件为订单组成部分。', second]
        for line in lines:
            document.add_paragraph(line)
        document.save(source)
        self.cases.store.register(source.name)
        parse(self.cases.store, source.name)
        self.cases.link_materials(case, [source.name])
        read = self.cases.read_material(case, source.name, start=6, issue_receipts=True)
        self.assertEqual(read['total_chunks'], 11)
        refs = [term['source'] for term in read['payment_review']['terms']]
        self.assertEqual([c['quote'] for c in refs], [first, second])
        note = self.cases.add_note(case, 'contract_review', '订单总价101元，预付款比例请核对。', citations=refs)
        reopened = CaseStore(self.workspace).read_note(case, note['id'])
        self.assertEqual([(c['status'], c['chunk'], c['quote']) for c in reopened['citations']],
                         [('matched',6,first), ('matched',10,second)])
        self.assertEqual(reopened['verification'], 'unverified')
        self.assertTrue(any('60%' in w and '50%' in w and '待核' in w for w in reopened['warnings']))
        with patch.object(legal, 'cases', self.cases), patch.object(legal.material_server, 'store', self.cases.store):
            expected = {k:note[k] for k in ('id','kind','content_sha256','citations','warnings','source')}
            card = legal.export_case(case, note_ids=[note['id']], expected_note=expected)
        self.assertTrue(card['relative_path'].startswith(f'drafts/{case}/'))
        body = '\n'.join(p.text for p in Document(card['path']).paragraphs)
        self.assertIn(first, body)
        self.assertIn(second, body)
        self.assertIn(reopened['warnings'][0], body)

    def test_corrected_rate_cannot_keep_verification_from_an_unchanged_old_claim(self):
        path = self.workspace / '合成约定.txt'
        original = '预付款为合同总价的60%。'
        path.write_text(original, 'utf8')
        case = self.cases.create('预付款更正')['id']
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        refs = [{'path':path.name, 'quote':original, 'claim':original}]
        first = self.cases.add_note(case, 'contract_review', original, citations=refs)
        second = self.cases.add_note(case, 'contract_review', '预付款为合同总价的50%。',
                                     supersedes=first['id'], citations=refs)
        self.assertEqual(first['verification'], 'matched')
        self.assertEqual(second['verification'], 'unverified')
        self.assertEqual(second['citations'][0]['status'], 'matched')
        self.assertTrue(any('50%' in warning for warning in second['warnings']))
        self.assertEqual(self.cases.read_note(case, first['id'])['content'], original)
        third = self.cases.add_note(case, 'contract_review', '预付款为合同总价的６０．００％。',
                                    supersedes=second['id'], citations=refs)
        self.assertEqual(third['verification'], 'matched')

    def test_short_payment_correction_cannot_inherit_an_unchanged_claim(self):
        path = self.workspace / '合成订单.txt'
        contract = '第七段：预付款60%。尾款40%。'
        path.write_text(contract, 'utf8')
        case = self.cases.create('比例简写')['id']
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        refs = [{'path':path.name,'quote':contract,'claim':contract}]
        original = self.cases.add_note(case, 'contract_review', contract, citations=refs)
        self.assertEqual(original['verification'], 'matched')
        for body in ('预付款为６０．００％。', '预付款不超过50%。', '交货后预付款50%。', '修改建议：\n预付款50%。'):
            self.assertFalse(self.cases.add_note(case, 'contract_review', body, citations=refs)['warnings'])
        corrected = self.cases.add_note(case, 'contract_review', '预付款50%。', supersedes=original['id'], citations=refs)
        self.assertEqual(corrected['verification'], 'unverified')
        self.assertIn('预付款', corrected['warnings'][0])
        self.assertIn('50%', corrected['warnings'][0])
        self.assertIn('60%', corrected['warnings'][0])
        self.assertNotIn('40%', corrected['warnings'][0])
        for label in ('原文：', '原文约定：', '**原文**：', '修改建议：\n预付款50%。\n**原文：**'):
            with self.subTest(label=label):
                content = label + '预付款50%。'
                note = self.cases.add_note(case, 'contract_review', content, citations=refs)
                saved = self.cases.read_note(case, note['id'])
                self.assertEqual(saved['content'], content)
                self.assertEqual(saved['verification'], 'unverified')
                self.assertIn('60%', saved['warnings'][0])
        self.assertFalse(self.cases.add_note(case, 'contract_review', '修改建议：预付款50%。', citations=refs)['warnings'])

    def test_reused_claim_cannot_supply_a_new_basis_or_change_only_a_conditional_rate(self):
        case = self.cases.create('带条件的支付条款')['id']
        path = self.workspace / '补充约定.txt'
        conditional = '若买方按期开票，预付款按合同总价60%支付。'
        original = conditional + '尾款40%。'
        path.write_text(original, 'utf8')
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        read = self.cases.read_material(case, path.name, issue_receipts=True)
        refs = [dict(t['source'], claim=t['source']['quote']) for t in read['payment_review']['terms']]
        changed = conditional.replace('60%', '50%')
        for body, reason in [
            (original, ''), (changed, '60%'), ('尾款按合同总价50%支付。', '基数'),
            ('尾款按合同总价40%支付。', '基数'), ('修改建议：\n' + changed, ''),
            (changed.replace('按期开票', '验收合格'), ''),
        ]:
            with self.subTest(body=body):
                note = self.cases.add_note(case, 'contract_review', body, citations=refs)
                self.assertEqual(bool(note['warnings']), bool(reason))
                if reason:
                    self.assertIn(reason, note['warnings'][0])
                    self.assertEqual(note['verification'], 'unverified')

    def test_saved_payment_terms_do_not_compare_different_stages_or_bases(self):
        case = self.cases.create('预付款分期')['id']
        path = self.workspace / '采购订单.txt'
        lines = ['预付款按合同总价的60%支付。', '附件一：同一笔预付款按设备总价的50%支付。',
                 '交付后同一笔预付款按合同总价的50%支付。', '另有一份合同。附件二：同一笔预付款按合同总价的50%支付。']
        path.write_text('\n'.join(lines), 'utf8')
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        read = self.cases.read_material(case, path.name, issue_receipts=True)
        refs = [term['source'] for term in read['payment_review']['terms']]
        self.assertEqual(len(refs), 4)
        for other in refs[1:]:
            note = self.cases.add_note(case, 'contract_review', '分期条款。', citations=[refs[0], other])
            self.assertEqual([c['status'] for c in note['citations']], ['matched','matched'])
            self.assertFalse(note['warnings'])
        altered = dict(refs[0], ordinal=8)
        note = self.cases.add_note(case, 'contract_review', '位置错误。', citations=[altered])
        self.assertEqual(note['citations'][0]['status'], 'unverified')

    def test_payment_body_must_match_the_same_item_even_if_old_claims_still_match(self):
        case = self.cases.create('预付款与尾款')['id']
        path = self.workspace / '采购订单.txt'
        original = '预付款按合同总价的60%支付。尾款按合同总价的40%支付。'
        path.write_text(original, 'utf8')
        self.cases.store.register(path.name)
        parse(self.cases.store, path.name)
        self.cases.link_materials(case, [path.name])
        read = self.cases.read_material(case, path.name, issue_receipts=True)
        refs = [dict(t['source'], claim=t['source']['quote']) for t in read['payment_review']['terms']]
        def save(content, previous=''):
            return self.cases.add_note(case, 'contract_review', content, citations=refs, supersedes=previous)
        first = save(original)
        self.assertEqual(first['verification'], 'matched')
        for body in ['修改建议：预付款按合同总价的50%支付。', '修改建议：\n预付款按合同总价的50%支付。\n尾款按合同总价的50%支付。',
                     '预付款不超过合同总价的50%。', '完成率50%。', '预付款按设备总价的50%支付。']:
            with self.subTest(body=body):
                self.assertFalse(save(body)['warnings'])
        fresh = save('预付款按合同总价的50%支付。')
        swapped = save('预付款按合同总价的40%支付。尾款按合同总价的60%支付。', first['id'])
        for note, items in [(fresh, ['预付款']), (swapped, ['预付款', '尾款'])]:
            with self.subTest(body=note['content']):
                self.assertEqual(note['verification'], 'unverified')
                self.assertEqual([c['status'] for c in note['citations']], ['matched','matched'])
                for item in items:
                    self.assertTrue(any(item in w and '60%' in w for w in note['warnings']))

    def test_payment_attachment_requires_an_explicit_matching_order_and_view(self):
        from docx import Document
        case = self.cases.create('独立附件')['id']
        first = '预付款按合同总价的60%支付。'
        second = '附件一：同一笔预付款按合同总价的50%支付。'
        def order(name, lines):
            doc = Document()
            for line in lines:
                doc.add_paragraph(line)
            doc.save(self.workspace / name)
            self.cases.store.register(name)
            parse(self.cases.store, name, revision_mode='original')
            self.cases.link_materials(case, [name])
            result = self.cases.read_material(case, name, revision_mode='original', limit=12, issue_receipts=True)
            return [term['source'] for term in result['payment_review']['terms']]
        def save(refs):
            return self.cases.add_note(case, 'contract_review', '付款约定。', citations=refs)
        main, = order('采购订单.docx', ['双方确认订单。'] * 6 + [first])
        attachment, = order('采购订单-附件一.docx', [second])
        for refs in ([main, attachment], [attachment, main]):
            with self.subTest(first=refs[0]['path']):
                note = save(refs)
                self.assertEqual([c['status'] for c in note['citations']], ['matched','matched'])
                self.assertTrue(any('60%' in w and '50%' in w and '待核' in w for w in note['warnings']))
        parse(self.cases.store, attachment['path'], revision_mode='accepted_view')
        other_view = self.cases.read_material(case, attachment['path'], revision_mode='accepted_view', issue_receipts=True)
        for refs in [
            order('两笔订单.docx', [first, '以下另为采购订单乙，合同总价405元。', second]),
            [main, *order('其他订单-附件一.docx', [second])],
            [main, *order('采购订单-附件二.docx', [second.replace('附件一', '附件二').replace('同一笔', '')])],
            [main, *order('采购订单-附件三.docx', [second.replace('附件一', '附件三').replace('合同', '设备')])],
            [main, *order('采购订单-附件四.docx', [second.replace('附件一', '附件四').replace('同一笔', '交付后同一笔')])],
            [main, *order('采购订单-附件五.docx', ['以下另为采购订单乙，合同总价405元。', second.replace('附件一', '附件五')])],
            [main, *order('采购订单-附件六.docx', ['交付后支付预付款。', second.replace('附件一', '附件六')])],
            [main, other_view['payment_review']['terms'][0]['source']],
        ]:
            with self.subTest(path=refs[1]['path']):
                self.assertFalse(save(refs)['warnings'])
        order(main['path'], [first.replace('60%', '70%')])
        stale = save([main, attachment])
        self.assertEqual(stale['citations'][0]['status'], 'unverified')
        self.assertFalse(any('60%' in w for w in stale['warnings']))

    def test_payment_attachments_use_archived_order_numbers_before_file_names(self):
        from docx import Document
        case = self.cases.create('订单及补充条款')['id']
        first = '预付款按合同总价的60%支付。'
        second = '附件一：同一笔预付款按合同总价的50%支付。'
        def read(name, number, clause):
            doc = Document()
            if number:
                doc.add_paragraph(f'采购订单编号：{number}。')
            doc.add_paragraph(clause)
            doc.save(self.workspace / name)
            self.cases.store.register(name)
            parse(self.cases.store, name)
            self.cases.link_materials(case, [name])
            result = self.cases.read_material(case, name, issue_receipts=True)
            return result['payment_review']['terms'][0]['source']
        def save(*refs):
            return self.cases.add_note(case, 'contract_review', '核对付款条款。', citations=list(refs))

        main = read('采购订单.docx', 'PO-101', first)
        other = read('采购订单副本.docx', 'PO-405', first.replace('60%', '25%'))
        attachment = read('补充页（签章件）.docx', 'PO-101', second)
        unnamed = read('扫描 02.docx', '', second)
        with self.subTest(label='编号定位'):
            note = save(attachment, other, main)
            self.assertEqual([c['status'] for c in note['citations']], ['matched'] * 3)
            self.assertEqual(len(note['warnings']), 1)
            warning = note['warnings'][0]
            self.assertTrue('60%' in warning and '50%' in warning and '待核' in warning)
            self.assertNotIn('25%', warning)
        with self.subTest(label='无法确认归属'):
            note = save(main, unnamed)
            self.assertEqual(note['verification'], 'unverified')
            self.assertTrue(any('附件' in w and '待核' in w and '60%' in w and '50%' in w for w in note['warnings']))
            self.assertFalse(any('均按' in w for w in note['warnings']))
        with self.subTest(label='编号一致而另外一份订单缺编号'):
            loose = read('散件.docx', '', first.replace('60%', '20%'))
            note = save(main, loose, attachment)
            self.assertTrue(any('60%' in w and '50%' in w and '20%' not in w for w in note['warnings']))
        with self.subTest(label='只有附件文件名和同笔提示'):
            loose = read('附件一（盖章）.docx', '', second.split('：')[1])
            note = save(main, loose)
            self.assertTrue(any('附件归属' in w for w in note['warnings']))
        for refs in [
            [main, read('采购订单-附件一.docx', 'PO-405', second)],
            [other, attachment],
            [main, other, unnamed],
            [main, read('附件一.docx', 'PO-101', second.replace('合同总价', '设备总价'))],
            [main, read('补充页.docx', 'PO-101', second.replace('同一笔', '验收后同一笔'))],
        ]:
            with self.subTest(path=refs[-1]['path']):
                self.assertFalse(save(*refs)['warnings'])

    def test_qualified_payment_pairs_stay_pending_without_treating_them_as_fixed(self):
        case = self.cases.create('付款条件与基数')['id']
        def read(index, first, second):
            path = self.workspace / f'订单{index}.txt'
            path.write_text(first + '。附件一：' + second + '。', 'utf8')
            self.cases.store.register(path.name)
            parse(self.cases.store, path.name)
            self.cases.link_materials(case, [path.name])
            result = self.cases.read_material(case, path.name, issue_receipts=True)['payment_review']
            refs = [term['source'] for term in result['terms']]
            note = self.cases.add_note(case, 'contract_review', '请核对。', citations=refs[::-1])
            return result, CaseStore(self.workspace).read_note(case, note['id'])

        first, second = '预付款按合同总价60%支付', '同一笔预付款按合同总价50%支付'
        for i, (left, right, reason) in enumerate([
            ('预付款为60%', '同一笔预付款为50%', '基数'),
            (first, '同一笔预付款50%', '基数'),
            ('若买方按期开票，' + first, '若买方按期开票，' + second, '条件'),
            (first, '同一笔预付款不超过合同总价的50%', '条件'),
            ('若买方按期开票，' + first, '若买方按期开票，' + second.replace('合同', '设备'), ''),
            ('交付前' + first, '验收后' + second, ''),
            ('预付款在交付后7日内按合同总价60%支付', '同一笔预付款在交付后30日内按合同总价50%支付', ''),
            ('预付款在交付后7日内按合同总价60%支付', '同一笔预付款在交付后7日内按合同总价50%支付', '条件'),
            ('第一期预付款60%', '同一笔第二期预付款50%', ''),
            ('甲方预付款60%', '乙方同一笔预付款50%', ''),
            (first, '同一笔预付款按合同总价60.00%支付', ''),
            ('合同总价1000美元，' + first, '合同总价1000欧元，' + second, '金额或币种'),
            ('合同总价1000元，' + first, '合同总价2000元，' + second, '金额或币种'),
        ]):
            with self.subTest(left=left, right=right):
                result, note = read(i, left, right)
                self.assertEqual([c['status'] for c in note['citations']], ['matched', 'matched'])
                self.assertFalse(result['conflicts'])
                self.assertEqual(bool(result['pending']), bool(reason))
                self.assertEqual(bool(note['warnings']), bool(reason))
                if reason:
                    self.assertEqual(note['verification'], 'unverified')
                    warning = note['warnings'][0]
                    self.assertTrue(all(s in warning for s in ('60%', '50%', reason, '待核')))
                    self.assertNotIn('均按', warning)

        for stage in ('首期', '第二期'):
            with self.subTest(stage=stage):
                result, note = read(stage, '首期进度款按工程总价5.2%支付', stage+'进度款按工程总价7.6%计算')
                self.assertEqual(bool(result['conflicts']), stage == '首期')
                self.assertEqual(bool(note['warnings']), stage == '首期')
                if stage == '首期':
                    self.assertEqual(note['verification'], 'unverified')
                    self.assertTrue(all(s in note['warnings'][0] for s in ('5.2%', '7.6%', '适用比例待核')))

    def test_payment_terms_distinguish_item_base_bounds_conditions_and_contracts(self):
        from contract_payment_review import payment_review
        prefix='预付款按合同总价35%支付。'
        negatives=[
            '同一尾款按合同总价55%支付。','同一预付款按设备总价55%支付。',
            '同一预付款按含税合同总价55%支付。','同一预付款按合同总价35.00%支付。',
            '同一预付款不超过合同总价55%支付。','同一预付款按合同总价35%至55%支付。',
            '验收后同一预付款按合同总价55%支付。','乙方同一预付款按合同总价55%支付。',
            '采购合同总价1000元，同一预付款按总价55%支付。','另有一份合同。附件一 同一预付款按总价55%支付。',
        ]
        def read(sentence):
            return {'case_id':'scope','path':'a.txt','material_version':3,'sha256':'0'*64,
                    'chunks':[{'ordinal':0,'location':'text:0','page':None,'read_id':'handle','text':sentence}]}
        for suffix in negatives:
            with self.subTest(suffix=suffix):
                review=payment_review(read(prefix+suffix),0,None)
                self.assertFalse(review['conflicts'])
                self.assertGreaterEqual(len(review['terms']),2)
        positive=payment_review(read('名称😀。'+prefix+'附件二 该笔预付款按总价５５％支付。'),0,None)
        self.assertEqual(positive['terms'][1]['percent'],'55')
        self.assertEqual(len(positive['conflicts']),1)
        self.assertEqual(len(payment_review(read('首期进度款按工程总价5.2%支付。附件二 首期进度款按工程总价7.6%计算。'),0,None)['conflicts']),1)
        self.assertFalse(payment_review(read('第一期进度款按工程总价5.2%支付。第二期进度款按工程总价7.6%计算。'),0,None)['conflicts'])
        no_read=read(prefix+'附件二 该笔预付款按总价55%支付。')
        del no_read['chunks'][0]['read_id']
        self.assertIsNone(payment_review(no_read,0,None))

    def test_normalized_declared_amounts_must_refer_to_the_same_base(self):
        from contract_payment_review import payment_review

        for first, second, eligible in [
            ('2000元', '1000元', False),
            ('1.2万元', '12,000.00元', True),
            ('人民币0.01亿元', '人民币100万元', True),
            ('1000美元', '1000欧元', False),
            ('1000美元', '人民币1000元', False),
            ('1000元', '人民币1000元', False),
            ('￥1000', '￥1000', False),
            ('USD1,200.00', '1200美元', True),
            ('1000美元', None, True),
            (None, '1000美元', False),
            ('1000点', '1000点', False),
        ]:
            with self.subTest(first=first, second=second):
                text = (f'合同总价{first}，' if first else '') + '预付款按总价25%支付。附件一 '
                if second:
                    text += f'合同总价{second}，'
                text += '同一预付款按总价50%支付。'
                read = {'case_id': 'c', 'path': '合同.txt', 'sha256': 'a' * 64, 'material_version': 1,
                        'chunks': [{'read_id': 'r', 'ordinal': 0, 'page': None, 'location': 'text:0', 'text': text}]}
                review = payment_review(read, 0, None)
                self.assertEqual(len(review['terms']), 2)
                self.assertEqual(bool(review['conflicts']), eligible)
                if not eligible and all(t['comparison'] == 'fixed' for t in review['terms']):
                    self.assertEqual(review['pending'], [{'left': 0, 'right': 1,
                                     'status': 'declared_amount_or_currency_requires_review'}])
                if eligible and second:
                    left, right = review['terms']
                    self.assertEqual(left['basis_amount']['value'], right['basis_amount']['value'])
                    self.assertEqual(left['basis_amount']['currency'], right['basis_amount']['currency'])

    def test_each_parsed_version_survives_reimport_without_a_prior_read(self):
        cases = self.cases
        cid = cases.create('合同版本回退')['id']
        path = self.workspace / 'order.txt'
        revisions = ['发货前支付60%。', '验收后支付50%。', '发货前支付60%。']
        links = []
        for index, original in enumerate(revisions):
            path.write_text(original, encoding='utf8')
            if index == 1:
                cases.store.register(path.name)
            links.append(cases.link_materials(cid, [path.name])['materials'][0])
            parse(cases.store, path.name)
        self.assertEqual([link['version'] for link in links], [1, 2, 3])
        self.assertEqual(links[0]['sha256'], links[2]['sha256'])
        self.assertEqual(len({link['link_id'] for link in links}), 3)
        path.unlink()
        reopened = CaseStore(self.workspace)
        for link, original in zip(links, revisions):
            with self.subTest(version=link['version']):
                result = reopened.read_material(cid, path.name, version=link['version'])
                self.assertEqual([chunk['text'] for chunk in result['chunks']], [original])
                self.assertTrue(result['historical_snapshot'])
                self.assertEqual(result['material']['link_id'], link['link_id'])

    def test_rolled_back_bytes_cannot_supply_an_unparsed_old_version(self):
        cases = self.cases
        cid = cases.create('未解析的原稿')['id']
        path = self.workspace / 'order.txt'
        for original in ['付款60%。', '付款50%。', '付款60%。']:
            path.write_text(original, encoding='utf8')
            cases.link_materials(cid, [path.name])
        parse(cases.store, path.name)
        result = cases.read_material(cid, path.name, version=1)
        self.assertFalse(result['chunks'])
        self.assertTrue(result['warnings'])
        old = cases.validate_citations(cid, [{'path': path.name, 'quote': '付款60%。', 'version': 1}])
        self.assertEqual(old['citations'][0]['status'], 'unverified')
        self.assertEqual(old['citations'][0]['version'], 1)
        current = cases.read_material(cid, path.name, version=3)
        self.assertEqual(current['chunks'][0]['text'], '付款60%。')

    def test_snapshot_warnings_follow_recovered_scan_page(self):
        import json
        from PIL import Image

        cases = self.cases
        cid = cases.create('两页扫描件')['id']
        path = self.workspace / 'scan.tiff'
        with Image.new('RGB', (16, 16), 'white') as front, Image.new('RGB', (16, 16), 'grey') as back:
            front.save(path, save_all=True, append_images=[back])
        cases.link_materials(cid, [path.name])
        pages = [([{'value': '第一页正文', 'location': 'image:1:line'}], []), OSError('第二页暂不可读'),
                 ([{'value': '第二页正文', 'location': 'image:2:line'}], ['第二页日期需核对'])]
        with patch('material_scan.ocr_rows', side_effect=pages):
            parse(cases.store, path.name)
            partial = cases.read_material(cid, path.name, version=1)
            self.assertEqual(partial['status'], 'partial')
            self.assertTrue(any(w.startswith('未完成页 2') for w in partial['warnings']))
            parse(cases.store, path.name, start_page=2, page_count=1)
        restored = CaseStore(self.workspace).read_material(cid, path.name, version=1)
        self.assertEqual(restored['status'], 'ready')
        self.assertEqual([c['text'] for c in restored['chunks']], ['第一页正文', '第二页正文'])
        self.assertFalse(any(w.startswith('未完成页 2') for w in restored['warnings']))
        self.assertTrue(any('OCR' in w for w in restored['warnings']))
        self.assertIn('第二页日期需核对', restored['warnings'])
        # Simulate a completed archive created by the older build, with no source left to reparse.
        path.unlink()
        with cases.db() as db:
            db.execute('UPDATE legal_material_snapshots SET warnings=? WHERE link_id=?',
                       (json.dumps(['未完成页 2：OSError', 'OCR 数字需核对']), restored['material']['link_id']))
        old = cases.read_material(cid, path.name, version=1)
        self.assertFalse(any(w.startswith('未完成页 2') for w in old['warnings']))
        self.assertIn('OCR 数字需核对', old['warnings'])

    def test_delayed_link_cannot_promote_an_older_registration(self):
        first = self.cases
        second = CaseStore(self.workspace)
        cid = first.create('两个会话同时关联合同')['id']
        path = self.workspace / 'order.txt'
        path.write_text('付款60%。', encoding='utf8')
        first.link_materials(cid, [path.name])
        register = first.store.register

        def register_then_finish_other_session(name):
            old = register(name)
            path.write_text('付款50%。', encoding='utf8')
            second.link_materials(cid, [name])
            parse(second.store, name)
            return old

        with patch.object(first.store, 'register', register_then_finish_other_session):
            with self.assertRaisesRegex(ValueError, '重新关联'):
                first.link_materials(cid, [path.name])
        retry = first.link_materials(cid, [path.name])['materials'][0]
        self.assertEqual(retry['version'], 2)
        current = first.read_material(cid, path.name)
        self.assertEqual(current['chunks'][0]['text'], '付款50%。')
        self.assertEqual(current['material_version'], 2)

    def test_delayed_import_cannot_replace_a_newer_parsed_index(self):
        import os

        first = self.cases
        second = CaseStore(self.workspace)
        cid = first.create('两个会话同时导入')['id']
        open_db = first.store.db

        for name, newer, preserve_time in [('order.txt', '验收后支付50%。', False), ('sync.txt', '付款50%。', True)]:
            with self.subTest(path=name):
                path = self.workspace / name
                path.write_text('付款60%。', encoding='utf8')
                first.link_materials(cid, [name])
                saved = path.stat()

                def finish_other_session_before_write():
                    path.write_text(newer, encoding='utf8')
                    if preserve_time:
                        os.utime(path, ns=(saved.st_atime_ns, saved.st_mtime_ns))
                    second.link_materials(cid, [name])
                    parse(second.store, name)
                    return open_db()

                with patch.object(first.store, 'db', finish_other_session_before_write):
                    with self.assertRaisesRegex(ValueError, '文件正在变化'):
                        first.store.register(name)
                current = second.read_material(cid, name)
                self.assertEqual(current['chunks'][0]['text'], newer)
                self.assertEqual(current['material_version'], 2)

    def tracked_payment_word(self, *, link=True):
        from docx import Document
        from docx.oxml import OxmlElement

        cases = self.cases
        cid = cases.create('带修订的付款条款')['id']
        path = self.workspace / 'order.docx'
        document = Document()
        payment = document.add_paragraph('付款比例：')
        deadline = document.add_paragraph()
        for paragraph, tag, value in [(payment, 'del', '60%。'), (payment, 'ins', '50%。'), (deadline, 'ins', '十日内付款。')]:
            change = OxmlElement('w:' + tag)
            run = OxmlElement('w:r')
            node = OxmlElement('w:delText' if tag == 'del' else 'w:t')
            node.text = value
            run.append(node)
            change.append(run)
            paragraph._p.append(change)
        document.save(path)
        if link:
            cases.link_materials(cid, [path.name])
        else:
            cases.store.register(path.name)
        return cid, path

    def test_grounded_claims_keep_the_read_word_view_through_archival(self):
        from grounded_extraction import ground_case_extractions
        cases = self.cases
        cid, path = self.tracked_payment_word()
        for mode in ('original', 'accepted_view'):
            parse(cases.store, path.name, revision_mode=mode)
        saved = []
        for mode, correct, other in [('original', '60%', '50%'), ('accepted_view', '50%', '60%')]:
            read = cases.read_material(cid, path.name, revision_mode=mode)
            excerpts = [{'label': '付款', 'quote': q, 'claim': q} for q in ('付款比例', correct, other)]
            checked = ground_case_extractions(cases, cid, path.name, read['sha256'], 0, excerpts,
                                              revision_mode=mode)['extractions']
            self.assertEqual([x['status'] for x in checked], ['matched', 'matched', 'unmatched'])
            self.assertTrue(all(x['revision_mode'] == mode and x['version'] == read['material_version']
                                for x in checked))
            note = cases.add_note(cid, 'contract_review', '核对原文', citations=checked[:2])
            self.assertEqual(note['verification'], 'matched')
            saved.append((note['id'], mode, correct))
        read = cases.read_material(cid, path.name, revision_mode='accepted_view')
        last = ground_case_extractions(cases, cid, path.name, read['sha256'], read['chunks'][1]['ordinal'],
                                       [{'label':'期限','quote':'十日内付款。'}], revision_mode='accepted_view')
        self.assertEqual(last['extractions'][0]['status'], 'matched')
        for note_id, mode, correct in saved:
            reopened = CaseStore(self.workspace)
            citation = reopened.read_note(cid, note_id)['citations'][0]
            archived = reopened.read_material(cid, path.name, version=citation['version'],
                                               revision_mode=citation['revision_mode'])
            self.assertEqual(archived['revision_mode'], mode)
            self.assertIn(correct, archived['chunks'][0]['text'])

    def test_word_opinions_reopen_their_own_view_of_the_same_file(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        original_bytes = path.read_bytes()
        parse(cases.store, path.name, revision_mode='original')
        first = cases.add_note(cid, 'review', '初稿付款条款。', citations=[{'path': path.name, 'quote': '60%'}])
        self.assertEqual(first['verification'], 'matched')
        parse(cases.store, path.name, revision_mode='accepted_view')
        live = cases.read_material(cid, path.name)
        self.assertEqual([chunk['text'] for chunk in live['chunks']], ['付款比例：50%。', '十日内付款。'])
        refs = [{'path': path.name, 'quote': quote} for quote in ('50%', '十日内付款')]
        self.assertFalse(cases.validate_citations(cid, refs)['warnings'])
        second = cases.add_note(cid, 'review', '修订稿付款条款。', citations=refs)
        self.assertEqual(second['verification'], 'matched')
        self.assertEqual([item['revision_mode'] for item in second['citations']], ['accepted_view'] * 2)
        self.assertEqual(first['citations'][0]['revision_mode'], 'original')
        self.assertEqual(first['citations'][0]['link_id'], second['citations'][0]['link_id'])
        self.assertEqual(path.read_bytes(), original_bytes)
        for mode, quote in [('original', '60%'), ('accepted_view', '50%')]:
            ref = {'path': path.name, 'revision_mode': mode, 'quote': quote}
            self.assertEqual(cases.add_note(cid, 'contract_review', quote, citations=[ref])['citations'][0]['status'], 'matched')
            wrong = dict(ref, quote='50%' if mode == 'original' else '60%')
            self.assertEqual(cases.add_note(cid, 'contract_review', '待核', citations=[wrong])['citations'][0]['status'], 'unverified')
            self.assertEqual(cases.store.read(path.name, revision_mode=mode)['revision_mode'], mode)
        path.unlink()
        original = CaseStore(self.workspace).read_material(cid, path.name, version=first['citations'][0]['version'])
        self.assertEqual([chunk['text'] for chunk in original['chunks']], ['付款比例：60%。'])
        for note in [first, second]:
            reopened = CaseStore(self.workspace)
            cite = reopened.read_note(cid, note['id'])['citations'][0]
            historical = reopened.read_material(cid, path.name, version=cite['version'], revision_mode=cite['revision_mode'])
            self.assertEqual(historical['revision_mode'], cite['revision_mode'])
            self.assertIn(cite['quote'], historical['chunks'][0]['text'])
            self.assertEqual(historical['chunks'][0]['location'], cite['location'])
            from contract_opinion import write_contract_opinion
            from docx import Document
            exported = write_contract_opinion(self.workspace, '已保存意见', meta={'qxProject':cid},
                                              note_id=note['id'], content_sha256=note['content_sha256'])
            bodies = (Path(exported['html_path']).read_text('utf8'),
                      '\n'.join(p.text for p in Document(exported['word_path']).paragraphs))
            for body in bodies:
                self.assertIn(cite['quote'], body)
                self.assertNotIn('50%' if cite['quote']=='60%' else '60%', body)
                self.assertIn('原始稿' if cite['revision_mode']=='original' else '接受修订稿', body)

    def test_missing_view_never_falls_back_or_uses_a_different_case_version(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        parse(cases.store, path.name, revision_mode='accepted_view')
        ref = {'path': path.name, 'quote': '50%'}
        for mode in ('original', 'unexpected'):
            result = cases.validate_citations(cid, [dict(ref, revision_mode=mode)])
            self.assertEqual(result['citations'][0]['status'], 'unverified')
        with self.assertRaises(ValueError):
            cases.read_material(cid, path.name, revision_mode='unexpected')
        self.assertFalse(cases.read_material(cid, path.name, version=1, revision_mode='original')['chunks'])
        live = cases.read_material(cid, path.name, revision_mode='accepted_view', issue_receipts=True)
        self.assertTrue(live['chunks'][0]['read_id'])
        old_bytes = path.read_bytes()
        from docx import Document
        Document().save(path)
        cases.link_materials(cid, [path.name])
        path.write_bytes(old_bytes)
        cases.link_materials(cid, [path.name])
        parse(cases.store, path.name, revision_mode='original')
        self.assertFalse(cases.read_material(cid, path.name, version=1, revision_mode='original')['chunks'])
        self.assertFalse(cases.read_material(cid, path.name, version=3, revision_mode='accepted_view')['chunks'])
        self.assertEqual(cases.validate_citations(cid, [dict(ref, version=1, revision_mode='accepted_view')])['citations'][0]['status'], 'unverified')

    def test_historical_word_data_without_mode_keeps_its_own_text_and_receipt(self):
        cid, path = self.tracked_payment_word()
        cases = self.cases
        parse(cases.store, path.name, revision_mode='original')
        # Keep the pre-upgrade tables, including their original snapshots, as the old app did.
        with cases.db() as db:
            db.executescript('''DROP VIEW legal_read_sources; DROP VIEW legal_word_revision_chunks;
                                DROP TABLE legal_word_read_receipts; DROP TABLE legal_word_links;
                                DROP TABLE word_revision_chunks; DROP TABLE word_revision_views;''')
        reopened = CaseStore(self.workspace)
        old = reopened.read_material(cid, path.name, issue_receipts=True)
        receipt = old['chunks'][0]['read_id']
        old_note = reopened.add_note(cid, 'review', '旧笔记', citations=[{'path':path.name, 'quote':'60%'}])
        self.assertNotIn('revision_mode', old_note['citations'][0])
        parse(reopened.store, path.name, revision_mode='accepted_view')
        new_read = reopened.read_material(cid, path.name, issue_receipts=True)
        self.assertNotEqual(new_read['chunks'][0]['read_id'], receipt)
        with reopened.db() as db:
            found = db.execute('SELECT revision_mode,text FROM legal_read_sources WHERE read_id=?', (receipt,)).fetchone()
            self.assertEqual(tuple(found), (None, '付款比例：60%。'))
        again = CaseStore(self.workspace)
        self.assertEqual(again.read_note(cid, old_note['id'])['citations'], old_note['citations'])
        self.assertFalse(again.read_material(cid, path.name, version=1, revision_mode='original')['chunks'])
        historical = again.read_material(cid, path.name, version=1)
        self.assertNotIn('revision_mode', historical)
        self.assertEqual(historical['chunks'][0]['text'], '付款比例：60%。')

    def test_other_case_can_link_preparsed_views_but_cannot_use_first_case_receipts(self):
        first, path = self.tracked_payment_word()
        cases = self.cases
        for mode in ('original', 'accepted_view'):
            parse(cases.store, path.name, revision_mode=mode)
        second = cases.create('另一案')['id']
        with self.assertRaises(ValueError):
            cases.read_material(second, path.name, revision_mode='original')
        cases.link_materials(second, [path.name])
        handles = set()
        for cid in (first, second):
            for mode, expected in [('original', '付款比例：60%。'), ('accepted_view', '付款比例：50%。')]:
                chunk = cases.read_material(cid, path.name, revision_mode=mode, issue_receipts=True)['chunks'][0]
                self.assertEqual(chunk['text'], expected)
                self.assertNotIn(chunk['read_id'], handles)
                handles.add(chunk['read_id'])
                with cases.db() as db:
                    resolved = db.execute('SELECT case_id,revision_mode,text FROM legal_read_sources '
                                          'JOIN legal_material_links USING(link_id) WHERE read_id=?', (chunk['read_id'],)).fetchone()
                self.assertEqual(tuple(resolved), (cid, mode, expected))

    def test_standalone_word_keeps_no_unreachable_revisions_after_reimport(self):
        from docx import Document
        store = self.cases.store
        path = self.workspace / 'standalone.docx'
        for text in ['第一次导入。', '重新导入。']:
            document = Document()
            document.add_paragraph(text)
            document.save(path)
            store.register(path.name)
            parse(store, path.name)
            with store.db() as db:
                # The active standalone extraction already lives in chunks.
                self.assertEqual(db.execute('SELECT COUNT(*) FROM word_revision_chunks').fetchone()[0], 0)
                self.assertEqual(db.execute('SELECT COUNT(*) FROM word_revision_views').fetchone()[0], 1)
            self.assertEqual(store.read(path.name, revision_mode='original')['chunks'][0]['text'], text)
            parse(store, path.name, revision_mode='accepted_view')
            self.assertEqual(store.read(path.name, revision_mode='original')['chunks'][0]['text'], text)

    def test_two_parsers_starting_from_pending_keep_both_unlinked_word_views(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier, Event
        from store import MaterialStore

        _, path = self.tracked_payment_word(link=False)
        stores = [MaterialStore(self.workspace), MaterialStore(self.workspace)]
        both_read_pending, first_committed = Barrier(2), Event()

        def run(store, mode):
            current = store.current
            first_lookup = True

            def synchronized_current(*args):
                nonlocal first_lookup
                data = current(*args)
                if first_lookup:
                    first_lookup = False
                    self.assertEqual(data[2]['status'], 'pending')
                    both_read_pending.wait(timeout=20)
                    if mode == 'accepted_view':
                        self.assertTrue(first_committed.wait(timeout=20))
                return data

            try:
                with patch.object(store, 'current', synchronized_current):
                    parse(store, path.name, revision_mode=mode)
            finally:
                if mode == 'original':
                    first_committed.set()

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(run, stores, ['original', 'accepted_view']))
        for mode, expected in [('original', ['付款比例：60%。']), ('accepted_view', ['付款比例：50%。', '十日内付款。'])]:
            read = self.cases.store.read(path.name, revision_mode=mode)
            self.assertEqual([chunk['text'] for chunk in read['chunks']], expected)

    def test_restoring_identical_bytes_preserves_case_views_across_standalone_registrations(self):
        from docx import Document
        cases = self.cases
        cid, path = self.tracked_payment_word()
        original_bytes = path.read_bytes()
        for mode in ['accepted_view', 'original']:
            parse(cases.store, path.name, revision_mode=mode)
        Document().save(path)
        cases.store.register(path.name)
        stale = cases.read_material(cid, path.name, revision_mode='accepted_view')
        self.assertFalse(stale['chunks'])
        path.write_bytes(original_bytes)
        cases.store.register(path.name)
        parse(cases.store, path.name, revision_mode='original')
        current = cases.read_material(cid, path.name, revision_mode='accepted_view', issue_receipts=True)
        self.assertEqual([chunk['text'] for chunk in current['chunks']], ['付款比例：50%。', '十日内付款。'])
        self.assertTrue(current['chunks'][0]['read_id'])
        self.assertEqual(current['material_version'], 1)
        implicit = cases.add_note(cid, 'review', '按现在选中的视图核对。', citations=[{'path':path.name,'quote':'60%'}])
        self.assertEqual(implicit['verification'], 'matched')
        self.assertEqual(implicit['citations'][0]['revision_mode'], 'original')

    def test_implicit_word_quote_must_identify_one_archived_view(self):
        cases = self.cases
        cid, path = self.tracked_payment_word()
        parse(cases.store, path.name, revision_mode='original')
        original = cases.read_material(cid, path.name)['chunks'][0]
        ref = {'path':path.name, 'chunk':original['ordinal'], 'location':original['location'], 'quote':'付款比例：'}
        self.assertEqual(cases.validate_citations(cid, [ref])['citations'][0]['revision_mode'], 'original')
        parse(cases.store, path.name, revision_mode='accepted_view')
        ambiguous = cases.add_note(cid, 'review', '保留意见。', citations=[ref])
        self.assertEqual(ambiguous['verification'], 'unverified')
        self.assertNotIn('revision_mode', ambiguous['citations'][0])
        self.assertIn('revision_mode', ''.join(ambiguous['warnings']))
        unique = cases.add_note(cid, 'review', '原始意见。', citations=[dict(ref, quote='60%')])
        self.assertEqual(unique['verification'], 'matched')
        self.assertEqual(unique['citations'][0]['revision_mode'], 'original')
        self.assertEqual(cases.validate_citations(cid, [dict(ref, revision_mode='accepted_view')])['citations'][0]['status'], 'matched')

    def test_source_register_uses_only_the_active_word_view_for_both_quote_and_context(self):
        from source_bound_registers import save_source_bound_register
        cases = self.cases
        cid, path = self.tracked_payment_word()
        for mode in ['original', 'accepted_view']:
            parse(cases.store, path.name, revision_mode=mode)
        digest = cases.read_material(cid, path.name)['sha256']
        ref = {'path':path.name, 'sha256':digest, 'chunk':0, 'quote':'60%'}

        def record(reference):
            return save_source_bound_register(cases, cid, 'corporate', [{'field':'agenda','citation':reference}])

        with self.assertRaisesRegex(ValueError, '逐字引文未匹配'):
            record(ref)
        explicit = cases.validate_citations(cid, [dict(ref, revision_mode='original')])
        self.assertEqual(explicit['citations'][0]['status'], 'unverified')
        same_in_both = record(dict(ref, quote='付款比例：'))
        row = same_in_both['entries'][0]
        self.assertEqual(row['citation']['revision_mode'], 'accepted_view')
        self.assertEqual(row['context'], '付款比例：50%。')
        # A parser upgrade can change surrounding text at the same coordinates.
        with cases.db() as db:
            db.execute('UPDATE chunks SET text=? WHERE path=? AND ordinal=0', ('付款比例：70%。', path.name))
        with self.assertRaisesRegex(ValueError, '逐字引文未匹配'):
            record(dict(ref, quote='付款比例：'))
        self.assertEqual(cases.get(cid)['total_notes'], 1)

    def test_repeated_quote_needs_a_chunk_before_it_can_point_to_one(self):
        cases = self.cases
        cid = cases.create('重复付款条款')['id']
        quote = '支付合同总价的60%。'
        path = self.workspace / 'order.txt'
        path.write_text(quote.ljust(4000, '甲') + quote, encoding='utf8')
        cases.store.register(path.name)
        parse(cases.store, path.name)
        cases.link_materials(cid, [path.name])
        ref = {'path': path.name, 'quote': quote}
        ambiguous = cases.add_note(cid, 'review', '需核对原文位置。', citations=[ref])
        self.assertTrue(ambiguous['warnings'])
        self.assertEqual(ambiguous['verification'], 'unverified')
        self.assertNotIn('chunk', ambiguous['citations'][0])
        exact = cases.validate_citations(cid, [dict(ref, chunk=1)])
        self.assertEqual(exact['citations'][0]['chunk'], 1)
        self.assertFalse(exact['warnings'])
        second = cases.read_material(cid, path.name)['chunks'][1]
        pinned = cases.add_note(cid, 'review', '核对第二处约定。', citations=[dict(ref, location=second['location'])])
        self.assertEqual(pinned['verification'], 'matched')
        self.assertEqual(pinned['citations'][0]['chunk'], 1)
        for wrong in ({'chunk': 0, 'location': second['location']}, {'chunk': 1, 'page': 99}):
            with self.subTest(wrong=wrong):
                note = cases.add_note(cid, 'review', '保留意见待核。', citations=[dict(ref, **wrong)])
                self.assertEqual(note['verification'], 'unverified')
                self.assertEqual(note['content'], '保留意见待核。')
                self.assertTrue(note['warnings'])
                self.assertNotIn('location', note['citations'][0])
                self.assertNotIn('page', note['citations'][0])

    def test_saved_citation_keeps_the_version_parsed_after_linking(self):
        cases = self.cases
        cid = cases.create('合同修改')['id']
        path = self.workspace / 'order.txt'
        quote = '支付合同总价的60%。'
        path.write_text('发货前' + quote, encoding='utf8')
        old = cases.link_materials(cid, [path.name])['materials'][0]
        parse(cases.store, path.name)
        ref = {'path': path.name, 'quote': quote, 'chunk': 0}
        note = cases.add_note(cid, 'review', '原意见。', citations=[ref])
        self.assertEqual(note['verification'], 'matched')
        path.write_text('验收后' + quote, encoding='utf8')
        latest = cases.link_materials(cid, [path.name])['materials'][0]
        parse(cases.store, path.name)
        reopened = CaseStore(self.workspace)
        citation = reopened.read_note(cid, note['id'])['citations'][0]
        old_read = reopened.read_material(cid, citation['path'], version=citation['version'])
        self.assertEqual([chunk['text'] for chunk in old_read['chunks']], ['发货前' + quote])
        self.assertEqual(old_read['sha256'], old['sha256'])
        for identity in ({'version': 1}, {'link_id': old['link_id']}, {'version': 1, 'sha256': latest['sha256']}):
            with self.subTest(identity=identity):
                result = reopened.validate_citations(cid, [dict(ref, **identity)])
                self.assertTrue(result['warnings'])
                self.assertEqual(result['citations'][0]['status'], 'unverified')
                self.assertEqual(result['citations'][0]['version'], 1)
        current = reopened.validate_citations(cid, [dict(ref, version=2)])
        self.assertFalse(current['warnings'])
        self.assertEqual(current['citations'][0]['sha256'], latest['sha256'])


class ContractCitationMcpTests(unittest.IsolatedAsyncioTestCase):
    async def test_record_case_note_keeps_old_source_after_reimport(self):
        from check_business_mcp import call, client
        from docx import Document

        with TemporaryDirectory() as directory:
            workspace = Path(directory)
            source = workspace / 'order.txt'
            quote = '支付合同总价的60%。'
            source.write_text('签署后' + quote, encoding='utf8')
            async with client('business_server.py', workspace) as legal, client('server.py', workspace) as materials:
                cid = (await call(legal, 'create_case', title='合成付款条件修改'))['id']
                linked = await call(legal, 'link_case_materials', case_id=cid, paths=[source.name])
                await call(materials, 'parse_material', path=source.name)
                ref = {'path': source.name, 'quote': quote, 'chunk': 0, 'version': 1,
                       'link_id': linked['materials'][0]['link_id']}
                note = await call(legal, 'record_case_note', case_id=cid, kind='contract_review',
                                  content='原合同约定签署后付款。', citations=[ref])
                self.assertEqual(note['verification'], 'matched')
                wrong = await call(legal, 'record_case_note', case_id=cid, kind='contract_review',
                                   content='位置待核。', citations=[dict(ref, location='page:99:chars:0-8')])
                self.assertEqual(wrong['verification'], 'unverified')
                source.write_text('验收后' + quote, encoding='utf8')
                await call(legal, 'link_case_materials', case_id=cid, paths=[source.name])
                await call(materials, 'parse_material', path=source.name)
                stale = await call(legal, 'record_case_note', case_id=cid, kind='contract_review',
                                   content='复核旧引文。', citations=[ref])
                self.assertEqual(stale['verification'], 'unverified')
                self.assertEqual(stale['citations'][0]['version'], 1)
                original = await call(legal, 'read_case_material', case_id=cid, path=source.name, version=1)
                self.assertEqual(original['chunks'][0]['text'], '签署后' + quote)
                saved = await call(legal, 'read_case_note', case_id=cid, note_id=note['id'])
                self.assertEqual(saved['citations'][0]['location'], original['chunks'][0]['location'])
                selection = {'filename':'历史意见', 'note_id':saved['id'], 'content_sha256':saved['content_sha256']}
                refused = await materials.call_tool('write_contract_opinion', selection)
                self.assertTrue(refused.is_error)
                bound = await materials.call_tool('write_contract_opinion', selection, meta={'qxProject':cid})
                self.assertFalse(bound.is_error, bound)
                result = bound.structured_content or json.loads(bound.content[0].text)
                self.assertEqual(result['case_id'], cid)
                self.assertEqual(result['citations'], saved['citations'])
                self.assertEqual(result['citations'][0]['sha256'], original['sha256'])
                for text in [Path(result['html_path']).read_text('utf8'),
                             '\n'.join(p.text for p in Document(result['word_path']).paragraphs)]:
                    self.assertIn(quote, text)
                    self.assertIn(source.name, text)
                    self.assertIn('版本 1', text)
                    self.assertIn(f"正文第 1 至 {len(original['chunks'][0]['text'])} 个字符", text)
                    self.assertNotIn(original['chunks'][0]['location'], text)
                    self.assertNotIn(original['sha256'], text)
                    self.assertNotIn('SHA-256', text)
                    self.assertNotIn('验收后', text)
                exported = await call(legal, 'export_case', case_id=cid, audience='internal',
                                      note_ids=[note['id'], wrong['id']], filename='历史引文.docx')
                paragraphs = '\n'.join(p.text for p in Document(exported['path']).paragraphs)
                self.assertEqual(note['citations'][0]['location'],original['chunks'][0]['location'])
                self.assertIn(f"正文第 1 至 {len(original['chunks'][0]['text'])} 个字符",paragraphs)
                self.assertIn(original['sha256'],paragraphs)
                self.assertIn('引用版本：1',paragraphs)
                self.assertNotIn(original['chunks'][0]['location'],paragraphs)
                self.assertNotIn('第 99 页',paragraphs)
