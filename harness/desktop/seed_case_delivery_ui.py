"""Create a fictional saved case through real local tools for the desktop replay."""
import asyncio
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

from docx import Document

source_run = os.environ.get('QX_QA_SOURCE') == '1'
sys.path.insert(0, str((Path(__file__).resolve().parents[1] if source_run else Path(os.environ['QX_QA_PAYLOAD'])) / 'bridge'))
from check_business_mcp import call, client
from privacy import prepare_upload, finalize_review


async def seed(data, session_id):
    workspace = data / 'workspace'
    workspace.mkdir(parents=True)
    vault = data / '.qx-private' / 'uploads'
    source = workspace / '合成交接记录.docx'
    quote = '样品交付期限为十天。'
    word = Document()
    word.add_heading('合成交接记录', level=1)
    word.add_paragraph(quote)
    if source_run:
        for text in ['采购订单', '合同总价101元。', '按清单发货。', '送货单随附。',
                     '第七段：预付款按合同总价的60%支付。', '交付前通知。', '双方各执一份。',
                     '附件为订单组成部分。', '附件一：同一笔预付款按合同总价的50%支付。']:
            word.add_paragraph(text)
    word.save(source)
    events = []

    async def invoke(proc, group, name, **args):
        result = await call(proc, name, **args)
        events.append({'name': 'mcp__qx_' + group + '__' + name, 'args': args, 'result': result})
        return result

    async with client('server.py', workspace) as material:
        await call(material, 'import_material', path=source.name)
        await call(material, 'parse_material', path=source.name)
        async with client('business_server.py', workspace) as legal:
            case = await invoke(legal, 'legal', 'create_case', title='合成交付验收案')
            case_id = case.get('id') or case['case']['id']
            await invoke(legal, 'legal', 'link_case_materials', case_id=case_id, paths=[source.name])
            read = await invoke(legal, 'legal', 'read_case_material', case_id=case_id, path=source.name)
            chunk = next(c for c in read['chunks'] if quote in c['text'])
            outline = await invoke(legal, 'legal', 'generate_judge_dossier', filename='合成开庭提纲.docx', spec={
                'title': '合成案开庭提纲', 'case_id': case_id,
                'blocks': [{'type': 'body', 'text': '庭前核对交付期限。'}, {'type': 'source_ledger', 'rows': [
                    {'judgment': '交付期限为十天', 'kind': 'material', 'quote': quote, 'read_id': chunk['read_id']},
                    {'judgment': '客户称已交接', 'kind': 'oral', 'reason': '客户口述，交接单待补。'},
                    {'judgment': '签收人身份待核', 'kind': 'pending', 'reason': '签收原件待提供。'}]}]})
            assert [s['status'] for s in outline['source_ledger']] == ['material', 'oral', 'pending']
            if source_run:
                receipt = await call(legal, 'read_case_material', case_id=case_id, path=source.name, start=6)
                refs = [t['source'] for t in receipt['payment_review']['terms']]
                assert receipt['total_chunks'] == 11 and len(refs) == 2
                saved = await call(legal, 'record_case_note', case_id=case_id, kind='contract_review',
                                   content='订单总价101元，预付款比例请核对。', citations=refs)
                note = await invoke(legal, 'legal', 'read_case_note', case_id=case_id, note_id=saved['id'])
                assert [c['chunk'] for c in note['citations']] == [6, 10]
                assert note['content_sha256'] == saved['content_sha256'] and note['verification'] == 'unverified'

        raw = data / '合成客户.txt'
        raw.write_text('姓名：林晓岚。', encoding='utf-8')
        owner = {'session': session_id, 'project': case_id, 'revision': 1}
        prepared = prepare_upload(str(raw), str(vault), context_id='fictional-ui', workspace_dir=str(workspace),
                                  review=True, owner_scope=owner)
        assert prepared['status'] == 'ready', prepared
        review = json.loads(Path(prepared['review_path']).read_text(encoding='utf-8'))
        conflict = '【脱敏-虚构-人工-1】'
        unknown = '【脱敏-虚构-未知-2】'
        confirmed = finalize_review(vault, review['document_id'], review['review_token'], review['safe_text']+conflict,
                                    [{'token':conflict, 'original':name} for name in ['合成甲', '合成乙']], workspace)
        safe = Path(confirmed['safe_path'])
        safe_sha = hashlib.sha256(safe.read_bytes()).hexdigest()
        host_file = workspace / 'inbox/.harness/attachments/v1/files' / safe_sha[:2] / safe_sha / safe.name
        host_file.parent.mkdir(parents=True)
        shutil.copyfile(safe, host_file)
        attachment = {'name': safe.name, 'bytes': safe.stat().st_size, 'attachmentId': 'sha256:' + safe_sha}
        draft = await invoke(material, 'materials', 'write_word_draft', filename='合成匿名意见.docx', title='合成意见', content=review['safe_text'])
        ambiguous = await invoke(material, 'materials', 'write_word_draft', filename='合成待核意见.docx', title='合成待核意见',
                                 content=review['safe_text']+'\n经手人：'+conflict+'；'+unknown)
        assert len(draft['sha256']) == 64
    return {'caseId': case_id, 'attachment': attachment, 'calls': events, 'word': draft['path'],
            'wordSha': draft['sha256'], 'secondary':ambiguous['path'], 'secondarySha':ambiguous['sha256'],
            'unknown': unknown, 'original': str(source), 'originalSha': read['sha256'],
            'quote': quote, 'token': next(row['token'] for row in review['replacements'] if row['original'] == '林晓岚')}


if __name__ == '__main__':
    print(json.dumps(asyncio.run(seed(Path(sys.argv[1]).resolve(), sys.argv[2]))))
