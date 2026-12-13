import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from legal_corpus import inventory, kind, law_metadata, mk_metadata, relative_name, stage_kb


class ArchiveChecks(unittest.TestCase):
    def test_law_inventory_checks_the_printed_heading_against_the_filename(self):
        def check(text):
            return law_metadata(text.encode(),'威海市制定地方性法规条例_20241125.md')
        self.assertEqual(check('**威海市制定地方性\\\n法规条例**\n第一条　正文。')['printed_title_check'],'matched')
        mismatch=check('日照市物业管理条例\n（2024年11月25日通过）\n第一条　正文。')
        self.assertEqual((mismatch['printed_title_check'],mismatch['printed_title_candidate']),('review','日照市物业管理条例'))
        self.assertEqual(check('第一条　正文中提到威海市制定地方性法规条例。')['printed_title_check'],'no_heading')

    def test_archive_bytes_aliases_and_replay(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            expanded = root / 'expanded'
            expanded.mkdir()
            archive = root / 'sample.zip'
            original = '合成模板 · 合同公证\n民法通则'.encode()
            with ZipFile(archive,'w') as package:
                for name in ('a/one.md','b/two.md'):
                    package.writestr(name,original)
                    f = expanded/name
                    f.parent.mkdir()
                    f.write_bytes(original)
            preview = inventory(archive,expanded)
            self.assertEqual(preview,inventory(archive,expanded))
            self.assertEqual(preview['summary']['unique'],1)
            stage_kb(preview, root)
            stage_kb(preview, root)
            from knowledge import KnowledgeStore
            kb = KnowledgeStore(root/'review-workspace')
            with kb.store.db() as db:
                self.assertEqual(db.execute('select count(*) from archive_origins').fetchone()[0],2)
                self.assertEqual(db.execute('select count(*) from kb_documents').fetchone()[0],1)
                metadata = json.loads(db.execute('select metadata_json from archive_qualities').fetchone()[0])
                self.assertEqual(metadata['review_state'],'needs_review')
                self.assertIn('民法通则', metadata['markers'])
            project = 'archive-review-'+preview['sha256'][:12]
            allowed = KnowledgeStore(root/'review-workspace',project)
            other = KnowledgeStore(root/'review-workspace','another-matter')
            hit = allowed.search('公证')['matches'][0]
            self.assertTrue(allowed.citation(hit['citation']))
            self.assertFalse(other.search('公证')['matches'])
            with self.assertRaises(ValueError):
                other.citation(hit['citation'])
            second = root/'second.zip'
            with ZipFile(second,'w') as package:
                package.writestr('b/two.md',original)
            second_preview=inventory(second,expanded)
            stage_kb(second_preview,root)
            with kb.store.db() as db:
                paths = [kb.store.safe(x[0]) for x in db.execute('select path from kb_documents')]
                self.assertEqual(len(paths),2)
                self.assertTrue(paths[0].samefile(paths[1]))
                aliases=db.execute('select count(distinct scope) from archive_origins').fetchone()[0]
                self.assertEqual(aliases,2)
            self.assertEqual(allowed.list()['total'],1)
            (expanded/'a/one.md').write_bytes(b'changed')
            self.assertEqual(inventory(archive,expanded)['summary']['issues'],{'expanded_bytes_differ':1})

    def test_private_outline_uses_only_located_generic_headings(self):
        from legal_corpus import preview_outline
        from knowledge import KnowledgeStore
        with TemporaryDirectory() as scratch:
            root=Path(scratch)
            expanded=root/'source'
            expanded.mkdir()
            name='合成项目报告.md'
            body='合成项目报告\n一、调查范围\n某合成标的公司交易 18888 元\n第二章 风险提示\n股权结构涉及某甲\n'
            (expanded/name).write_text(body,'utf-8')
            with ZipFile(root/'mock.zip','w') as archive:
                archive.write(expanded/name,name)
            report=inventory(root/'mock.zip',expanded)
            stage_kb(report,root)
            output=preview_outline(report,root)
            payload=json.loads(output.read_text('utf-8'))
            self.assertEqual(payload['allowed_use'],'private_review')
            self.assertEqual([h['heading'] for h in payload['headings']],['调查范围','风险提示'])
            self.assertNotIn('合成标的',output.read_text('utf-8'))
            self.assertNotIn('18888',output.read_text('utf-8'))
            kb=KnowledgeStore(root/'review-workspace',payload['project'])
            for entry in payload['headings']:
                read=kb.citation(entry['citation'])
                self.assertEqual(read['text'][entry['char_start']:entry['char_end']],entry['heading'])
            self.assertEqual(kb.list()['total'],1)
            with self.assertRaises(ValueError):
                kb.store.safe(output)
            other=KnowledgeStore(root/'review-workspace','foreign')
            self.assertEqual(other.list()['total'],0)
            with self.assertRaises(ValueError):
                other.citation(payload['headings'][0]['citation'])

    def test_review_generation_replays_same_names_without_overwriting(self):
        from legal_corpus import stage_laws
        from cn_contract.library.catalog import iter_records
        with TemporaryDirectory() as scratch:
            root=Path(scratch)
            expanded=root/'source'
            directory=expanded/'laws'
            directory.mkdir(parents=True)
            with ZipFile(root/'example.zip','w') as archive:
                for date,value in [('20200101','旧条款'),('20240101','新条款')]:
                    name='示例法_'+date+'.md'
                    raw=('**第一条** '+value).encode()
                    (directory/name).write_bytes(raw)
                    archive.writestr('laws/'+name,raw)
            preview=inventory(root/'example.zip',expanded)
            stage_laws(preview,root,activate=True)
            first=json.loads((root/'law-stage.json').read_text('utf-8'))
            stage_laws(preview,root)
            again=json.loads((root/'law-stage.json').read_text('utf-8'))
            self.assertEqual(first['generation'],again['generation'])
            self.assertTrue(again['activated'])
            self.assertEqual(again['inserted'],0)
            self.assertEqual(again['reused_member_paths'],2)
            records=list(iter_records(root/'law-library'))
            self.assertEqual(len({r.version_id for r in records}),2)
            self.assertTrue(all(r.fields['legal_status']=='unknown' for r in records))

    def test_replay_with_old_splitter_keeps_frozen_generation_and_reparses_source(self):
        from legal_corpus import stage_laws
        from cn_contract.library.catalog import connection
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            source = root/'source'
            source.mkdir()
            name = '示例条例_20240101.md'
            (source/name).write_text('示例条例\n第一条　设立。\n第二条　施行。', 'utf-8')
            with ZipFile(root/'laws.zip','w') as package:
                package.write(source/name,name)
            report = inventory(root/'laws.zip',source)
            stage_laws(report,root,activate=True)
            old = root/'law-library'
            original_pointer = (old/'current.json').read_bytes()
            with connection(old,writable=True) as db:
                db.execute("UPDATE records SET record_json=json_set(record_json,'$.fields.splitter_version','v2')")
            stage_laws(report,root,activate=True)
            refreshed = json.loads((root/'law-stage.json').read_bytes())
            self.assertEqual((old/'current.json').read_bytes(),original_pointer)
            self.assertNotEqual(Path(refreshed['library_root']),old)
            self.assertEqual(refreshed['reused_member_paths'],0)
            self.assertEqual(refreshed['inserted'],1)
            with connection(Path(refreshed['library_root'])) as db:
                self.assertEqual([r[0] for r in db.execute("SELECT json_extract(fragment_json,'$.article') FROM fragments WHERE json_extract(fragment_json,'$.article') IS NOT NULL ORDER BY ordinal")],['第一条','第二条'])
            stage_laws(report,root,activate=True)
            replay = json.loads((root/'law-stage.json').read_bytes())
            self.assertEqual(replay['generation'],refreshed['generation'])
            self.assertEqual(replay['reused_member_paths'],1)

    def test_corrupt_office_member_keeps_hash_and_other_members(self):
        with TemporaryDirectory() as scratch:
            folder=Path(scratch)
            (folder/'broken.docx').write_bytes(b'PK-not-a-package')
            (folder/'valid.md').write_bytes(b'valid')
            with ZipFile(folder/'in.zip','w') as z:
                for name in ('broken.docx','valid.md'):
                    z.write(folder/name,name)
            receipt=inventory(folder/'in.zip',folder)
            self.assertEqual(receipt['summary']['files'],2)
            self.assertEqual(receipt['summary']['unique'],2)
            self.assertIn('issue',receipt['files'][0])
            self.assertNotIn('issue',receipt['files'][1])

    def test_rejected_paths_and_type(self):
        for unsafe in ('../outside.doc','/x.doc','C:/x','ok/CON.txt','file:stream','A\\..\\x','bad./a'):
            with self.subTest(unsafe=unsafe), self.assertRaises(ValueError):
                relative_name(unsafe)
        from io import BytesIO
        from docx import Document
        raw = BytesIO()
        Document().save(raw)
        self.assertEqual(kind(raw.getvalue(),'.doc'),'docx')
        from reader import parse
        from store import MaterialStore
        with TemporaryDirectory() as scratch:
            path = Path(scratch)/'原名.doc'
            doc = Document()
            doc.add_paragraph('合成可读条款')
            raw = BytesIO()
            doc.save(raw)
            payload = bytearray(raw.getvalue())
            # Toggle standard DEFLATE compression-speed bits in local and central headers.
            with ZipFile(BytesIO(payload)) as z:
                import struct
                for entry in z.infolist():
                    if entry.compress_type == 8:
                        i=entry.header_offset+6
                        struct.pack_into('<H',payload,i,struct.unpack_from('<H',payload,i)[0] | 6)
                i = z.start_dir
                while payload[i:i+4] == b'PK\x01\x02':
                    if struct.unpack_from('<H',payload,i+10)[0] == 8:
                        struct.pack_into('<H',payload,i+8,struct.unpack_from('<H',payload,i+8)[0]|6)
                    i += 46 + sum(struct.unpack_from('<HHH',payload,i+28))
            path.write_bytes(payload)
            store = MaterialStore(scratch)
            store.register(path)
            result = parse(store,path)
            self.assertEqual(result['revision_mode'],'original')
            self.assertEqual(result['status'],'ready')
            self.assertTrue(any('OOXML' in w for w in result['warnings']))
            self.assertEqual(path.read_bytes(),payload)
            # A compression-speed hint does not authorize password-protected content.
            from cn_contract.documents.docx_adapter import read_package
            from cn_contract.config import load_settings
            from cn_contract.security import ServiceError
            with ZipFile(BytesIO(payload)) as z:
                first = z.infolist()[0]
                for at in (first.header_offset+6,z.start_dir+8):
                    struct.pack_into('<H',payload,at,struct.unpack_from('<H',payload,at)[0]|1)
            with self.assertRaises(ServiceError):
                read_package(bytes(payload),load_settings())

    def test_candidate_boundaries_and_title_conflict(self):
        md = '第一条 附件 ![](media/missing.png)\n关于《合成条例（草案）》的说明\n段落'
        row = law_metadata(md.encode(),'示例条例.md')
        self.assertEqual(row['legal_status'],'unknown')
        self.assertIsNone(row['filename_date_candidate'])
        self.assertEqual(md[row['report_start_candidate']:].splitlines()[0],'关于《合成条例（草案）》的说明')
        self.assertEqual(row['missing_attachment_candidates'][0]['target'],'media/missing.png')
        row = mk_metadata(['注册商标变更注册人地址申请书.doc'],
            [{'text':'注册商标变更注册人名义申请书\n征求意见稿', 'ordinal':1, 'location':'L1'}], 'doc',[], 'ready')
        self.assertTrue(row['title_conflict_candidate'])
        self.assertIn('draft_rule',row['type_candidates'])
        for name,fmt in [('演示.ppt','ppt'),('数据.xlsx','xlsx')]:
            unknown = mk_metadata(['MK26/律师尽职调查报告/'+name], [],fmt,[],'ready')
            self.assertEqual(unknown['type_candidates'],['unknown'])
            self.assertEqual(unknown['allowed_use'],'private_review')
        self.assertFalse(unknown['spreadsheet']['formulas_executed'])
        self.assertIn('缓存',unknown['limitations'])

    def test_binary_spreadsheet_keeps_original_column_offset(self):
        from contextlib import nullcontext
        from types import SimpleNamespace
        from unittest.mock import patch
        from uuid import uuid4
        from cn_contract.documents.material_adapter import parse_material
        sheet=SimpleNamespace(start=(1,3),iter_rows=lambda:iter([['',''],['甲','乙']]))
        book=SimpleNamespace(sheet_names=['示例'], get_sheet_by_name=lambda _:sheet)
        with patch('python_calamine.CalamineWorkbook.from_filelike',return_value=nullcontext(book)):
            result=parse_material(b'', '合成.xls',uuid4(),SimpleNamespace())
        self.assertTrue(any(a.element_id=='row[2]:cells:R2C4-R2C5' and a.quote=='甲\t乙' for a in result.anchors))

    def test_word97_uses_fib_rejects_encryption_and_out_of_range(self):
        from contextlib import nullcontext
        from io import BytesIO
        import struct
        from unittest.mock import patch
        from types import SimpleNamespace
        from legacy_doc import ExtractionOptions, LegacyDocError
        from cn_contract.documents.material_adapter import _word97_main_text
        sentence = '仅正文。'
        word = bytearray(1024)
        struct.pack_into('<HH',word,0,0xa5ec,0xc1)
        struct.pack_into('<H',word,32,14)
        struct.pack_into('<H',word,62,22)
        struct.pack_into('<H',word,152,93)
        struct.pack_into('<II',word,24,512,520)
        struct.pack_into('<I',word,76,4)
        word[512:520] = sentence.encode('utf-16le')
        pieces = bytearray(16)
        struct.pack_into('<II',pieces,0,0,4)
        struct.pack_into('<I',pieces,10,512)
        table = b'bad candidate'*2 + b'\x02'+struct.pack('<I',16)+pieces
        struct.pack_into('<II',word,0x1a2,len(table)-21,21)
        def stream(name):
            return word if name=='WordDocument' else table
        provider = SimpleNamespace(exists=lambda name:False, get_size=lambda name:len(stream(name)),
                                   openstream=lambda name:BytesIO(stream(name)))
        with patch('olefile.OleFileIO',side_effect=lambda *a:nullcontext(provider)):
            self.assertEqual(_word97_main_text(bytes(2200),ExtractionOptions()),sentence)
            struct.pack_into('<H',word,10,0x100)
            with self.assertRaises(LegacyDocError): _word97_main_text(bytes(2200),ExtractionOptions())
            struct.pack_into('<H',word,10,0)
            struct.pack_into('<I',word,0x1a2,len(table)+100)
            with self.assertRaises(LegacyDocError): _word97_main_text(bytes(2200),ExtractionOptions())

    def test_splitter_version_preserves_prior_coordinates(self):
        from types import SimpleNamespace
        from cn_contract.library.law_sections import split_law
        raw = '**合成条例**\n**第一条** 合成文本\n> **第二条之一**\n合成附加条文'
        record = SimpleNamespace(record_id='0'*64, version_id='1'*64, fields={})
        old = split_law(record,raw)
        self.assertEqual([f.article for f in old],[None])
        record.fields['splitter_version']='v2'
        new = split_law(record,raw)
        self.assertEqual([f.article for f in new],[None,'第一条','第二条之一'])
        self.assertTrue(raw[new[1].start:new[1].end].startswith('**第一条**'))

    def test_pdf_empty_page_is_visible_as_unread(self):
        from unittest.mock import patch
        import pypdfium2
        from reader import parse
        from store import MaterialStore
        with TemporaryDirectory() as scratch:
            path = Path(scratch)/'合成空白.pdf'
            pdf = pypdfium2.PdfDocument.new()
            pdf.new_page(300,400).close()
            pdf.save(str(path)); pdf.close()
            store=MaterialStore(scratch)
            store.register(path)
            with patch('material_scan.ocr_rows', return_value=([],[])):
                result=parse(store,path)
            self.assertEqual(result['status'],'no_text')
            self.assertEqual(result['unread_pages'],[1])
            self.assertEqual(result['failed_pages'],[])

    def test_tall_page_seam_is_one_physical_region(self):
        from material_scan import tall_page_rows
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument.new()
        page = doc.new_page(600, 4000)
        # Synthetic recognition supplies the same line on both sides of each band's overlap.
        strips = []
        def extract(image, number, native_regions):
            top = 1440 * len(strips)
            strips.append(top)
            rows = []
            for y in (100,1510,3000,4500,6050,7900):
                if 0 <= y-top < image.height-24:
                    b = [[12,y-top],[350,y-top],[350,y-top+18],[12,y-top+18]]
                    rows.append({'value':str(y), 'location':'page:1:ocr-row:1:layout:'+json.dumps({'boxes':[b],'flags':[],'scores':[1]})})
            return rows,[]
        try:
            rows,_ = tall_page_rows(page,1,extract=extract)
        finally:
            page.close()
            doc.close()
        self.assertEqual([r['value'] for r in rows],['100','1510','3000','4500','6050','7900'])
        self.assertTrue(all(r['page'] == 1 for r in rows))
        info = json.loads(rows[-1]['location'].split(':layout:')[1])
        self.assertGreater(info['boxes'][0][0][1], 7800)
        self.assertLess(info['pdf_boxes'][0][0][1], 100)


if __name__ == '__main__':
    unittest.main()
