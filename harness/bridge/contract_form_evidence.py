"""Recover form labels with the corresponding cells of the same linked original."""
import re

WORD_NS='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
DATE_LABEL=re.compile(r'(?:[訂定订][货貨購购]|下[单單]|[发發送交][货貨]|交付|出[貨货])日期')
EMPTY_DATE=re.compile(r'[\s_＿]*年[\s_＿]*月[\s_＿]*日[\s_＿]*')
UNSAFE_WORD={'ins','del','moveFrom','moveTo','vanish','webHidden','drawing','object','pict','sdt','fldSimple',
             'instrText','fldChar','sym','checkBox','strike','dstrike','vMerge','hMerge','txbxContent'}


def date_field(doc, source):
    if doc.suffix!='.docx' or not DATE_LABEL.fullmatch(source['quote']):
        return
    label=source['quote']
    hits=[]
    for chunk,a,b in doc.index.get(source['location'],()):
        for start,end,node in doc.word_cell_nodes[chunk['ordinal']]:
            if a<=start<end<=b and chunk['text'][start:end]==label:
                hits.append((chunk,start,end,node))
    if len(hits)!=1:
        return
    chunk,start,end,node=hits[0]
    if any(i in doc.optional_lines for i in doc.line_range(chunk,start,end)):
        return
    cell=node.getparent()
    if cell is None or cell.tag!=WORD_NS+'tc':
        return
    target=cell.getnext()
    if target is None or target.tag!=WORD_NS+'tc':
        return
    peers=[cell,target]
    if any(el.tag.rsplit('}',1)[-1] in UNSAFE_WORD for tc in peers for el in tc.iter() if isinstance(el.tag,str)):
        return
    def cell_text(tc):
        return ''.join(t.text or '' for t in tc.iter(WORD_NS+'t')).strip()
    if cell_text(cell)!=label or not EMPTY_DATE.fullmatch(cell_text(target)):
        return
    paras=[p for p in target.findall(WORD_NS+'p') if cell_text(p)]
    if len(paras)!=1 or any(el.tag==WORD_NS+'tbl' for tc in peers for el in tc.iter()):
        return
    def evidence(para):
        physical='D-P%03d'%doc.word_paras[doc.xml.getroottree().getpath(para)]
        exact=[(c,a,b) for c,a,b in doc.index.get(physical,()) if c['text'][a:b]==cell_text(para)]
        if len(exact)==1 and doc.visual_ok(*exact[0]):
            return ('clause',physical,*exact[0])
    found=[evidence(node),evidence(paras[0])]
    if all(found):
        return found,f'「{label}」栏的年、月、日均未填写。'


def payment_grid(doc, method, header):
    if doc.suffix!='.pdf':
        return
    def anchor(part):
        hit=doc.locate(part['location'],part['quote'])
        if hit and doc.visual_ok(*hit):
            c,a,b=hit
            physical=doc.line_labels.get((c['ordinal'],a))
            if physical:
                return ('clause',physical,c,a,b)
    first,table=anchor(method),anchor(header)
    if not first or not table:
        return
    p,q=first[2]['page'],table[2]['page']
    if q not in (p,p+1):
        return
    forms=doc.visual_forms
    choices=[m for m in forms.get(str(p),[]) if m['kind']=='method' and m['quote']==method['quote']]
    grids=[m for m in forms.get(str(q),[]) if m['kind']=='grid' and m['lines'][0]==header['quote']]
    if len(choices)!=1 or len(grids)!=1:
        return
    start=doc.line_range(*first[2:]).start
    end=doc.line_range(*table[2:]).start
    if any(i in doc.optional_lines for i in range(start,end+1)):
        return
    intervening=[(i,doc.line_text(i)) for i in range(start+1,end) if not re.fullmatch(r'[—－-]?\s*\d+\s*[—－-]?',doc.line_text(i))]
    if not 1<=len(intervening)<=2:
        return
    option=re.fullmatch(r'[（(]([一二三四五六七八九十\d]+)[）)]\s*[^。；]{0,24}按下表支付[：:]',intervening[0][1])
    if not option or len(intervening)==2 and not re.fullmatch(r'.{0,12}付款.{0,8}表',intervening[1][1]):
        return
    found=[first]
    for i,line in intervening:
        c,a,b=doc.lines[i]
        location=doc.line_labels.get((c['ordinal'],a))
        part=anchor(dict(location=location,quote=line))
        if not part:
            return
        found.append(part)
    grid=grids[0]
    base=int(table[1].rsplit('L',1)[1])
    for delta,line in enumerate(grid['lines']):
        part=anchor(dict(location=f'P{q:03}-L{base+delta:03}',quote=line))
        if not part:
            return
        found.append(part)
    claim=(f'付款方式序号未填写。按表付款是第（{option[1]}）种备选方式；'
           f'付款表共{grid["rows"]}期，各期付款比例和付款金额均未填写。')
    return found,claim


def verified_form(row,doc):
    parts=row.get('source_quotes')
    if not isinstance(parts,list) or not all(isinstance(p,dict) and isinstance(p.get('location'),str) and
           isinstance(p.get('quote'),str) and p.get('role')=='clause' for p in parts):
        return
    if row['kind']=='word_date_field' and len(parts)==1:
        return date_field(doc,parts[0])
    if row['kind']=='pdf_payment_grid' and len(parts)==2:
        return payment_grid(doc,*parts)
