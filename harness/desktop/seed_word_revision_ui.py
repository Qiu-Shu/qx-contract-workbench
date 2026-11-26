"""Save two independent synthetic opinions through MCP and read them in a fresh MCP process."""
import asyncio
import hashlib
import json
import sys
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'bridge'))
from check_business_mcp import call, client


def tracked_contract(path):
    document = Document()
    document.add_paragraph('本合同仅用于虚构采购案验收。')
    paragraph = document.add_paragraph('付款比例：')
    for index, (tag, value) in enumerate([('del', '60%'), ('ins', '50%')], 1):
        change = OxmlElement('w:' + tag)
        change.set(qn('w:id'), str(index))
        change.set(qn('w:author'), '合成审阅人')
        change.set(qn('w:date'), '2026-11-25T08:00:00Z')
        run = OxmlElement('w:r')
        text = OxmlElement('w:delText' if tag == 'del' else 'w:t')
        text.text = value
        run.append(text)
        change.append(run)
        paragraph._p.append(change)
    paragraph.add_run('。')
    document.save(path)


async def seed(workspace):
    source = workspace / '虚构采购修订合同.docx'
    tracked_contract(source)
    original_sha = hashlib.sha256(source.read_bytes()).hexdigest()
    opinions = []
    async with client('server.py', workspace) as materials, client('business_server.py', workspace) as legal:
        await call(materials, 'import_material', path=source.name)
        case = await call(legal, 'create_case', title='虚构采购案双视图')
        case_id = case['id']
        await call(legal, 'link_case_materials', case_id=case_id, paths=[source.name])
        for view, label, rate in [('original', '原始稿', '60%'), ('accepted_view', '接受修订稿', '50%')]:
            await call(materials, 'parse_material', path=source.name, revision_mode=view)
            receipt = await call(legal, 'read_case_material', case_id=case_id, path=source.name,
                                 version=1, revision_mode=view)
            quote = '付款比例：' + rate + '。'
            chunk = next((row for row in receipt['chunks'] if row['text'] == quote), None)
            assert chunk, (view, quote, [row['text'] for row in receipt['chunks']])
            assert receipt['sha256'] == original_sha and receipt['material_version'] == 1, receipt
            content = label + '审查意见：依本稿核对付款比例，约定为' + rate + '。'
            citation = {'path': source.name, 'sha256': original_sha, 'version': 1, 'revision_mode': view,
                        'chunk': chunk['ordinal'], 'quote': quote}
            note = await call(legal, 'record_case_note', case_id=case_id, kind='contract_review',
                              content=content, citations=[citation], request_id='opinion-' + view)
            assert note['verification'] == 'matched' and not note['warnings'], note
            opinions.append({'view': view, 'label': label, 'quote': quote, 'content': content, 'noteId': note['id']})

    # Reopen the persisted case after both views have been parsed; no in-memory note or citation is reused.
    async with client('business_server.py', workspace) as reopened:
        history = await call(reopened, 'get_case', case_id=case_id, include_history=True)
        assert len({row['id'] for row in history['notes']}) == len(opinions) == 2
        for opinion in opinions:
            args = {'case_id': case_id, 'note_id': opinion['noteId']}
            result = await call(reopened, 'read_case_note', **args)
            assert result['content'] == opinion['content'] and result['verification'] == 'matched', result
            [citation] = result['citations']
            assert (citation['revision_mode'], citation['quote'], citation['sha256'], citation['version']) == (
                opinion['view'], opinion['quote'], original_sha, 1), citation
            opinion.update(args=args, result=result)
    assert hashlib.sha256(source.read_bytes()).hexdigest() == original_sha
    return {'source': str(source), 'sha256': original_sha, 'caseId': case_id, 'opinions': opinions, 'history': history}


if __name__ == '__main__':
    print(json.dumps(asyncio.run(seed(Path(sys.argv[1])))))
