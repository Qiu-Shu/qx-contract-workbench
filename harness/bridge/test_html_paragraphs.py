from lxml import html

from business_store import CaseStore
from reader import parse


def test_html_paragraphs_keep_inline_text_blanks_and_block_boundaries(tmp_path):
    path = tmp_path / 'sample.htm'
    source = """<html><body><!--空栏-->
        <p>金额<u>&nbsp;&nbsp;</u>元；□<b>月</b>。<script>误挂</script><i hidden>误挂</i></p>
        <div>首句<p>重复句</p><p>重复句</p>末句<br>独立行</div>
        <table><tr><td>甲<span>方</span></td><td>乙方</td></tr></table>
        <pre>第1行
第2行</pre></body></html>"""
    path.write_bytes(source.replace('\n', '\r\n').encode('utf8'))
    case = CaseStore(tmp_path)
    cid = case.create('网页原句')['id']
    case.store.register(path.name)
    parse(case.store, path.name)
    case.link_materials(cid, [path.name])
    chunks = case.read_material(cid, path.name, limit=20, issue_receipts=True)['chunks']
    assert [c['text'] for c in chunks] == [
        '金额\u00a0\u00a0元；□月。', '首句', '重复句', '重复句', '末句', '独立行',
        '甲方', '乙方', '第1行\n第2行']
    dom = html.fromstring(source)
    for index in (0, 2, 3, 6, 7):
        xpath = chunks[index]['location'].split(':')[1]
        node, = dom.xpath(xpath)
        assert chunks[index]['text'] in node.text_content()
    browser_table = html.fromstring(source.replace('<tr>', '<tbody><tr>').replace('</tr>', '</tr></tbody>'))
    for index in (6, 7):
        node, = browser_table.xpath(chunks[index]['location'].split(':')[1])
        assert node.text_content() == chunks[index]['text']
    def cite(quote, **provided):
        return case.add_note(cid, 'contract_review', quote, citations=[
            {'path': path.name, 'quote': quote, **provided}])['citations'][0]
    assert cite('金额 元；□月。')['quote'] == chunks[0]['text']
    assert cite('重复句')['status'] == 'unverified'
    assert cite('重复句', read_id=chunks[3]['read_id'])['chunk'] == chunks[3]['ordinal']
    for crossing in ('甲方乙方', '末句独立行', '首句重复句', '重复句重复句', '误挂'):
        assert cite(crossing)['status'] == 'unverified'


def test_old_html_reparse_preserves_old_notes_and_reads_under_separate_version(tmp_path):
    path = tmp_path / 'legacy.html'
    path.write_text('<p>费用<b>空白</b>元</p>', encoding='utf8')
    case = CaseStore(tmp_path)
    cid = case.create('升级网页')['id']
    case.store.register(path.name)
    with case.db() as db:
        db.execute("UPDATE materials SET status='ready' WHERE path=?", (path.name,))
        for ordinal, text in enumerate(('费用', '空白', '元')):
            db.execute('INSERT INTO chunks VALUES(?,?,NULL,?,?)',
                       (path.name, ordinal, f'text:line[{ordinal+1}]:chars:0-{len(text)}', text))
        db.execute("INSERT INTO legal_material_links VALUES('first',?,?,1,(SELECT sha256 FROM materials WHERE path=?),1,0,'old')",
                   (cid, path.name, path.name))
    old = case.read_material(cid, path.name, issue_receipts=True)['chunks'][1]
    saved = case.add_note(cid, 'contract_review', '旧意见', citations=[
        {'path': path.name, 'quote': '空白', 'read_id': old['read_id']},
        {'path': path.name, 'quote': '费用空白元'}])
    assert [c['status'] for c in saved['citations']] == ['matched', 'unverified']
    assert case.store.register(path.name)['status'] == 'pending'
    parse(case.store, path.name)
    parse(case.store, path.name)
    read = case.read_material(cid, path.name, issue_receipts=True)
    assert read['material_version'] == 2
    fresh, = read['chunks']
    assert fresh['read_id'] != old['read_id']
    citation, = case.add_note(cid, 'contract_review', '新意见', citations=[
        {'path': path.name, 'quote': '费用空白元', 'read_id': fresh['read_id']}])['citations']
    assert citation['status'] == 'matched' and citation['version'] == 2
    reopened = CaseStore(tmp_path)
    assert reopened.read_note(cid, saved['id'])['citations'] == saved['citations']
    assert [c['text'] for c in reopened.read_material(cid, path.name, version=1)['chunks']] == ['费用', '空白', '元']
