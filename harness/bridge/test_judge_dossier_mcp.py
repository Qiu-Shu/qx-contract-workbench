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
