"""Bind a saved structured contract summary to a unique same-case original with identical numbered text."""
import json
from pathlib import Path
import re
from zipfile import BadZipFile
from lxml import etree

from verified_contract_clauses import NATIVE_TYPES, NUMBERED, Original, numbered_copy

SECONDARY = re.compile(r'[（(]((?:P\d+-L|D-P|H-L)\d+)[）)]\s*(.+)$')


def summary_items(content):
    if not isinstance(content,str):
        return
    content=content.strip()
    if content.startswith('```'):
        fence=re.fullmatch(r'```(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n```',content,re.I)
        if not fence:
            return
        content=fence[1]
    if not content.lstrip().startswith('{'):
        return
    try:
        data=json.loads(content)
    except ValueError:
        return
    rows=data.get('items') if isinstance(data,dict) and set(data)<= {'items','doc_id'} else None
    if isinstance(rows,list) and rows and all(isinstance(r,dict) and set(r)=={'key','value','paragraph_id','quote'}
            and all(isinstance(v,str) for v in r.values()) for r in rows):
        return rows


def summary_original(store,db,case_id,citations):
    copies = {(r['path'],r['version'],r['sha256']) for r in citations if r.get('status')=='matched' and
              str(r.get('path','')).lower().endswith('.txt')}
    links={l['path']:l for l in store._materials(db,case_id) if not l['missing'] and not l['changed']}
    if not copies:
        pins={(r['path'],r['version'],r['sha256'],r.get('revision_mode')) for r in citations
              if r.get('status')=='matched' and Path(r['path']).suffix.lower() in NATIVE_TYPES}
        if len(pins)==1:
            path,version,digest,mode=pins.pop()
            link=links.get(path)
            if link and (link['version'],link['sha256'])==(version,digest) and (not path.lower().endswith('.docx') or mode):
                doc=Original(store,db,link,mode)
                return doc,[key for key in doc.index if re.fullmatch(r'(?:P\d+-L|H-L|D-P)\d+',key)]
        return
    if len(copies)!=1:
        return
    path,version,digest=copies.pop()
    copy=links.get(path)
    if not copy or (copy['version'],copy['sha256'])!=(version,digest):
        return
    numbered=numbered_copy(store,copy)
    if not numbered:
        return
    first=next(iter(numbered))
    formats={'.pdf'} if first.startswith('P') else {'.docx'} if first.startswith('D-') else {'.html','.htm'}
    matches=[]
    for link in links.values():
        suffix=Path(link['path']).suffix.lower()
        if suffix not in formats:
            continue
        doc=Original(store,db,link,'original' if suffix=='.docx' else None)
        if doc.matches_copy(numbered):
            matches.append(doc)
            if len(matches)>1:
                return
    if matches:
        return matches[0],numbered


def numbered_summary_receipts(db, rows, numbered, citations):
    by_row = {}
    if not isinstance(numbered,dict):
        return by_row
    for ref in citations:
        label, read_id = ref.get('source_label'), ref.get('read_id')
        if (ref.get('status')!='matched' or not ref.get('path','').lower().endswith('.txt')
                or not isinstance(label,str) or label not in numbered or not isinstance(read_id,str)):
            continue
        matched = [i for i,row in enumerate(rows) if row['value']==ref.get('claim')]
        if len(matched)!=1:
            continue
        issued = db.execute('SELECT text FROM legal_read_sources WHERE link_id=? AND read_id=? AND ordinal=?',
                            (ref['link_id'],read_id,ref.get('chunk'))).fetchone()
        start,end = ref.get('start'),ref.get('end')
        if not issued or type(start) is not int or type(end) is not int:
            continue
        text = issued['text']
        if not 0<=start<end<=len(text) or text[start:end]!=ref.get('quote'):
            continue
        line_start = text.rfind('\n',0,start)+1
        line_end = text.find('\n',start)
        line = text[line_start:line_end if line_end>=0 else len(text)].rstrip('\r')
        mark = NUMBERED.fullmatch(line)
        if (mark and mark[1]==label and mark[2]==numbered[label] and
                line_start+mark.start(2)<=start<end<=line_start+len(line)):
            by_row.setdefault(matched[0],[]).append((label,text[start:end]))
    return by_row


def saved_summary_sources(store, db, case_id, content, citations):
    rows=summary_items(content)
    if not rows or len(rows)>300:
        return []
    bound=summary_original(store,db,case_id,citations)
    if not bound:
        return []
    doc,numbered=bound
    issued_places=numbered_summary_receipts(db,rows,numbered,citations)
    refs=[]
    for index,row in enumerate(rows):
        places=[(row['paragraph_id'],row['quote'])]
        for line in row['value'].splitlines()[1:]:
            m=SECONDARY.search(line)
            if m:
                places.append(m.groups())
        places.extend(issued_places.get(index,()))
        for loc,quote in dict.fromkeys(places):
            if not quote.strip():
                continue
            hits=[]
            for chunk,a,b in doc.index.get(loc,()):
                for start,end in doc.quote_spans(chunk,quote):
                    if a<=start<b and (doc.suffix=='.pdf' or end<=b):
                        hits.append((chunk,start,end))
            if len(hits)!=1:
                continue
            c,a,b=hits[0]
            refs.append(dict(path=doc.link['path'],version=doc.link['version'],sha256=doc.link['sha256'],
                             chunk=c['ordinal'],location=c['location'],start=a,end=b,quote=c['text'][a:b],
                             source_label=loc,summary_row=index,claim=row['value'],
                             **({'revision_mode':doc.mode} if doc.mode else {})))
    # The ordinary note viewer must be able to reopen the archived physical span.
    result,_=store._citations(db,case_id,refs,archive=True,contract_review=True)
    result=[r for r in result if r['status']=='matched']
    # Reuse already archived native receipts, including separate marks attached to a single
    # summary claim. The original location must resolve on the same line in this original.
    identity=lambda r: tuple(r.get(k) for k in ('summary_row','link_id','revision_mode','chunk','start','end'))
    bound_rows={r['summary_row'] for r in result}
    occupied=set()
    for r in citations:
        if (r.get('status')!='matched' or r.get('link_id')!=doc.link['link_id'] or r.get('revision_mode')!=doc.mode
                or not isinstance(r.get('start'),int) or not isinstance(r.get('end'),int)):
            continue
        matching=[i for i in bound_rows if rows[i]['value']==r.get('claim')]
        if len(matching)!=1:
            continue
        labels=[label for label in numbered for c,a,b in doc.index.get(label,()) if c['ordinal']==r.get('chunk')
                and a<=r['start']<b and r.get('quote')==c['text'][r['start']:r['end']]]
        if len(labels)==1:
            r.update(summary_row=matching[0],source_label=labels[0])
            occupied.add(identity(r))
    return [r for r in result if identity(r) not in occupied]


def bind_summary_sources(store,db,case_id,content,citations):
    try:
        return saved_summary_sources(store,db,case_id,content,citations)
    except (ValueError,OSError,etree.LxmlError,BadZipFile,KeyError):
        return []
