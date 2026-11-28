"""Exercise the labor specialty against real source files, notes and calculated rows."""
import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import xlsxwriter
from docx import Document

from business_store import CaseStore
from check_business_mcp import client, call
from employment_decisions import assess_employment_terms
from employment_review import save_employment_review
from reader import parse


class EmploymentSpecialtyTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.cases = CaseStore(self.root)
        self.cid = self.cases.create('虚构劳动材料审查')['id']

    def references(self, filename):
        self.cases.store.register(filename)
        parse(self.cases.store, filename)
        self.cases.link_materials(self.cid, [filename])
        refs, start = [], 0
        while start is not None:
            material = self.cases.read_material(self.cid, filename, start=start, limit=12)
            refs.extend(dict(path=filename, sha256=material['sha256'], chunk=row['ordinal'], quote=row['text'])
                        for row in material['chunks'])
            start = material['next_start']
        return refs

    def test_grouped_sheet_does_not_join_columns_from_two_months_or_use_void_rows(self):
        name = '虚构账表.xlsx'
        headings = ['姓名', '工资期间', '应发工资（元）', '备注', '代扣合计（元）', '实发工资（元）']
        with xlsxwriter.Workbook(self.root / name) as book:
            sheet = book.add_worksheet('已对账')
            sheet.write_row(0, 0, headings)
            sheet.write_row(1, 0, ['喻文', '2026-03', 8600, '', 301, 8000])
            sheet.write_row(2, 0, ['喻文', '2026-04', 7700, '本行为作废的旧稿', 200, 7000])
            sheet.write_row(3, 0, ['喻文', '2026-05', 6600, '', None, 6450])
            split = book.add_worksheet('分月并列')
            split.merge_range('C1:D1', '2026年3月', None)
            split.merge_range('E1:F1', '2026年4月', None)
            split.write_row(1, 0, headings)
            split.write_row(2, 0, ['喻文', '2026-03', 8600, '', 301, 8000])
            dated = book.add_worksheet('标题与行内月份')
            dated.merge_range('C1:F1', '2026年4月', None)
            dated.write_row(1, 0, headings)
            dated.write_row(2, 0, ['喻文', '2026-03', 8600, '', 301, 8000])
            dated.write_row(3, 0, ['喻文', '2026-04', 8600, '已核对', 301, 8000])

        result = assess_employment_terms(self.cases, self.cid, 'payroll', self.references(name),
                                         extract_parameters=True)
        good, void, missing, mixed, inconsistent, consistent = result['parameter_extraction']['groups']
        self.assertEqual(good['calculation']['balance'], '299.00')
        self.assertFalse(good['calculation']['legal_entitlement_verified'])
        self.assertIsNone(void['calculation'], '作废记录不应算出账面差额')
        self.assertIn('扣', ''.join(missing['warnings']))
        self.assertIsNone(missing['calculation'])
        self.assertIsNone(mixed['calculation'], '不同月份的分组列不得拼出账面差额')
        self.assertIsNone(inconsistent['calculation'], '行内月份须与金额列明示的月份一致')
        self.assertEqual(consistent['calculation']['balance'], '299.00')
        saved = self.cases.read_note(self.cid, result['id'], limit=20000)['content']
        self.assertIn('299.00元', saved)
        self.assertIn('2026年4月', saved)

    def test_noncompete_replaces_unsupported_compensation_and_release_conclusions_in_saved_opinion(self):
        name = '竞业协议登记.txt'
        statement = '离职后竞业补偿约定为每月850元。公司称三个月的支付凭证未随案移交。'
        (self.root / name).write_text(statement, encoding='utf-8')
        refs = self.references(name)
        finding = dict(topic='竞业补偿与解除', fact='公司未约定补偿。',
                       basis='劳动者可以解除竞业限制。', source='协议登记',
                       risk='竞业补偿为零。', action='员工可直接解除竞业限制。',
                       citations=refs)
        result = save_employment_review(self.cases, self.cid, 'dispute', [finding])
        saved = self.cases.read_note(self.cid, result['id'], limit=20000)['content']
        self.assertIn(statement, saved)
        self.assertIn('因用人单位原因', saved)
        self.assertIn('劳动者请求解除', saved)
        self.assertIn('额外支付三个月', saved)
        self.assertNotIn('公司未约定补偿。', saved)
        self.assertNotIn('员工可直接解除竞业限制。', saved)
        self.assertIn(saved, result['user_summary'])

    def test_fixture_round_trips_through_mcp_and_exports_selected_records(self):
        fixture = Path(__file__).resolve().parents[1] / 'evals/practice-specialties/qx-employment-review.json'
        agreement, wages = json.loads(fixture.read_text(encoding='utf-8'))['materials']
        (self.root / agreement['name']).write_text(agreement['text'], encoding='utf-8')
        with xlsxwriter.Workbook(self.root / wages['name']) as book:
            sheet = book.add_worksheet('明细')
            for row, cells in enumerate(wages['rows']):
                sheet.write_row(row, 0, cells)

        async def exercise():
            filenames = [agreement['name'], wages['name']]
            async with client('server.py', self.root) as materials:
                for name in filenames:
                    await call(materials, 'import_material', path=name)
                    await call(materials, 'parse_material', path=name)
            self.cases.link_materials(self.cid, filenames)
            async with client('business_server.py', self.root) as legal:
                refs = {}
                for name in filenames:
                    data = await call(legal, 'read_case_material', case_id=self.cid, path=name, limit=12)
                    refs[name] = [dict(path=name, sha256=data['sha256'], chunk=r['ordinal'], quote=r['text'])
                                  for r in data['chunks']]
                amounts = await call(legal, 'assess_employment_terms', case_id=self.cid, review_stage='payroll',
                                     citations=refs[wages['name']], extract_parameters=True)
                first, second = amounts['parameter_extraction']['groups']
                self.assertEqual(first['calculation']['balance'], '120.00')
                self.assertIsNone(second['calculation'])
                terms = await call(legal, 'assess_employment_terms', case_id=self.cid, review_stage='noncompete',
                                   citations=refs[agreement['name']])
                findings = [dict(topic='离职后竞业补偿及解除', fact=agreement['text'],
                                 basis='劳动争议解释一第36至39条，具体适用另核。',
                                 source=agreement['name'], risk='是否收款和是否提出解除请求均待核实。',
                                 action='调取离职、实际履行、付款及请求材料。', citations=refs[agreement['name']])]
                review = await call(legal, 'save_employment_review', case_id=self.cid, stage='dispute',
                                    findings=findings)
                ids = [result['id'] for result in (amounts, terms, review)]
                for note_id in ids:
                    note = await call(legal, 'read_case_note', case_id=self.cid, note_id=note_id)
                    self.assertEqual(note['id'], note_id)
                doc = await call(legal, 'export_case', case_id=self.cid, note_ids=ids, audience='internal')
                words = '\n'.join(p.text for p in Document(doc['path']).paragraphs)
                for expected in ('每月补偿900元', '120.00元', 'CQ-72', '代扣合计', '劳动者请求解除'):
                    self.assertIn(expected, words)

        asyncio.run(exercise())

    def test_keep_release_evidence_request_and_scope_submission_state(self):
        name = '移交清单.txt'
        statement = '协议复印件已提交。补偿回单本次未提交。是否已经请求解除竞业限制待核。'
        (self.root / name).write_text(statement, encoding='utf-8')
        refs = self.references(name)
        finding = dict(topic='竞业解除证据', fact='协议、补偿回单、邮件均未提交。',
                       basis='请求解除的条件待核。', source=name, risk='该协议已经自动解除。',
                       action='建议调取：1）履行资料；2）员工是否提出解除竞业限制的邮件和签收凭证；3）工资流水。',
                       pending='上述材料均未提交。', citations=refs)
        result = save_employment_review(self.cases, self.cid, 'dispute', [finding])
        saved = self.cases.read_note(self.cid, result['id'], limit=16000)['content']
        self.assertIn('2）员工是否提出解除竞业限制的邮件和签收凭证', saved)
        self.assertNotIn('均未提交', saved)
        self.assertNotIn('该协议已经自动解除。', saved)
        self.assertEqual(saved.count('竞业解除须分路径核对'), 1)
        self.assertIn('协议复印件已提交', saved)
        self.assertIn('补偿回单本次未提交', saved)

    def test_release_rule_keeps_the_statutory_period_separate_from_consecutive_months_in_evidence(self):
        name = '员工书面说明.txt'
        months = '本人在备用账户连续三个月未收到竞业补偿。'
        (self.root / name).write_text(months, encoding='utf-8')
        refs = self.references(name)
        finding = dict(topic='劳动者请求解除竞业限制', source=name, citations=refs,
                       fact=months, basis='第38条必须连续三个月未支付经济补偿才适用。',
                       risk='若后续核实确因单位原因连续三个月未付，员工据此请求解除的，存在被支持的可能。',
                       action='先核对本人在备用账户连续三个月未收到竞业补偿的陈述，再查工资账户流水。',
                       pending='是否采取过其他支付方式待核。')
        result = save_employment_review(self.cases, self.cid, 'dispute', [finding])
        saved = self.cases.read_note(self.cid, result['id'], limit=16000)['content']
        self.assertNotIn('必须连续三个月', saved)
        self.assertNotIn('因单位原因连续三个月未付', saved)
        self.assertIn('备用账户连续三个月未收到竞业补偿', saved)
        self.assertIn('是否须连续', saved)
