"""Locate original Word table paragraphs within indexed cell text."""
import json
import re

GRID = re.compile(r'word/document\.xml:body/tbl\[(\d+)\]/tr\[(\d+)\]:grid:(.+):chars:0-(\d+)$')


def index_word_cells(doc):
    """Map a table paragraph through its XML cell and the parser's actual character coordinates."""
    w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    body = doc.xml.find(w+'body')
    if body is None:
        return
    from cn_contract.documents.docx_adapter import word_form_symbol
    from material_tables import _body_paths
    paths={path:node for node,path in _body_paths(doc.xml).items() if node.tag==w+'p'}
    for chunk in doc.chunks:
        paragraph=re.fullmatch(r'word/document\.xml:(body/.+/p\[\d+\]):chars:\d+-\d+',chunk['location'])
        if paragraph and paragraph[1] in paths:
            node=paths[paragraph[1]]
            number=doc.word_paras[doc.xml.getroottree().getpath(node)]
            doc.index[f'D-P{number:03}'].append((chunk,0,len(chunk['text'])))
            doc.word_cell_nodes[chunk['ordinal']].append((0,len(chunk['text']),node))
            continue
        match = GRID.fullmatch(chunk['location'])
        if not match or int(match[4]) != len(chunk['text']):
            continue
        table = body.findall(w+'tbl')[int(match[1])-1:int(match[1])]
        rows = table[0].findall(w+'tr')[int(match[2])-1:int(match[2])] if table else []
        if not rows:
            continue
        cells = rows[0].findall(w+'tc')
        indexed = json.loads(match[3]).get('cells',[])
        if len(cells) != len(indexed):
            continue
        for cell, entry in zip(cells,indexed):
            if 'text_start' not in entry or 'text_end' not in entry:
                continue
            a,b = entry['text_start'],entry['text_end']
            for para in cell.findall(w+'p'):
                label = 'D-P%03d' % doc.word_paras[doc.xml.getroottree().getpath(para)]
                if any(node.tag.rsplit('}',1)[-1] in
                       ('ins','del','moveFrom','moveTo','vanish','webHidden','drawing','object','pict') for node in para.iter() if isinstance(node.tag,str)):
                    continue
                physical = ''.join((node.text or '') if node.tag == w+'t' else (word_form_symbol(node) or '')
                                   for node in para.iter() if node.tag in (w+'t',w+'sym')).strip()
                if not physical:
                    continue
                cell_text = chunk['text'][a:b]
                index = cell_text.find(physical)
                if index >= 0 and cell_text.find(physical,index+1) < 0:
                    bounds=(a+index,a+index+len(physical))
                    doc.index[label].append((chunk,*bounds))
                    doc.word_cell_nodes[chunk['ordinal']].append((*bounds,para))
