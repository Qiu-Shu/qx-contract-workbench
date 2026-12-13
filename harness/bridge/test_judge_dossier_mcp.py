"""Exercise the legal server exactly as a conversation does, with fictional inputs."""
import asyncio
import hashlib
import json
from pathlib import Path

from docx import Document

from check_business_mcp import call, client


def test_judge_dossier_through_stdio(tmp_path):
    async def run():
        async with client('business_server.py', tmp_path) as legal:
            names = {tool.name for tool in (await legal.list_tools()).tools}
            assert 'generate_judge_dossier' in names
            example = (Path(__file__).resolve().parents[1] / 'config/skills' /
                       'judge-background-dossier/examples/example.json')
            spec = json.loads(example.read_text(encoding='utf-8'))
            filename = '庭前准备.docx'
            receipt = await call(legal, 'generate_judge_dossier', spec=spec, filename=filename)
            path = tmp_path / receipt['relative_path']
            assert path == tmp_path / 'drafts' / filename
            assert Path(receipt['path']) == path
            assert receipt['status'] == 'draft'
            original = path.read_bytes()
            assert hashlib.sha256(original).hexdigest() == receipt['sha256']
            report = Document(path)
            assert report.paragraphs[0].text == spec['title']
            assert len(report.tables) == 2
            assert report.tables[0].cell(0, 0).text == '序号'
            assert receipt['source_ledger'][0]['status'] == 'pending'
            assert any('未绑定材料读取记录' in p.text for p in report.paragraphs)

            limited = {'title': '虚构法官甲的庭前待核提纲', 'blocks': [
                {'type': 'body', 'text': '同名尚待核对。没有可核实文书，无法计算个人改判率。'},
                {'type': 'table', 'headers': ['来源', '状态'], 'widths': [7, 8],
                 'rows': [['用户提供的公告编号 X-01', '待核实']]},
            ]}
            second = await call(legal, 'generate_judge_dossier', spec=limited, filename=filename)
            second_path = Path(second['path'])
            assert second_path != path and path.read_bytes() == original
            limited_report = Document(second_path)
            assert limited_report.paragraphs[1].text == limited['blocks'][0]['text']
            assert limited_report.tables[0].cell(1, 0).text.endswith('X-01')

            placeholder = {'title': '测试标题', 'blocks': [
                {'type': 'body', 'text': '测试标题'}, *limited['blocks'][1:]]}
            malformed = {**limited, 'blocks': [
                *limited['blocks'][:-1], {**limited['blocks'][-1], 'rows': [['多', '出', '一列']]}]}
            invalid = [
                ({'blocks': [{'type': 'body', 'text': 'probe'}]}, 'probe.docx'),
                ({'title': 'probe', 'blocks': [{'type': 'body', 'text': 'probe'}]}, 'probe.docx'),
                (placeholder, filename),
                ({'title': '虚构草稿', 'blocks': [{'type': 'pagebreak'}]}, filename),
                ({'title': '空提纲', 'blocks': []}, filename),
                (limited, '../outside.docx'),
                (malformed, filename),
            ]
            for bad_spec, bad_name in invalid:
                rejected = await legal.call_tool('generate_judge_dossier', {
                    'spec': bad_spec, 'filename': bad_name})
                assert rejected.is_error
            assert set(tmp_path.rglob('*.docx')) == {path, second_path}
            assert not (tmp_path.parent / 'outside.docx').exists()
    asyncio.run(run())


def test_hearing_sources_require_case_read_and_exact_live_version(tmp_path):
    async def run():
        source = tmp_path / '虚构交接记录.txt'
        source.write_text('甲方在十日内支付余款。', encoding='utf-8')
        async with client('server.py', tmp_path) as materials:
            await call(materials, 'import_material', path=source.name)
            await call(materials, 'parse_material', path=source.name)
        async with client('business_server.py', tmp_path) as legal:
            first = (await call(legal, 'create_case', title='虚构一案'))['id']
            second = (await call(legal, 'create_case', title='虚构二案'))['id']
            for case in (first, second):
                await call(legal, 'link_case_materials', case_id=case, paths=[source.name])
            read = await call(legal, 'read_case_material', case_id=first, path=source.name)
            same = await call(legal, 'read_case_material', case_id=first, path=source.name)
            read_id = read['chunks'][0]['read_id']
            assert read_id == same['chunks'][0]['read_id']
            other = await call(legal, 'read_case_material', case_id=second, path=source.name)
            assert other['chunks'][0]['read_id'] != read_id
            historical = await call(legal, 'read_case_material', case_id=first, path=source.name, version=1)
            assert 'read_id' not in historical['chunks'][0]
            judgment = {'judgment': '核对支付期限', 'kind': 'material', 'read_id': read_id, 'quote': '十日内支付余款'}
            rows = [judgment, {**judgment, 'quote': '五日内支付'},
                    {**judgment, 'read_id': other['chunks'][0]['read_id']},
                    {**judgment, 'read_id': read['sha256']},
                    {'judgment': '据称款项已付', 'kind': 'oral', 'reason': '当事人口述'},
                    {'judgment': '交接人身份', 'kind': 'pending', 'reason': '需补签收单'}]
            spec = {'title': '虚构案件开庭提纲', 'case_id': first, 'blocks': [
                {'type': 'body', 'text': '庭前向交接人核对付款条件。'},
                {'type': 'source_ledger', 'rows': rows}]}

        # The lazy tool may start a new server process between the read and delivery.
        async with client('business_server.py', tmp_path) as legal:
            result = await call(legal, 'generate_judge_dossier', spec=spec)
            assert Path(result['path']).parent == tmp_path / 'drafts' / first
            rejected = await legal.call_tool('generate_judge_dossier', {'spec': {**spec, 'case_id': 'unknown'}})
            assert rejected.is_error
            ledger = result['source_ledger']
            assert result['case_id'] == first
            assert [row['status'] for row in ledger] == ['material', 'pending', 'pending', 'pending', 'oral', 'pending']
            assert ledger[0]['version'] == 1 and ledger[0]['chunk'] == 0
            assert ledger[0]['sha256'] == read['sha256'] and ledger[0]['location'] == read['chunks'][0]['location']
            assert all('path' not in item and 'quote' not in item for item in ledger[1:])
            doc = Document(result['path'])
            assert [el.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}anchor')
                    for el in doc.element.xpath('.//w:hyperlink')] == ['QxDossierRef1']
            assert len(doc.element.xpath('.//w:bookmarkStart[@w:name="QxDossierRef1"]')) == 1
            assert all(ledger[0]['location'] not in p.text for p in doc.paragraphs)
            assert doc.tables[0].cell(5, 1).text.startswith('当事人口述')
            assert any(p.text == judgment['quote'] for p in doc.paragraphs)
            assert any(read['sha256'] in p.text for p in doc.paragraphs)
            source.write_text('甲方在二十日内支付。', encoding='utf-8')
            stale = await call(legal, 'generate_judge_dossier', spec=spec)
            assert stale['source_ledger'][0]['status'] == 'pending'
            assert not Document(stale['path']).element.xpath('.//w:hyperlink')
    asyncio.run(run())
