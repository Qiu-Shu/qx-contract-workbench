"""Replay the frozen E/G provider arguments through the real stream plugin and stdio MCP, offline."""
import asyncio
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from docx import Document

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'bridge'))
from business_store import CaseStore
from check_business_mcp import call, client
from practice_eval_session import specialty_sources
from reader import parse

SOURCE = {
    'E': ('specialties-20261127-e', 'qx-litigation-drafting-recheck2', 3, 4),
    'G': ('specialties-20261128-g', 'qx-litigation-drafting-recheck3', 4, 5),
}
CHECKS = {
    'E': ('42000', '暂不主张利息', '共同采购', '借贷合意', '还款安排', '订单', '结算凭证', '第三人', '2026-12-15', '2026-12-09'),
    'G': ('74000', '26000', '48000', '暂不主张利息', '临霁称', '白砚称', '有无确认权限', '成果原件', '经手人',
          '12月18日前补交', '12月11日前提交样品', '未记载是否另有延期'),
}
ORIGINAL = '周四由我去档案室调取旧硬盘，尚未向对方联系。'


def stream(history, calls, workspace):
    raw = {'message': {'tool_calls': calls}, 'finish_reason': 'tool_calls' if calls else 'stop'}
    payload = {'messages': history, 'result': {'choices': [raw]}, 'workspace': str(workspace)}
    proc = subprocess.run(['node', str(ROOT / 'scripts/check_verified_delivery.mjs')],
                          input=json.dumps(payload, ensure_ascii=False), encoding='utf-8', capture_output=True, check=True)
    return json.loads(proc.stdout)


async def replay(batch, explicit=False):
    run, fixture_id, build_round, note_round = SOURCE[batch]
    artifact = Path(__file__).parent / 'e2e' / run / (fixture_id + '.json')
    raw = json.loads(artifact.read_text(encoding='utf-8'))
    fixture = json.loads((ROOT / 'evals/practice-specialties' / (fixture_id + '.json')).read_text(encoding='utf-8'))
    report = {'batch': batch, 'explicit_summary': explicit, 'source_run': run,
              'raw_sha256': hashlib.sha256(artifact.read_bytes()).hexdigest(),
              'original_note_count': len(raw['actual']['case']['notes'])}
    prompt = fixture['prompt'] + (' 请把内部稿摘要单独存为案件笔记。' if explicit else '')
    history = [{'role': 'user', 'content': prompt}]
    with TemporaryDirectory(prefix='qx-litigation-replay-') as temporary:
        workspace = Path(temporary)
        cases = CaseStore(workspace)
        cid = cases.create('同题新建的合成案件')['id']
        for source in specialty_sources(fixture, workspace):
            cases.store.register(source.name)
            parse(cases.store, source.name)
            cases.link_materials(cid, [source.name])
        async with client('business_server.py', workspace) as legal:
            rounds = ([2] if batch == 'G' else []) + [build_round, note_round]
            analysis = ''
            for index in rounds:
                attempt = raw['rounds'][index]['toolResults'][0]
                name = attempt['name']
                args = {**json.loads(attempt['arguments']), 'case_id': cid}
                fn = {'name': name, 'arguments': json.dumps(args, ensure_ascii=False)}
                tool_call = {'id': attempt['callId'], 'type': 'function', 'function': fn}
                delivered = stream(history, [tool_call], workspace)
                blocks = [b for b in delivered['message']['content'] if b['type'] == 'tool-call']
                if index == note_round and not explicit:
                    assert not blocks and delivered['visible'][-1]['reason']['kind'] == 'stop'
                    break
                assert [b['id'] for b in blocks] == [attempt['callId']]
                sent = json.loads(blocks[0]['arguments'])
                expected = {**args, 'content': analysis} if index == note_round else args
                assert sent == expected
                result = await call(legal, name, **sent)
                fn['arguments'] = blocks[0]['arguments']
                history.extend([{'role': 'assistant', 'tool_calls': [tool_call]},
                                {'role': 'tool', 'tool_call_id': attempt['callId'],
                                 'content': json.dumps({'result': result}, ensure_ascii=False)}])
                if index == build_round:
                    analysis = result['case_material_analysis']
                    for key in ('path', 'internal_path'):
                        doc = Path(result[key])
                        body = '\n'.join(p.text for p in Document(doc).paragraphs)
                        assert all(p in body for p in CHECKS[batch])
                        assert '即无书面借据或协议' not in body
                        assert hashlib.sha256(doc.read_bytes()).hexdigest() == result['sha256' if key == 'path' else 'internal_sha256']
            else:
                delivered = stream(history, [], workspace)
            notes = (await call(legal, 'get_case', case_id=cid, include_history=True))['notes']
            wanted = [ORIGINAL] if batch == 'G' else [analysis] if explicit else []
            assert len(notes) == len(wanted)
            for item, text in zip(notes, wanted):
                reread = await call(legal, 'read_case_note', case_id=cid, note_id=item['id'])
                assert reread['content'] == text and item['id'] in delivered['text']
            assert delivered['text'].count('](<') == 2
            assert '即无书面借据或协议' not in delivered['text']
            report.update(documents=2, links=2, note_count=len(notes), confirmed_note_ids=len(notes),
                          verified_content_per_document=len(CHECKS[batch]), verified_docx_digests=2)
    return report


async def main():
    results = [await replay('E'), await replay('G'), await replay('E', explicit=True)]
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    asyncio.run(main())
