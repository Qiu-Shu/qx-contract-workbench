"""Read simple bordered payment schedules in the isolated PDF worker."""
from contextlib import closing
import re

METHOD = re.compile(r'第([\s_＿]+)[种種].{0,12}(?:支付|缴付|繳付).{0,24}[：:]$')
HEADER = re.compile(r'付[款費费]比例\s+付[款費费]金[额額]')


def payment_forms(page):
    from pypdfium2 import raw
    if page.get_rotation() or raw.FPDFPage_GetAnnotCount(page):
        return []
    with closing(page.get_textpage()) as text:
        if text.count_chars()>16000:
            return []
        native = text.get_text_bounded()
        if not (HEADER.search(native) or any(METHOD.search(s) for s in native.splitlines())):
            return []
        chars = [chr(raw.FPDFText_GetUnicode(text,i)) for i in range(text.count_chars())]
        plain = ''.join(chars)
        rows = [(m[0], [text.get_charbox(i) for i in range(m.start(),m.end())]) for m in re.finditer(r'[^\r\n]+',plain)]
    if page.get_width()*page.get_height()>2_000_000:
        return []
    # Inspect the actual pixels as well as the text layer. Handwriting and non-text overlays can fill a cell.
    with closing(page.render(scale=2)) as bitmap:
        image=bitmap.to_pil().convert('RGB')
    def clear(left,bottom,right,top):
        from math import ceil,floor
        rect=(ceil(2*left),ceil(2*(page.get_height()-top)),floor(2*right),floor(2*(page.get_height()-bottom)))
        if rect[2]<=rect[0] or rect[3]<=rect[1]:
            return False
        return all(low==255 for low,_ in image.crop(rect).getextrema())
    forms=[]
    for line,boxes in rows:
        match=METHOD.search(line)
        if match:
            a,b=match.span(1)
            before,after=boxes[a-1],boxes[b]
            if clear(before[2]+1,min(before[1],after[1])+2,after[0]-1,max(before[3],after[3])+1):
                forms.append(dict(kind='method',quote=line))
    headers=[i for i,(line,_) in enumerate(rows) if HEADER.search(line)]
    if len(headers)!=1:
        return forms
    index=headers[0]
    line,boxes=rows[index]
    nonblank=[box for ch,box in zip(line,boxes) if not ch.isspace()]
    mid=(min(b[1] for b in nonblank)+max(b[3] for b in nonblank))/2
    bounds=[obj.get_bounds() for obj in page.get_objects(max_depth=1) if obj.type==raw.FPDF_PAGEOBJ_PATH]
    vertical=sorted((l+r)/2 for l,b,r,t in bounds if r-l<=2 and t-b>20 and b<mid<t)
    if len(vertical)<4:
        return forms
    horizontals=sorted(((b+t)/2 for l,b,r,t in bounds if t-b<=2 and abs(l-vertical[0])<2 and abs(r-vertical[-1])<2),reverse=True)
    covers=[(b,t) for l,b,r,t in bounds if r-l<=2 and t-b>20 and b<mid<t]
    if max(b for b,t in covers)-min(b for b,t in covers)>2 or max(t for b,t in covers)-min(t for b,t in covers)>2:
        return forms
    levels=[y for y in horizontals if min(b for b,t in covers)-2<y<max(t for b,t in covers)+2]
    if not 3<=len(levels)<=40 or not levels[0]>mid>levels[1] or abs(levels[-1]-min(b for b,t in covers))>2:
        return forms
    grid=[[[] for _ in vertical[1:]] for _ in levels[1:]]
    indices=set()
    for n,(words,positions) in enumerate(rows):
        for ch,box in zip(words,positions):
            if ch.isspace():
                continue
            x,y=(box[0]+box[2])/2,(box[1]+box[3])/2
            if not (vertical[0]<x<vertical[-1] and levels[-1]<y<levels[0]):
                continue
            j=next((j for j,(lo,hi) in enumerate(zip(vertical,vertical[1:])) if lo<x<hi),None)
            i=next((i for i,(hi,lo) in enumerate(zip(levels,levels[1:])) if lo<y<hi),None)
            if j is None or i is None:
                return forms
            grid[i][j].append((ch,box))
            indices.add(n)
    names=[''.join(c for c,_ in cell) for cell in grid[0]]
    percentage=next((i for i,s in enumerate(names) if re.fullmatch(r'付[款費费]比例(?:[（(][%％][）)])?',s)),None)
    amount=next((i for i,s in enumerate(names) if re.fullmatch(r'付[款費费]金[额額](?:[（(][^()（）]{1,8}[）)])?',s)),None)
    if percentage is None or amount is None or len(set(names))!=len(names):
        return forms
    if not indices or min(indices)!=index or len(indices)!=max(indices)-index+1:
        return forms
    for i,row in enumerate(grid[1:],1):
        if not any(row[j] for j in range(len(row)) if j not in (amount,percentage)):
            return forms
        for j in (percentage,amount):
            cell=row[j]
            left,right=vertical[j]+1.4,vertical[j+1]-1.4
            bottom,top=levels[i+1]+1.4,levels[i]-1.4
            if not cell:
                if not clear(left,bottom,right,top):
                    return forms
            elif j==percentage and len(cell)==1 and cell[0][0] in '%％':
                l,b,r,t=cell[0][1]
                if not (clear(left,bottom,l-1,top) and clear(r+1,bottom,right,top) and
                        clear(l-1,bottom,r+1,b-1) and clear(l-1,t+1,r+1,top)):
                    return forms
            else:
                return forms
    forms.append(dict(kind='grid',lines=[s for s,_ in rows[index:max(indices)+1]],rows=len(grid)-1))
    return forms
