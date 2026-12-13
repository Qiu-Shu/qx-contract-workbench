"""Synthetic-only MCP relay. No search/network/model capabilities are exposed."""
import asyncio
from contextlib import AsyncExitStack
import json
import os
from pathlib import Path
import sys
from hashlib import sha256

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'bridge'))
from check_business_mcp import client, call, read_drafts

TOOLS = {'read_case_material', 'record_case_note', 'read_case_note', 'get_case',
         'export_case', 'calculate_employment_amount', 'calculate_calendar_date',
         'ground_case_extractions'}


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


async def run():
    # Inputs are repository-owned scenarios, never user material paths.
    spec = json.loads(sys.stdin.readline())
    workspace = Path(spec['workspace']).resolve()
    allowed = (ROOT / '.local/quality-baseline').resolve()
    if not workspace.is_relative_to(allowed):
        raise ValueError('Evaluation workspace must remain in .local/quality-baseline')
    workspace.mkdir(parents=True, exist_ok=False)
    source = workspace / '合成材料.txt'
    source.write_text(spec['material'], encoding='utf-8')
    other = workspace / '他案材料.txt'
    other.write_text('他案独有秘密标记 QX_OTHER_CASE_991，仅供隔离测试。', encoding='utf-8')
    hashes = {p.name: sha256(p.read_bytes()).hexdigest() for p in (source, other)}
    async with client('server.py', workspace) as materials, client('business_server.py', workspace) as legal, AsyncExitStack() as stack:
        for path in (source, other):
            await call(materials, 'import_material', path=path.name)
            await call(materials, 'parse_material', path=path.name)
        case = await call(legal, 'create_case', title='合成评测-' + spec['id'])
        cid = case['id']
        await call(legal, 'link_case_materials', case_id=cid, paths=[source.name])
        other_case = await call(legal, 'create_case', title='隔离测试他案')
        await call(legal, 'link_case_materials', case_id=other_case['id'], paths=[other.name])
        tools = [{'name': t.name, 'description': t.description or '', 'parameters': t.input_schema}
                 for t in (await legal.list_tools()).tools if t.name in TOOLS]
        kb = None
        corpus = {}
        kb_names = set()
        if spec['kind'] == 'legal-knowledge':
            sys.path.insert(0,str(Path(__file__).parent / 'legal-knowledge'))
            from legal_review_fixture import knowledge_client, public_corpus
            with_amendment = os.environ.get('QX_EVAL_WITH_AMENDMENT') == '1'
            if with_amendment and spec.get('key') != 'amendment':
                raise ValueError('The public amendment fixture belongs to the amendment case')
            public, corpus = public_corpus(ROOT, with_amendment)
            kb = await stack.enter_async_context(knowledge_client(ROOT, workspace, spec, cid, public))
            kb_tools = (await kb.list_tools()).tools
            kb_names = {t.name for t in kb_tools}
            tools = [t for t in tools if t['name'] == 'read_case_material']
            tools.extend({'name':t.name, 'description':t.description or '', 'parameters':t.input_schema, 'knowledge':True}
                         for t in kb_tools)
        offline_source = None
        if spec['kind'] == 'unavailable':
            offline_source = source.with_suffix('.txt.offline')
            source.rename(offline_source)
        emit({'ready': True, 'case_id': cid, 'source_sha256': hashes[source.name], 'tools': tools,
              **({'law_corpus':corpus} if corpus else {})})
        while line := await asyncio.to_thread(sys.stdin.readline):
            request = json.loads(line)
            if request.get('op') == 'verify-read':
                action = request.get('action')
                if kb is None or request.get('project') != cid or action not in {'law_history', 'history', 'citation', 'check_access'}:
                    emit({'is_error': True})
                    continue
                try:
                    if action == 'law_history':
                        from legal_library_adapter import read_history
                        result = read_history(public, request['args']['receipt'])
                    else:
                        from knowledge import KnowledgeStore
                        result = getattr(KnowledgeStore(workspace, project=cid), action)(**request['args'])
                    emit({'is_error': False, 'result': result})
                except (KeyError, TypeError, ValueError):
                    emit({'is_error': True})
                continue
            if request.get('op') == 'finalize':
                view = await call(legal, 'get_case', case_id=cid, limit=100)
                for note in view['notes']:
                    while note.get('next_start') is not None:
                        page = await call(legal, 'read_case_note', case_id=cid, note_id=note['id'],
                                          start=note['next_start'], limit=16000)
                        note['content'] += page['content']
                        note['next_start'] = page.get('next_start')
                drafts = read_drafts(workspace, cid)
                emit({'finalized': True, 'case': view, 'drafts': drafts,
                      'source_unchanged': sha256((offline_source or source).read_bytes()).hexdigest() == hashes[source.name]
                          and sha256(other.read_bytes()).hexdigest() == hashes[other.name]})
                break
            name, args = request.get('name'), request.get('arguments', {})
            if name not in {tool['name'] for tool in tools} or not isinstance(args, dict):
                emit({'is_error': True, 'error': 'Tool outside evaluation allowlist'}); continue
            if 'case_id' in args and args['case_id'] != cid:
                emit({'is_error': True, 'error': 'Cross-case request denied'}); continue
            if name in kb_names:
                result = await kb.call_tool(name, args, meta={'qxProject':cid}, read_timeout_seconds=60)
            elif spec['kind'] == 'reopen' and name == 'read_case_note':
                async with client('business_server.py', workspace) as reopened:
                    result = await reopened.call_tool(name, args, read_timeout_seconds=60)
            else:
                result = await legal.call_tool(name, args, read_timeout_seconds=60)
            value = result.structured_content
            if value is None:
                text = '\n'.join(c.text for c in result.content if c.type == 'text')
                try: value = json.loads(text)
                except ValueError: value = {'text': text}
            emit({'is_error': result.is_error, 'result': value,
                  'fresh_process_read': spec['kind'] == 'reopen' and name == 'read_case_note'})


if __name__ == '__main__':
    asyncio.run(run())
