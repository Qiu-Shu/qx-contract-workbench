"""Read explicit, mixed payment checklists from a native PDF's visible glyphs."""
import re


INSTRUCTION = re.compile(r'在[適适]用者前(?:加上|加|打上|打)[「“"]?[✓✔][」”"]?[號号]?')
FEE_LIST = re.compile(r'(?:須|须|应|應|需|负责|負責).{0,32}(?:支付|付還|付还|繳付|缴付|交纳|交納|承担|承擔).{0,44}(?:[費费]用?|款[項项]?|付還|付还)[：:]$')
ITEM = re.compile(r'^\s*\[(?P<mark>[✓✔]| +)\]\s*#?\s*(?P<label>[^\[\]#□☐☑☒✓✔＊*]+?)\s*$')
NEXT_CLAUSE = re.compile(r'^\s*(?:[（(][\da-zA-Z一二三四五六七八九十]+[）)]|\d+[.．、]|第.{1,8}[条條])')


def options(lines):
    baseline = None
    parent = None
    child_column = None
    result = []
    states = set()
    names = set()
    for text,boxes in lines:
        item = ITEM.fullmatch(text)
        if not item:
            return
        active = bool(item['mark'].strip())
        left,bottom,_,top = boxes[text.index('[')]
        right = boxes[text.index(']')][0]
        if active:
            x,y,r,t = boxes[item.start('mark')]
            if not left < (x+r)/2 < right or not bottom < (y+t)/2 < top:
                return
        if baseline is None:
            baseline = left
        nested = left > baseline+max(4,(top-bottom)*.6)
        label=item['label']
        branch=label.endswith(('—','–','-',':','：'))
        if branch:
            label=label[:-1].rstrip()
        if not label or re.search(r'[_＿]',label):
            return
        if nested:
            if not parent or branch or active and not parent[1] or child_column is not None and abs(left-child_column)>3:
                return
            name=parent[0]+' / '+label
            child_column=left
        else:
            if abs(left-baseline)>3 or parent and child_column is None:
                return
            name=label
            parent=(label,active) if branch else None
            child_column=None
        if name in names:
            return
        names.add(name)
        result.append(('已勾选：' if active else '未勾选：')+name)
        states.add(active)
    if len(states)==2 and not (parent and child_column is None):
        return result


def checked_fee_lists(lines, obstructions, visible):
    for i in range(1,len(lines)-2):
        if not INSTRUCTION.search(lines[i-1][0]) or not FEE_LIST.search(lines[i][0]) or re.search(r'[*＊]',lines[i-1][0]+lines[i][0]):
            continue
        end=i+1
        while end<len(lines) and ITEM.fullmatch(lines[end][0]):
            end+=1
        if end==len(lines) or not NEXT_CLAUSE.match(lines[end][0]) or end-i<3:
            continue
        values=options(lines[i+1:end])
        if not values:
            continue
        # A path, image, annotation, hidden glyph or overprint can change what is checked.
        # Require the entire printed instruction, duty and list to be unobscured.
        for n in range(i-1,end):
            boxes=[b for ch,b in zip(*lines[n]) if not ch.isspace()]
            # Underlined headings are common. Compare their printed glyph bodies to distinguish
            # a baseline decoration from a strike. Check the entire option row, including blank boxes.
            if n==i-1:
                areas=[(l,b+.17*(t-b),r,t) for l,b,r,t in boxes]
            else:
                areas=[(min(b[0] for b in boxes),min(b[1] for b in boxes),
                        max(b[2] for b in boxes),max(b[3] for b in boxes))]
            if not visible(n) or any(l<x2 and x1<r and b<y2 and y1<t for l,b,r,t in areas for x1,y1,x2,y2 in obstructions):
                break
        else:
            yield dict(kind='checked_fee_list',lead=i-1,anchor=i,last=end-1,options=values)
