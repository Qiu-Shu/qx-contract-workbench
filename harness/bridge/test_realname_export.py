import json
from pathlib import Path
from zipfile import ZipFile

from docx import Document
from privacy import prepare_upload, finalize_review
from realname_export import realname, digest
from word_render import document_from_text


def test_reviewed_case_sources_and_individual_word_decisions(tmp_path):
    work, vault = tmp_path/'workspace', tmp_path/'vault'
    drafts = work/'drafts'
    drafts.mkdir(parents=True)
    source = tmp_path/'source.txt'
    source.write_text('姓名：李明。甲方：虚构企业。', encoding='utf-8')
    prepared = prepare_upload(str(source),str(vault),custom_terms=['虚构企业'],context_id='synthetic',workspace_dir=str(work),review=True)
    preview = json.loads(Path(prepared['review_path']).read_text(encoding='utf-8'))
    token = next(r['token'] for r in preview['replacements'] if r['original']=='虚构企业')
    conflict, unknown = '【脱敏-测试-人工-1】', '【脱敏-虚构-未知-99】'
    manual = [{'token':conflict,'original':s} for s in ['人工甲','人工乙']]
    reviewed = finalize_review(str(vault),preview['document_id'],preview['review_token'],preview['safe_text']+conflict,manual,str(work))
    attachment = work/reviewed['display_name']
    attachment.write_bytes(Path(reviewed['safe_path']).read_bytes())
    document = Document()
    text = document.add_paragraph()
    text.add_run(token[:7]).bold=True
    text.add_run(token[7:]+' / '+token)
    document.add_table(rows=1,cols=1).cell(0,0).text=conflict
    document.sections[0].header.paragraphs[0].text=unknown
    path = drafts/'匿名.docx'
    document.save(path)
    orig = path.read_bytes()
    scope = dict(path='drafts/匿名.docx',sha256=digest(orig),case_id=None,project='unit',notes=[],sources=[],
                 attachments=[dict(path=str(attachment),name=attachment.name,sha256=digest(attachment.read_bytes()))])
    args=dict(scope=scope,workspace_dir=str(work),vault_dir=str(vault))
    result = realname('realname-preview',**args)
    rows=result['occurrences']
    assert [r['status'] for r in rows]==['matched','matched','conflict','unknown']
    assert rows[2]['candidates']==['人工乙','人工甲']
    decisions=[dict(id=r['id'],action=a,value=v) for r,a,v in zip(rows,['restore','keep','restore','manual'],['虚构企业',None,'人工甲','核实名'])]
    assert realname('realname-export',**args,expected=result['version'],decisions=decisions[:-1])['status']=='failed'
    exported=realname('realname-export',**args,expected=result['version'],decisions=decisions)
    assert exported['status']=='ready',exported
    out=Path(exported['export_path'])
    assert out.is_relative_to(vault) and path.read_bytes()==orig
    output=Document(out)
    assert output.paragraphs[0].text=='虚构企业 / '+token
    assert output.paragraphs[0].runs[0].bold
    assert output.tables[0].cell(0,0).text=='人工甲'
    assert output.sections[0].header.paragraphs[0].text=='核实名'
    with ZipFile(path) as a, ZipFile(out) as b:
        assert set(a.namelist())==set(b.namelist())
        assert all(a.read(k)==b.read(k) for k in a.namelist() if k not in ['word/document.xml','word/header1.xml'])
    scope['attachments']=[]
    assert all(r['status']=='unknown' for r in realname('realname-preview',**args)['occurrences'])
    assert realname('realname-export',**args,expected=result['version'],decisions=decisions)['status']=='failed'
    path.write_bytes(orig+b'changed')
    assert realname('realname-preview',**args)['status']=='failed'


def test_legacy_word_must_match_whole_producer_document(tmp_path):
    work=tmp_path/'workspace'
    (work/'drafts').mkdir(parents=True)
    path=work/'drafts'/'old.docx'
    params={'title':'旧文书','content':'含【脱敏-历史-人工-1】'}
    document_from_text(**params).save(path)
    scope={'case_id':None,'legacy':params,'path':'drafts/old.docx','project':'task-local','attachments':[]}
    args=dict(scope=scope,workspace_dir=str(work),vault_dir=str(tmp_path/'vault'))
    preview=realname('realname-preview',**args)
    assert preview['status']=='ready',preview
    doc=Document(path)
    doc.sections[0].header.paragraphs[0].text='后来补写的页眉'
    doc.save(path)
    assert realname('realname-preview',**args)['status']=='failed'


def test_formal_case_accepts_only_owned_confirmed_material_versions(tmp_path):
    from business_store import CaseStore
    work, vault = tmp_path/'workspace', tmp_path/'vault'
    cases = CaseStore(work)
    case = cases.create('合成甲案')['id']
    another = cases.create('合成乙案')['id']
    (work/'drafts').mkdir()
    source = tmp_path/'synthetic.txt'
    source.write_text('电话：13800138000',encoding='utf-8')
    owner = dict(session='test',project=case,revision=1)
    pre = prepare_upload(str(source),str(vault),context_id='synthetic',workspace_dir=str(work),review=True,owner_scope=owner)
    preview = json.loads(Path(pre['review_path']).read_text(encoding='utf-8'))
    final = finalize_review(str(vault),preview['document_id'],preview['review_token'],preview['safe_text'],[],str(work))
    attached = work/final['display_name']
    attached.write_bytes(Path(final['safe_path']).read_bytes())
    file = work/'drafts'/'synthetic.docx'
    document_from_text('模拟稿',preview['safe_text']).save(file)
    scope = dict(path='drafts/synthetic.docx',sha256=digest(file.read_bytes()),case_id=case,**owner,notes=[],sources=[],
                 attachments=[dict(path=str(attached),name=attached.name,sha256=digest(attached.read_bytes()))])
    args = dict(workspace_dir=str(work),vault_dir=str(vault),scope=scope)
    def preview_status():
        return realname('realname-preview',**args)['occurrences'][0]['status']
    assert preview_status()=='matched'  # current session's confirmed upload before registration
    scope.update(case_id=another, project=another, revision=2)
    assert preview_status()=='unknown'
    cases.link_materials(case,[attached.name])
    assert preview_status()=='unknown'  # a differently registered source stays private
    scope.update(case_id=case, project=case, attachments=[])
    assert preview_status()=='matched'  # registered material can be used by the case's later working session
    attached.write_text('另一个版本',encoding='utf-8')
    assert realname('realname-preview',**args)['status']=='failed'
