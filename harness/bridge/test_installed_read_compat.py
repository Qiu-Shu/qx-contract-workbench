"""Synthetic regression for packaged methods and imported DOCX style gaps."""
from hashlib import sha256
from pathlib import Path
import shutil
from zipfile import ZipFile, ZIP_DEFLATED

from docx import Document
from lxml import etree as ET
import pytest

import workflows
from reader import parse, docx_style_fallback
from store import MaterialStore

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'


def test_installed_methods_use_seed_without_active_workspace(tmp_path, monkeypatch):
    seed = tmp_path / 'workspace-seed/.dsh/skills'
    shutil.copytree(workflows.SKILLS, seed)
    monkeypatch.setattr(workflows, 'SKILLS', tmp_path / 'config/skills')
    monkeypatch.setattr(workflows, 'PACKAGED_SKILLS', seed, raising=False)
    for name in ('contract', 'reception', 'case', 'hearing', 'evidence'):
        result = workflows.workflow(name)
        assert result['method'] and result['sources']
        assert result['name'] == name


def make_style_gap_docx(path):
    doc = Document()
    paragraph = doc.add_paragraph('普通正文')
    paragraph.add_run('明确隐藏').font.hidden = True
    doc.add_table(rows=1, cols=1).cell(0, 0).text = '表格约定'
    doc.save(path)
    with ZipFile(path) as archive:
        parts = {name: archive.read(name) for name in archive.namelist()}
    root = ET.fromstring(parts['word/document.xml'])
    ns = {'w': W}
    for paragraph in root.xpath('./w:body//w:p', namespaces=ns):
        props = paragraph.find(f'{{{W}}}pPr')
        if props is None:
            props = ET.Element(f'{{{W}}}pPr'); paragraph.insert(0, props)
        ET.SubElement(props, f'{{{W}}}pStyle', {f'{{{W}}}val': 'MissingImportedStyle'})
    p = root.xpath('./w:body/w:p', namespaces=ns)[0]
    hyperlink = ET.SubElement(p, f'{{{W}}}hyperlink')
    ET.SubElement(ET.SubElement(hyperlink, f'{{{W}}}r'), f'{{{W}}}t').text = '链接文字'
    for kind, text, leaf in [('ins', '新增文字', 't'), ('del', '删除文字', 'delText'),
                             ('moveTo', '移入文字', 't'), ('moveFrom', '移出文字', 't')]:
        revision = ET.SubElement(p, f'{{{W}}}{kind}', {f'{{{W}}}id': str(len(p))})
        ET.SubElement(ET.SubElement(revision, f'{{{W}}}r'), f'{{{W}}}{leaf}').text = text
    parts['word/document.xml'] = ET.tostring(root)
    with ZipFile(path, 'w', ZIP_DEFLATED) as archive:
        for name, data in parts.items(): archive.writestr(name, data)


@pytest.mark.parametrize('mode,included,excluded', [
    ('original', ('删除文字', '移出文字'), ('新增文字', '移入文字')),
    ('accepted_view', ('新增文字', '移入文字'), ('删除文字', '移出文字')),
])
def test_missing_style_preserves_structure_and_revision_view(tmp_path, mode, included, excluded):
    path = tmp_path / 'style-gap.docx'
    make_style_gap_docx(path)
    before = sha256(path.read_bytes()).hexdigest()
    store = MaterialStore(tmp_path)
    store.register(path.name)
    result = parse(store, path.name, revision_mode=mode)
    assert result['status'] == 'ready'
    assert any('样式' in warning for warning in result['warnings'])
    chunks = store.read(path.name)['chunks']
    text = '\n'.join(chunk['text'] for chunk in chunks)
    for expected in ('普通正文', '表格约定', '链接文字', *included): assert expected in text
    for absent in ('明确隐藏', *excluded): assert absent not in text
    assert len(chunks) == 2
    assert any('/w:tbl/' in chunk['location'] for chunk in chunks)
    assert sha256(path.read_bytes()).hexdigest() == before


def test_fallback_uses_validated_bytes_without_filename_gate(tmp_path):
    # The fallback must not import the Word editing API's filename restriction.
    path = tmp_path / 'extensionless-object'
    make_style_gap_docx(path)
    from cn_contract.config import load_settings
    from cn_contract.domain import BaselineView, DocumentParseInput
    from cn_contract.documents.docx_adapter import parse_docx
    from uuid import uuid4
    raw = path.read_bytes()
    parsed = parse_docx(raw, DocumentParseInput(id=uuid4(), baseline_view=BaselineView.ORIGINAL), load_settings())
    assert any('STYLE_DEPENDENCY' in issue for issue in parsed.quality_issues)
    result = list(docx_style_fallback(raw, 'original'))
    assert len(result) == 2
    assert '表格约定' in result[1][0]
    assert path.read_bytes() == raw


def test_word_checkboxes_preserve_font_selection_visibility_and_revisions(tmp_path):
    doc=Document()
    p=doc.add_paragraph('物品：')
    for font,code,hidden in [('Wingdings','00A8',False),('Wingdings','F0A8',False),
                             ('Wingdings','F06F',False),('Wingdings','F0FE',False),
                             ('Wingdings','f0fc',False),('Symbol','F06F',False),('Wingdings','F06F',True)]:
        run=p.add_run()
        if hidden:
            run.font.hidden=True
        ET.SubElement(run._r,f'{{{W}}}sym',{f'{{{W}}}font':font,f'{{{W}}}char':code})
    for revision,symbol in [('ins','F06F'),('del','F0FE')]:
        child=ET.SubElement(p._p,f'{{{W}}}{revision}')
        run=ET.SubElement(child,f'{{{W}}}r')
        ET.SubElement(run,f'{{{W}}}sym',{f'{{{W}}}font':'Wingdings',f'{{{W}}}char':symbol})
    path=tmp_path/'选项.docx'
    doc.save(path)
    for mode,expected in [('original','物品：□□□☑✓☑'),('accepted_view','物品：□□□☑✓□')]:
        assert list(docx_style_fallback(path.read_bytes(),mode))[0][0]==expected
        store=MaterialStore(tmp_path)
        store.register(path.name)
        parse(store,path.name,revision_mode=mode)
        assert store.read(path.name)['chunks'][0]['text']==expected


def test_reparse_with_word_marks_keeps_preexisting_note_text_and_read_receipt(tmp_path,monkeypatch):
    from business_store import CaseStore
    from cn_contract.documents import docx_adapter
    doc=Document()
    p=doc.add_paragraph()
    ET.SubElement(p.add_run()._r,f'{{{W}}}sym',{f'{{{W}}}font':'Wingdings',f'{{{W}}}char':'F06F'})
    p.add_run(' 交付后选用')
    path=tmp_path/'约定.docx'
    doc.save(path)
    cases=CaseStore(tmp_path)
    cid=cases.create('快照迁移')['id']
    cases.store.register(path.name)
    with monkeypatch.context() as old:
        old.setattr(docx_adapter,'word_form_symbol',lambda node:None)
        parse(cases.store,path.name)
    cases.link_materials(cid,[path.name])
    def read():
        return cases.read_material(cid,path.name,revision_mode='original',issue_receipts=True)['chunks'][0]
    prior=read()
    assert '□' not in prior['text']
    note=cases.add_note(cid,'contract_review','原快照',citations=[{'path':path.name,'quote':'交付后选用',
                        'read_id':prior['read_id'],'revision_mode':'original'}])
    assert note['citations'][0]['status']=='matched'
    parse(cases.store,path.name)
    assert '□' in cases.store.read(path.name)['chunks'][0]['text']
    assert read()==prior
    assert CaseStore(tmp_path).read_note(cid,note['id'])['citations']==note['citations']
