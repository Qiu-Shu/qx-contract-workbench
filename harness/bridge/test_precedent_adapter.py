import json
import pytest

from cn_contract.library.catalog import digest
from cn_contract.library.index import activate_generation, build_generation
from cn_contract.library.json_laws import REPOSITORY
from cn_contract.library.law_sections import import_laws
from cn_contract.library.precedents import import_precedents
from precedent_adapter import read_precedent_range, search_precedents


def test_two_collections_replay_exact_source_fields_and_refuse_law_locators(tmp_path):
    data=tmp_path/'snapshot'
    data.mkdir()
    lock={'repository':REPOSITORY,'commit':'e'*40,'files':{}}
    title='同名示例案'
    files={
        'guiding-cases/manifest.json':{'caseCount':1,'cases':[{'id':'guiding-1','file':'guiding-1.json','title':title}]},
        'guiding-cases/guiding-1.json':{'id':'guiding-1','number':1,'title':title,'gist':['裁判要点。'],
            'facts':['原文第一段。','第二段。'],'reasoning':['理由段。'],'sourceUrl':'https://www.court.gov.cn/test'},
        'gazette-cases/manifest.json':{'count':1},
        'gazette-cases/gazette-2024-01-abcd1234.json':{'id':'gazette-2024-01-abcd1234','title':title,
            'caseNumber':'（2024）某测1号','issueYear':2024,'issueNo':1,'body':['判决所载原句。'],
            'sourceUrl':'http://gongbao.court.gov.cn/test'},
    }
    for name,doc in files.items():
        raw=json.dumps(doc,ensure_ascii=False).encode()
        dest=data/name
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(raw)
        lock['files'][name]={'sha256':digest(raw)}
    (data/'snapshot.json').write_text(json.dumps(lock))
    root=tmp_path/'library'
    assert import_precedents(root,data)=={'guiding_cases':1,'gazette_cases':1}
    assert import_precedents(root,data)=={'guiding_cases':1,'gazette_cases':1}
    laws=tmp_path/'laws'
    laws.mkdir()
    (laws/'示例条例.md').write_text('第一条 正文。',encoding='utf8')
    import_laws(root,laws,'fixture')
    generation=build_generation(root)
    activate_generation(root,generation)
    for scope in ('guiding_cases','gazette_cases'):
        [match]=search_precedents(root,title,scope)['matches']
        locator=match['locator']
        output=[]
        while locator:
            read=read_precedent_range(root,**locator,limit=5)
            assert read['collection']==scope and read['citation_label'].startswith('CASE:')
            doc=files[read['source_path']]
            for passage in read['passages']:
                leaf=doc
                for key in passage['pointer'][1:].split('/'):
                    leaf=leaf[int(key)] if isinstance(leaf,list) else leaf[key]
                assert leaf[passage['value_start']:passage['value_end']]==passage['text']
            output.append(read['text'])
            locator=read['coverage']['next']
        expected='原文第一段。' if scope=='guiding_cases' else '判决所载原句。'
        assert expected in ''.join(output)
    assert search_precedents(root,'指导案例1号','guiding_cases')['matches']
    assert not search_precedents(root,'指导案例1号','gazette_cases')['matches']
    assert not search_precedents(root,'示例条例','guiding_cases')['matches']
    from cn_contract.domain import LibraryQuery
    from cn_contract.library.service import search
    filtered=search(root,LibraryQuery(kind='precedent_json',case_no='(2024)某测1号'))
    assert [h.fields['collection'] for h in filtered.hits]==['gazette_cases']
    from cn_contract.assistant.tools.library import LegalLibraryAdapter
    legacy=LegalLibraryAdapter(root)
    [cite]=legacy.search({'text':'指导案例1号'}).citations
    assert cite.kind=='precedent_json' and legacy.read_original(cite)==cite
    from cn_contract.library.catalog import get_record
    from legal_library_adapter import search_laws
    law_locator=search_laws(root,'示例条例')['matches'][0]['locator']
    record=get_record(root,law_locator['record_id'])
    with pytest.raises(ValueError,match='NOT_A_PUBLIC_PRECEDENT'):
        read_precedent_range(root,generation,record.record_id,record.version_id)
    from cn_contract.library.portability import copy_library
    restored=tmp_path/'restored'
    copy_library(root,restored)
    [saved]=search_precedents(restored,'指导案例1号','guiding_cases')['matches']
    assert read_precedent_range(restored,**saved['locator'])['source_sha256']==lock['files']['guiding-cases/guiding-1.json']['sha256']
