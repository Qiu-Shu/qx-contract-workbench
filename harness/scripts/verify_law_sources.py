"""Reproduce the bounded official-publication text checks from saved HTML, ZIP and dataset bytes."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import re
from pathlib import Path
import sys
from types import SimpleNamespace
from zipfile import ZipFile

from lxml import html

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'legacy' / 'src'))
from cn_contract.library.json_laws import load_document, render_view, _fragments
from cn_contract.library.law_sections import split_law

CIVIL_CODE_URL = 'https://www.court.gov.cn/zixun/xiangqing/233181.html'
FAMILY_INTERPRETATION_URL = 'https://www.court.gov.cn/fabu/xiangqing/282071.html'
SAMPLES = (
    ('civil-code', '中华人民共和国民法典_20200528.md', '第五百七十七条', '第五百七十八条',
     CIVIL_CODE_URL),
    ('civil-code', '中华人民共和国民法典_20200528.md', '第六百八十一条', '第六百八十二条',
     CIVIL_CODE_URL),
    ('company-law', '中华人民共和国公司法_20231229.md', '第二条', '第三条',
     'https://www.samr.gov.cn/xyjgs/flfg/art/2024/art_d4e84936a8a744f8928ac7aec7594345.html'),
    ('family-interpretation-1', '最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）_20201229.md',
     '第一条', '第二条', FAMILY_INTERPRETATION_URL),
)

# Freeze the publication and the text-node selectors picked in the source review.
# Each node's original UTF-8 bytes must be unique, including on multi-article HTML pages.
RELATION_SAMPLES = (
    dict(
        file='amendment-xii', snapshot_sha='effccf1a714c54496fb08fc0511ba6f6f8a1a01bfb5f19ffc5d6fd0920443ef7',
        official_url='https://www.spp.gov.cn/spp/fl/202312/t20231229_638873.shtml',
        relation='amends', law_titles=['中华人民共和国刑法','刑法'], articles=['第一百六十五条'],
        target='中华人民共和国刑法第一百六十五条', source_title='中华人民共和国刑法修正案（十二）',
        source_position='第一项、第八项', source_articles=[], effective_from='2024-03-01',
        verified_scope='第一项修改第165条并增加第二款，第八项载明施行日。个案适用及后续修正待核。',
        nodes=[(4,'一、在刑法第一百六十五条中增加一款作为第二款'),(5,'“其他公司、企业的董事、监事、高级管理人员'),
               (26,'八、本修正案自2024年3月1日起施行。')]),
    dict(
        file='civil-code', snapshot_sha='16fb30a132114600f32059367dae0d6dd274519aa154126eae0ef9600cf4074e',
        official_url=CIVIL_CODE_URL, relation='repeals', law_titles=['中华人民共和国合同法','合同法'], articles=[],
        target='中华人民共和国合同法', source_title='中华人民共和国民法典', source_position='第一千二百六十条',
        source_articles=['第一千二百六十条'], effective_from='2021-01-01',
        verified_scope='民法典第1260条将合同法列为同时废止的法律。有关历史法律事实应另核时间效力规定。',
        nodes=[(1995,'第一千二百六十条','本法自2021年1月1日起施行。','《中华人民共和国合同法》','同时废止。')]),
    dict(
        file='family-interpretation-1', snapshot_sha='45207d060bda2ba40a608dc1d64dbcda26063c03a87af4fa2baf1764da5969d5',
        official_url=FAMILY_INTERPRETATION_URL, relation='interprets', law_titles=['中华人民共和国民法典','民法典'],
        articles=['第一千零四十二条','第一千零七十九条','第一千零九十一条'],
        target='中华人民共和国民法典第1042条、第1079条、第1091条',
        source_title='最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）',
        source_position='第一条、第九十一条', source_articles=['第一条'], effective_from='2021-01-01',
        verified_scope='第一条解释三个条文中的“虐待”，第九十一条载明施行日。具体事实及其他构成条件待核。',
        nodes=[(11,'第一条持续性、经常性的家庭暴力','可以认定为','第一千零四十二条、第一千零七十九条、第一千零九十一条','“虐待”'),
               (171,'第九十一条本解释自2021年1月1日起施行。')]),
    dict(
        file='civil-code-temporal', snapshot_sha='49375d8246ded41c15388380650c7151e4c2935e6f20f5a8d212de11badc03a0',
        official_url='https://www.court.gov.cn/zixun/xiangqing/282051.html',
        relation='transitional', law_titles=['中华人民共和国民法典','民法典'], articles=[],
        target='中华人民共和国民法典', source_title='最高人民法院关于适用《中华人民共和国民法典》时间效力的若干规定',
        source_position='第一条第一至三款、第二十八条', source_articles=['第一条'], effective_from='2021-01-01',
        verified_scope='第一条分列民法典施行后、施行前及施行前持续至施行后的法律事实，后两款均保留例外。具体事实、特别规定及后续变化待核。',
        nodes=[(11,'第一条民法典施行后的法律事实','适用民法典的规定。'),
               (12,'民法典施行前的法律事实引起的民事纠纷案件','适用当时的法律、司法解释的规定','另有规定的除外。'),
               (13,'民法典施行前的法律事实持续至民法典施行后','适用民法典的规定','另有规定的除外。'),
               (44,'第二十八条本规定自2021年1月1日起施行。')]),
)


def sha(value):
    return hashlib.sha256(value.encode('utf8') if isinstance(value, str) else value).hexdigest()


def relation_evidence(directory):
    result = []
    for sample in RELATION_SAMPLES:
        path = directory / (sample['file']+'.html')
        raw = path.read_bytes()
        if sha(raw) != sample['snapshot_sha']:
            raise ValueError(f'{path.name}: unexpected official snapshot')
        paragraphs = html.fromstring(raw.decode('utf8')).xpath('//p')
        evidence = []
        for position, prefix, *required in sample['nodes']:
            candidates = [(i, text.strip()) for i, text in enumerate(paragraphs[position-1].xpath('.//text()'), 1)
                          if text.strip().startswith(prefix) and all(term in text for term in required)]
            if len(candidates) != 1:
                raise ValueError(f'{path.name}: relationship evidence not unique at paragraph {position}')
            index, node = candidates[0]
            needle = node.encode('utf8')
            if raw.count(needle) != 1:
                raise ValueError(f'{path.name}: original UTF-8 text not unique')
            start = raw.index(needle)
            evidence.append({'official_position':f'(((//p)[{position}])//text())[{index}]',
                'official_byte_start': start, 'official_byte_end':start + len(needle),
                'official_body_sha256':sha(needle)})
        fields = {key:value for key,value in sample.items() if key not in ('file','snapshot_sha','nodes')}
        result.append({**fields, 'official_snapshot':path.name,'official_snapshot_sha256':sha(raw),
            'official_fetch_utc':datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(), 'evidence':evidence})
    return result


def amendment_source(archive, packed, official_dir, relation):
    member = '全量法律/中华人民共和国刑法修正案（十二）_20231229.md'
    raw = packed.read(member)
    text = raw.decode('utf-8-sig')
    official = (official_dir / relation['official_snapshot']).read_bytes()
    if sha(official) != relation['official_snapshot_sha256']:
        raise ValueError('amendment official source changed')
    ranges = []
    clauses = (('第一项', r'^一、在刑法第一百六十五条.*?(?=^二、)', [0, 1]),
               ('第八项', r'^八、本修正案自\d{4}年\d+月\d+日起施行。', [2]))
    for position, pattern, indexes in clauses:
        matches = list(re.finditer(pattern, text, re.DOTALL | re.MULTILINE))
        if len(matches) != 1:
            raise ValueError(f'{member}: {position} is not unique')
        match = matches[0]
        original = match.group().rstrip()
        nodes = [relation['evidence'][i] for i in indexes]
        published = '\n'.join(official[n['official_byte_start']:n['official_byte_end']].decode() for n in nodes)
        comparison = 'exact'
        if original != published:
            def normalize(value):
                return ''.join(value.split()).translate(str.maketrans('“”', '""'))
            if normalize(original) != normalize(published):
                raise ValueError(f'{member}: {position} differs from the official wording')
            comparison = 'normalized_whitespace_and_quotes'
        ranges.append(dict(position=position, start=match.start(), end=match.start() + len(original),
                           text_sha256=sha(original), comparison=comparison, official_evidence=indexes))
    with archive.open('rb') as stream:
        archive_sha = hashlib.file_digest(stream, 'sha256').hexdigest()
    return dict(archive_sha256=archive_sha, archive_member=member, file_sha256=sha(raw), ranges=ranges)


def official_evidence(path, url, label, following):
    raw = path.read_bytes()
    root = html.fromstring(raw.decode('utf8'))
    paragraphs = root.xpath('//p')
    hits = [(i, p.text_content().strip()) for i, p in enumerate(paragraphs)
            if p.text_content().strip().startswith(label)]
    if len(hits) != 1:
        raise ValueError(f'{label}: official paragraph not unique')
    i, text = hits[0]
    if not paragraphs[i+1].text_content().strip().startswith(following):
        raise ValueError(f'{label}: expected single paragraph bounded by following article')
    body = text[len(label):].lstrip()
    needle = body.encode('utf8')
    if not body or raw.count(needle) != 1:
        raise ValueError(f'{label}: official bytes not unique')
    offset = raw.index(needle)
    return body, {
        'official_url': url, 'official_snapshot': path.name, 'official_snapshot_sha256': sha(raw),
        'official_fetch_utc': datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(),
        'official_position': f'(//p)[{i+1}]', 'official_byte_start': offset,
        'official_byte_end': offset + len(needle), 'official_body_sha256': sha(needle),
    }


def compare(raw, view, fragment, source, body, official):
    area = view[fragment.start:fragment.end]
    line = area.strip()
    if not line.startswith(fragment.article):
        raise ValueError('ambiguous sample article')
    local = line[len(fragment.article):].lstrip()
    start = fragment.start + area.index(local)
    return {
        'file_sha256': sha(raw), 'article': fragment.article, 'fragment_sha256': fragment.text_sha256,
        'label_start': fragment.start + area.index(fragment.article),
        'body_start': start, 'body_end': start + len(local), 'body_sha256': sha(local),
        'comparison': 'exact' if local == body else 'different', **source, **official,
    }


def check(archive, snapshot, official_dir):
    rows = []
    # Only fragment boundaries/text hashes are used. They do not depend on record/fragment IDs.
    coordinates = SimpleNamespace(record_id='0'*64, version_id='0'*64, fields={'splitter_version': 'v2'})
    lock = json.loads((snapshot / 'snapshot.json').read_bytes())
    relations = relation_evidence(official_dir)
    with ZipFile(archive) as packed:
        for relation in relations:
            if relation['official_snapshot'] == 'amendment-xii.html':
                relation['local_source'] = amendment_source(archive, packed, official_dir, relation)
        for slug, name, label, following, url in SAMPLES:
            body, official = official_evidence(official_dir / (slug+'.html'), url, label, following)
            path = '全量法律/' + name
            raw = packed.read(path)
            view = raw.decode('utf-8-sig')
            fragments = [f for f in split_law(coordinates, view) if f.article == label and f.role == 'article_candidate']
            if len(fragments) != 1:
                raise ValueError(f'{path}: ambiguous ZIP article')
            rows.append(compare(raw, view, fragments[0], {'source_kind':'law_markdown', 'archive_member':path},
                                body, official))
            if slug == 'civil-code':
                json_path = 'laws/civil-code.json'
                raw = (snapshot / json_path).read_bytes()
                if sha(raw) != lock['files'][json_path]['sha256']:
                    raise ValueError('unrecognized dataset snapshot')
                document = load_document(raw)
                view = render_view(document)
                matches = [(f, proof) for f, proof in _fragments(document, coordinates) if f.article == label]
                if len(matches) != 1:
                    raise ValueError('ambiguous JSON article')
                fragment, proof = matches[0]
                rows.append(compare(raw, view, fragment, {'source_kind':'law_json', 'commit':lock['commit'],
                                    'source_path':json_path, 'json_pointer':proof['json_pointer']}, body, official))
    return {'schema_version':1,
            'verified_scope':'仅比对所列官方网页快照中的指定条文正文；法效、后续修订、个案适用及答案支持仍待核实。',
            'items':rows, 'relations':relations}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('archive', 'snapshot', 'official-dir', 'output'):
        parser.add_argument('--' + option, required=True, type=Path)
    args = parser.parse_args()
    report = check(args.archive, args.snapshot, args.official_dir)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    print([(row['article'], row['source_kind'], row['comparison']) for row in report['items']])
