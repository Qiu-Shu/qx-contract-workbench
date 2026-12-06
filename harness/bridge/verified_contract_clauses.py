"""Verify supplemental contract excerpts against the linked original before archiving them."""
from collections import defaultdict
from bisect import bisect_left, bisect_right
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import BadZipFile, ZipFile

from lxml import etree
from contract_draft_checks import _ACTOR, _heading, _ITEM, _MODAL, _OPTION_SCOPE, _UNDER_OPTION
from grounded_extraction import contract_quote_spans, native_line_origin
from reader import verified_stream

NUMBERED = re.compile(r'^\[(P\d+-L\d+|H-L\d+|D-P\d+)\][ \t]+(.+)$')
HTML = re.compile(r'html:(.*):run\[\d+\]:chars:\d+-\d+$')
WORD = re.compile(r'word/document\.xml:(.*):chars:\d+-\d+$')
BOX = re.compile(r'□|☐|\[\s*\]')
MARKED = re.compile(r'[✓✔☑☒■√✗✘]|\[\s*[xX×]\s*\]')
VISUAL = re.compile(r'[*＊#＃]|[刪删劃划](?:去|除|掉)|在適用者|在适用者')
GROUP = re.compile(r'[a-zA-Z][\w.-]{0,95}|[\u3400-\u9fff]{2,20}')
BLANK = re.compile(r'(?:(?<=提前)|(?<=在)|(?<=每日)|(?<=时至)|(?<=時至))[\t \u00a0　_]+(?=[日天時时])')
CHOICE_BLANK = re.compile(r'(?:(?<=其他)|(?<=（)|(?<=\())[\t \u00a0　_]+(?=[，,。)）])|(?<=[，,])[\t \u00a0　_]+(?=[时時]至)|(?<=[：:])[\t \u00a0　_＿]+(?=[。；;])')
DURATION_GAP = re.compile(r'(?<=超[过過])[\t \n\u00a0　_＿]+(?=[日天][仍未或并並的后後时時内內，,。；;])')
PERCENT_BLANK = re.compile(r'(?:(?<=总额)|(?<=總額)|(?<=价款)|(?<=價款)|(?<=金额)|(?<=金額)|(?<=比例为)|(?<=比例為))[\s_＿]+(?=[%％])')
EMPTY_FIELD = re.compile(r'[^。！？；;：:\n]+[：:][\s_＿.．·]*[。；;]?')
SENTENCE_END = re.compile(r'[。！？.!?；;：:]$')
LETTER_ITEM = re.compile(r'^[(（][a-zA-Z][)）]')
CONDITION_END = re.compile(r'(?:若|如(?!下)|除非|仅在|僅在|下列情[形况況]|以下情[形况況]|在.{0,30}[时時]).{0,85}[:：，,]$')
BARE_PREDICATE = re.compile(r'^(?:[有得]?[权權](?:要求|向|解除|[终終]止|追[偿償])|[应應](?!急|届|屆)|[须須]|不得|方可)')
SIGNED_REFERENCE = re.compile(r'(?:的[，,]|依据|依據|按照).{0,12}(?:见|見|按|以).{0,48}(?:[签簽][署订訂]|[确確][认認]).{0,40}(?:[图圖][纸紙]|方案|附件|清[单單]|[规規]格[书書]|[协協][议議])(?:[为為][准準])?$')
NATIVE_TYPES = {'.pdf', '.docx', '.html', '.htm'}


def compact(text):
    return ' '.join(text.split())


class Original:
    """Index parser coordinates, preserving the bytes used by the existing original-view card."""
    def __init__(self, store, db, link, mode=None):
        self.store, self.link = store, link
        self.suffix = Path(link['path']).suffix.lower()
        self.index = defaultdict(list)
        self.word_cell_nodes = defaultdict(list)
        self.lines, self.line_starts = [], []
        self.optional_lines = set()
        self.line_labels = {}
        self.xml = None
        self.mode = mode
        self.visual_blocks = None
        self.visual_selections = {}
        self.form_pages = set()
        self.visual_forms = {}
        if mode:
            chunks = db.execute('SELECT ordinal,page,location,text FROM legal_word_revision_chunks WHERE link_id=? AND revision_mode=? ORDER BY ordinal',
                                (link['link_id'],mode))
        else:
            chunks = db.execute('SELECT ordinal,page,location,text FROM chunks WHERE path=? ORDER BY ordinal',(link['path'],))
        self.chunks = [dict(c) for c in chunks]
        if self.suffix in ('.htm','.html','.docx'):
            from lxml import html
            with verified_stream(store.safe(link['path']), link['sha256'], store.internal) as data:
                if self.suffix == '.docx':
                    with ZipFile(data) as package:
                        self.xml = etree.fromstring(package.read('word/document.xml'),
                                                    parser=etree.XMLParser(resolve_entities=False,no_network=True))
                        self.word_styles = package.read('word/styles.xml') if 'word/styles.xml' in package.namelist() else b''
                    self.word_paras = {self.xml.getroottree().getpath(node):i for i,node in enumerate(
                        self.xml.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p'),1)}
                else:
                    # The parser's XPath is resolved again on the hash-checked document. No external resources are loaded.
                    self.xml = html.document_fromstring(data.read(), parser=html.HTMLParser(no_network=True))
        for c in self.chunks:
            loc, text = c['location'], c['text']
            self.index[loc].append((c,0,len(text)))
            for run in re.finditer(r'[^\r\n]+',text):
                if run[0].strip():
                    a = run.start()+len(run[0])-len(run[0].lstrip())
                    self.lines.append((c,a,run.start()+len(run[0].rstrip())))
                    self.line_starts.append((c['ordinal'],a))
            if self.suffix == '.pdf':
                origin = native_line_origin(db, link['path'], c)
                if not origin:
                    continue
                c['native_origin'] = origin
                start = 0
                for number, line in enumerate(text.splitlines(True),origin[1]):
                    stop = start+len(line.rstrip('\r\n'))
                    if text[start:stop].strip():
                        label = f'P{c["page"]:03}-L{number:03}'
                        self.index[label].append((c,start,stop))
                        self.line_labels[c['ordinal'],start+len(line)-len(line.lstrip())] = label
                    start += len(line)
            elif (m := HTML.fullmatch(loc)) and (n := re.search(r'/p(?:\[(\d+)\])?$',m[1])):
                self.index[f'H-L{int(n[1] or 1):03}'].append((c,0,len(text)))
            elif (m := WORD.fullmatch(loc)) and m[1] in self.word_paras:
                self.index[f'D-P{self.word_paras[m[1]]:03}'].append((c,0,len(text)))
        # A nested obligation heading does not activate an example or an unselected parent.
        blocked = 0
        other_field_page = None
        for i in range(len(self.lines)):
            line = self.line_text(i)
            heading = _heading(line)
            if heading and (not blocked or heading[0]<=blocked):
                blocked = heading[0] if _OPTION_SCOPE.search(heading[1]) else 0
                other_field_page = None
            elif (other_field_page and self.lines[i][0]['page']>other_field_page and
                  re.fullmatch(r'P\d+-L00[1-4]',self.line_labels.get(self.line_starts[i],'')) and
                  re.fullmatch(r'(?:附表|附件|附[录錄])\s*[一二三四五六七八九十百零〇\d]+',line)):
                # A printed "other (specify)" field can wrap over a page, but
                # cannot govern a separate numbered schedule in the same PDF.
                blocked,other_field_page = 0,None
            elif not blocked and line.endswith(('：',':')) and (BOX.search(line) or _UNDER_OPTION.search(line)):
                blocked = 1
                if self.suffix=='.pdf' and BOX.match(line) and re.fullmatch(
                        r'(?:□|☐|\[\s*\])\s*[#＃]?\s*其[他它](?:\s*[（(][請请]?(?:指明|填[写寫]|[说說]明|列明)[)）])?\s*[:：]',line):
                    other_field_page = self.lines[i][0]['page']
            if blocked:
                self.optional_lines.add(i)

        if self.suffix == '.docx':
            from contract_word_paragraphs import index_word_cells
            index_word_cells(self)

    def word_cell_paragraph(self, chunk, start, end):
        nodes = [node for a,b,node in self.word_cell_nodes[chunk['ordinal']] if a <= start < end <= b]
        return nodes[0] if len(nodes) == 1 else None

    def matches_copy(self, numbered):
        return all(any(compact(c['text'][a:b]) == compact(value) for c,a,b in self.index.get(label,()))
                   for label,value in numbered.items())

    def quote_spans(self, chunk, quote):
        return contract_quote_spans(chunk['text'], quote, pdf=self.suffix=='.pdf',
                                    native_origin=chunk.get('native_origin'))

    def locate(self, location, quote):
        hits = []
        for chunk,first,last in self.index.get(location,()):
            # A quotation can wrap, but it must begin on the declared physical line.
            for start,end in self.quote_spans(chunk,quote):
                if not first <= start < last:
                    continue
                # A short inner quotation can silently omit "only if" or a trailing exception.
                text = chunk['text']
                left = max(text.rfind('\r',0,start),text.rfind('\n',0,start))+1
                stops = [i for i in (text.find('\r',end),text.find('\n',end)) if i>=0]
                right = min(stops,default=len(text))
                if not text[left:start].strip() and not text[end:right].strip():
                    hits.append((chunk,start,end))
        return hits[0] if len(hits)==1 else None

    def clear_markup(self, chunk, start=None, end=None):
        loc = chunk['location']
        if self.suffix in ('.html','.htm'):
            match = HTML.fullmatch(loc)
            if not match:
                return False
            nodes = self.xml.getroottree().xpath(match[1])
            if len(nodes)!=1:
                return False
            node = nodes[0]
            inspected = [*node.iterancestors(), *node.iter()]
            if any(el.tag in ('del','s','strike','input','select','option','canvas','img','svg') or
                   'line-through' in el.get('style','').lower() for el in inspected):
                return False
            # A stylesheet can draw a strike through a class even when the paragraph itself has no inline style.
            return not any('line-through' in (el.text or '').lower() for el in self.xml.iter('style'))
        if self.suffix == '.docx':
            node = self.word_cell_paragraph(chunk,start,end) if start is not None else None
            if node is None:
                match = WORD.fullmatch(loc)
                if not match or ':grid:' in loc:
                    return False
                nodes = self.xml.getroottree().xpath(match[1],namespaces={k:v for k,v in self.xml.nsmap.items() if k})
                if len(nodes)!=1:
                    return False
                node = nodes[0]
            names = {'strike','dstrike','del','ins','moveFrom','moveTo','vanish','webHidden','drawing','object','pict','checkBox','sdt'}
            if any(el.tag.split('}')[-1] in names for el in [*node.iterancestors(),*node.iter()] if isinstance(el.tag,str)):
                return False
            return not re.search(rb'<(?:\w+:)?(?:strike|dstrike)\b',self.word_styles)
        return self.suffix != '.pdf' or ':native:chars:' in loc

    def prepare_pdf(self, pages):
        if self.suffix != '.pdf' or self.visual_blocks is not None:
            return
        request = dict(path=str(self.store.safe(self.link['path'])),sha256=self.link['sha256'],
                       directory=str(self.store.internal),pages=sorted(pages),check_excerpts=True,include_selections=True,
                       form_pages=sorted(self.form_pages))
        try:
            run = subprocess.run([sys.executable,str(Path(__file__).with_name('contract_pdf_selection.py'))],
                    input=json.dumps(request),capture_output=True,text=True,encoding='utf-8',timeout=45,check=True,
                    creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            reviewed = json.loads(run.stdout)
            self.visual_blocks = {page:result['blocks'] for page,result in reviewed.items()}
            self.visual_selections = {page:result['selections'] for page,result in reviewed.items() if result['blocks'] is not None}
            self.visual_forms = {page:result.get('forms',[]) for page,result in reviewed.items() if result['blocks'] is not None}
        except (OSError, subprocess.SubprocessError, ValueError):
            self.visual_blocks = {}

    def visual_ok(self, chunk, start, end):
        if self.suffix != '.pdf':
            return self.clear_markup(chunk,start,end)
        if not self.clear_markup(chunk):
            return False
        blocked = self.visual_blocks.get(str(chunk['page']))
        if not isinstance(blocked,list):
            return False
        offset = int(chunk['location'].split(':')[-1].split('-')[0])
        return not any(start+offset < b and end+offset > a for a,b in blocked)

    def line_range(self, chunk, start, end):
        text = chunk['text'][start:end]
        first = (chunk['ordinal'],start+len(text)-len(text.lstrip()))
        return range(bisect_right(self.line_starts,first)-1,bisect_left(self.line_starts,(chunk['ordinal'],end)))

    def line_text(self, index):
        c,a,b = self.lines[index]
        return c['text'][a:b]

    def printed_neighbor(self, index, step):
        neighbor = index+step
        if not 0<=neighbor<len(self.lines):
            return
        c,a,b = self.lines[neighbor]
        label = self.line_labels.get(self.line_starts[index])
        other = self.line_labels.get(self.line_starts[neighbor])
        if not label or not other or len(self.index[other])!=1 or len(self.index[label])!=1:
            return
        page,number = label.split('-L')
        if other!=f'{page}-L{int(number)+step:03}':
            return
        raw = c['text'][a:b]
        if self.visual_ok(c,a,b) and not any(p.search(raw) for p in (VISUAL,BOX,MARKED)):
            return 'clause',other,c,a,b


def numbered_copy(store, link):
    with verified_stream(store.safe(link['path']),link['sha256'],store.internal) as data:
        raw = data.read().decode('utf-8-sig')
    result = {}
    for line in raw.splitlines():
        if not line.strip():
            continue
        m = NUMBERED.fullmatch(line)
        if not m or m[1] in result:
            return None
        result[m[1]] = m[2]
    return result or None


def scoped_body(found, original):
    """A physical line is a locator, not necessarily the start of an obligation."""
    ranges = [original.line_range(c,a,b) for _,_,c,a,b in found]
    body = [r for r,p in zip(ranges,found) if p[0]=='clause']
    if not body or any(not r or r.start<0 for r in ranges):
        return
    # A printed financial acknowledgement can end at a filled amount without
    # punctuation. Accept the standalone form only after checking the physical
    # neighbour and both boundaries, including conditional continuation lines.
    if original.suffix == '.pdf' and len(found)==len(body)==2 and all(len(r)==1 for r in body):
        first,last = body[0].start,body[1].start
        party = r'(?:[甲乙丙]方|[業业]主|[收付]款人|出租人|出借人|供[应應]商)'
        received = party+r'[已經经\s]*(?:[确確][认認](?:已)?(?:收到|收[讫訖])|已收[讫訖])[^，,；;。！？\n]{0,30}(?:按金|押金|[保證证障]金|[款費费])[:：]?'
        amount = r'(?:人民[币幣]|港[幣币]|港元|新[臺台][幣币]|[美澳]元|[$￥¥])\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?\s*(?:元|圆|圓|港元)?[。.]?'
        before = original.line_text(first-1) if first else ''
        after = original.line_text(last+1) if last+1<len(original.lines) else ''
        if re.fullmatch(received,original.line_text(first)):
            if (re.fullmatch(amount,original.line_text(last)) and original.printed_neighbor(first,1)==found[1] and
                    (not before or re.fullmatch(r'[-—]\s*\d+\s*[-—]',before) or re.search(r'[。！？.!?]$',before)) and
                    (not after or re.match(r'(?:租客|承租人|交付人|经办人|經辦人|'+party+r')(?:[确確][认認]|[簽签][署字])',after))):
                return found
            return
    for left,right in zip(body,body[1:]):
        if left.stop<right.start:
            lead = original.line_text(right.start)
            if not SENTENCE_END.search(original.line_text(left.stop-1)) or not (_ITEM.match(lead) or LETTER_ITEM.match(lead)):
                return
        elif left.stop==right.start:
            p,q = original.lines[left.stop-1][0]['page'],original.lines[right.start][0]['page']
            if p and q and q not in (p,p+1):
                return
    contexts = [r for r,p in zip(ranges,found) if p[0]=='context']
    for r in contexts:
        if r.stop>body[0].start:
            return
        if r.stop<body[0].start:
            # Only an actual section heading governs nonadjacent text, until its scope closes.
            heading = _heading(original.line_text(r.start))
            if len(r)!=1 or not heading or any((h:=_heading(original.line_text(i))) and h[0]<=heading[0]
                                                for i in range(r.stop,body[0].start)):
                return
    covered = {i for r in ranges for i in r}
    result = []
    for part,r in zip(found,ranges):
        if part[0]=='context':
            result.append(part)
            continue
        lo,hi = r.start,r.stop-1
        prefix,suffix = [],[]
        line = original.line_text(lo)
        while lo-1 not in covered:
            prev = original.line_text(lo-1) if lo else ''
            numbered = _ITEM.match(line) or LETTER_ITEM.match(line)
            label = original.line_labels.get(original.line_starts[lo],'')
            if not numbered and label.endswith('-L001') and original.lines[lo][0]['page']>1:
                return
            if not prev or not CONDITION_END.search(prev) and (
                    numbered or _heading(prev) or SENTENCE_END.search(prev) or
                    original.suffix!='.pdf' and not re.search(_ACTOR+'|如|若|除非|但|仅在|僅在',prev)):
                break
            prior = original.printed_neighbor(lo,-1)
            if not prior:
                return
            prefix.append(prior)
            lo-=1
            line=original.line_text(lo)
        while hi+1 not in covered and not re.search(r'[。！？.!?；;]$',original.line_text(hi)):
            # Word preserves the paragraph boundary even when the drafter omits its final full stop.
            # Do not allow a clipped run or a physically wrapped line to stand in for a signed cross-reference.
            if original.suffix=='.docx' and lo==hi and re.search(_ACTOR,line) and SIGNED_REFERENCE.search(line):
                chunk,a,b=original.lines[hi]
                address=WORD.fullmatch(chunk['location'])
                para=original.word_paras.get(address[1]) if address else None
                cell_paragraph=original.word_cell_paragraph(chunk,a,b)
                if cell_paragraph is not None:
                    number=original.word_paras[original.xml.getroottree().getpath(cell_paragraph)]
                    if original.index[f'D-P{number:03}']==[(chunk,a,b)]:
                        break
                if para and len(original.index[f'D-P{para:03}'])==1 and line==chunk['text'].strip():
                    break
            after = original.printed_neighbor(hi,1)
            if not after or _ITEM.match(original.line_text(hi+1)) or LETTER_ITEM.match(original.line_text(hi+1)) or _heading(original.line_text(hi+1)):
                return
            suffix.append(after)
            hi+=1
        if prefix or suffix:
            joined=''.join(original.line_text(i) for i in range(lo,hi+1))
            if not re.search(_ACTOR,joined) or not _MODAL.search(joined):
                return
        # Omitted text between two nominated spans cannot supply a governing party or condition.
        # A dependent speech fragment is meaningful only when its own immediate lead is cited.
        if BARE_PREDICATE.match(_ITEM.sub('',LETTER_ITEM.sub('',line)).lstrip()):
            continuation = lo-1 in covered and not SENTENCE_END.search(original.line_text(lo-1))
            if not continuation and not any(re.search(_ACTOR,original.line_text(i)) for r in contexts for i in r):
                return
        covered.update(range(lo,hi+1))
        result.extend(reversed(prefix))
        result.append(part)
        result.extend(suffix)
    return result


def source_clauses(row, original):
    parts = row.get('source_quotes')
    if not isinstance(parts,list) or not parts or not all(isinstance(p,dict) for p in parts):
        return
    found = []
    for part in parts:
        label,quote = part.get('location'),part.get('quote')
        if not isinstance(label,str) or not isinstance(quote,str) or not quote.strip():
            return
        point = original.locate(label,quote)
        if not point:
            return
        chunk,start,end = point
        if not original.visual_ok(chunk,start,end):
            return
        raw = chunk['text'][start:end]
        # Text alone cannot establish an optional PDF field, a deleted alternative or an ambiguous checkmark.
        if original.suffix == '.pdf' and (VISUAL.search(raw) or BOX.search(raw) or MARKED.search(raw)):
            return
        role = part.get('role','clause')
        if role not in ('clause','context'):
            return
        found.append((role,label,chunk,start,end))
    found = scoped_body(found, original)
    if not found:
        return
    covered = {i for _,_,c,a,b in found for i in original.line_range(c,a,b)}
    if row.get('kind')!='choice_set' and covered.intersection(original.optional_lines):
        return
    body = [(c['ordinal'],a) for role,_,c,a,b in found if role=='clause']
    if not body or body!=sorted(set(body)) or any((c['ordinal'],a)>=body[0] for role,_,c,a,_ in found if role=='context'):
        return
    for role,_,c,a,b in found:
        if role=='context':
            continue
        r = original.line_range(c,a,b)
        adjacent = {i:original.line_text(i) for i in (r.start-1,r.stop) if 0<=i<len(original.lines) and i not in covered}
        if (re.match(r'^(?:但(?:是|如|若)?|惟|除非|前款.{0,5}除外)',adjacent.get(r.stop,'')) or
                CONDITION_END.search(adjacent.get(r.start-1,''))):
            return
        if row.get('kind')=='choice_set' and any(BOX.search(s) or MARKED.search(s) for s in adjacent.values()):
            return
    return found


def pdf_selected_clause(row, original):
    parts = row.get('source_quotes')
    if original.suffix != '.pdf' or not isinstance(parts,list) or len(parts)!=1 or not isinstance(parts[0],dict):
        return
    label,quote = parts[0].get('location'),parts[0].get('quote')
    if not isinstance(label,str) or not isinstance(quote,str) or parts[0].get('role')!='clause':
        return
    position = re.fullmatch(r'P(\d+)-L(\d+)',label)
    if not position:
        return
    page,number = map(int,position.groups())
    fee_list = row.get('kind')=='pdf_checked_fees'
    kind='checked_fee_list' if fee_list else 'struck_alternative'
    marks = [m for m in original.visual_selections.get(str(page),()) if m['kind']==kind
             and m['lines'][m['anchor']]['quote'].strip()==quote.strip()]
    if len(marks)!=1:
        return
    mark = marks[0]
    spans = mark['lines']
    if fee_list:
        if mark['anchor']!=1 or not re.search(_ACTOR+r'|租客|[業业]主|[采採][购購]人',quote):
            return
        claim = quote+'\n原件勾选情况\n'+'\n'.join(mark['options'])
    else:
        if mark['anchor']!=0 or not re.fullmatch(r'不[適适]用',mark['dropped']):
            return
        kept = mark['retained']
        if len(spans)==2:
            if mark.get('retained_continuation')!=spans[1]['quote']:
                return
            kept += ' '+spans[1]['quote']
        elif len(spans)!=1:
            return
        # A selected branch must name its actor, express a duty or right, and complete its scope.
        if not re.search(r'[\u3400-\u9fff]{2,24}(?:有[權权義义]|[应應须須]|不得|可以)',mark['retained']) or not _MODAL.search(kept):
            return
        if (not re.search(r'[。.!！?？]$',kept) or re.search(r'[_＿]',kept)
                or any(pattern.search(kept) for pattern in (BOX,MARKED,VISUAL,BLANK,PERCENT_BLANK,CHOICE_BLANK))):
            return
        claim = f'原件划去「{mark["dropped"]}」，保留「{kept}」'
    found = []
    for i,span in enumerate(spans):
        source_label = f'P{page:03}-L{number+i-mark["anchor"]:03}'
        hit = original.locate(source_label,span['quote'])
        if not hit:
            return
        c,a,b = hit
        offset = int(c['location'].split(':')[-1].split('-')[0])
        if (offset+a,offset+b,c['text'][a:b]) != (span['start'],span['end'],span['quote']):
            return
        found.append(('clause',source_label,c,a,b))
    first = original.line_range(*found[0][2:]).start
    after = original.line_range(*found[-1][2:]).stop
    if (first>0 and CONDITION_END.search(original.line_text(first-1)) or
            after<len(original.lines) and re.match(r'^(?:但|惟|除非|前款.{0,5}除外)',original.line_text(after))):
        return
    return found,claim


def excerpt_claim(row, found):
    # Never promote the submitted model paraphrase. Render the original words, including their scope and exceptions.
    texts = [c['text'][a:b].strip() for _,_,c,a,b in found]
    context = [t for t,part in zip(texts,found) if part[0]=='context']
    body = []
    for text, (role,_,chunk,start,end) in zip(texts,found):
        if role=='context':
            continue
        # Distinguish the list marker from a decimal when the surrounding numbered items prove its meaning.
        marker = re.match(r'^(\d{1,3})[.．](?=\d+\s*[×xX]\s*\d+\s*(?:小[时時]|天|日))',text)
        if marker and context:
            before = chunk['text'][:start].rstrip('\r\n').splitlines()
            after = chunk['text'][end:].lstrip('\r\n').splitlines()
            number = int(marker[1])
            if before and after and re.match(rf'^\s*{number-1}[.．、]',before[-1]) and re.match(rf'^\s*{number+1}[.．、]',after[0]):
                text = f'（{number}）'+text[marker.end():]
        body.append(text)
    if not body:
        return
    paragraphs = []
    for line in body:
        if paragraphs and not SENTENCE_END.search(paragraphs[-1]) and not BOX.match(line):
            separator = ' ' if re.search(r'[A-Za-z0-9]$',paragraphs[-1]) and re.match(r'[A-Za-z0-9]',line) else ''
            # Keep the printed break until a missing day count has been distinguished
            # from a complete expression such as “超过 / 日均限额”.
            joined = paragraphs[-1]+'\n'+line
            paragraphs[-1] = DURATION_GAP.sub('〔未填写〕',joined).replace('\n',separator)
        else:
            paragraphs.append(line)
    text = '\n'.join(paragraphs)
    boxes = bool(BOX.search(text))
    if boxes:
        if row.get('kind') != 'choice_set' or MARKED.search(text) or not all(BOX.search(t) for t in body):
            return
        text = '下列选项均未勾选。\n'+CHOICE_BLANK.sub('〔未填写〕',text)
    else:
        if MARKED.search(text) or VISUAL.search(text) or EMPTY_FIELD.fullmatch(text):
            return
    text = PERCENT_BLANK.sub('〔未填写〕',BLANK.sub('〔未填写〕',DURATION_GAP.sub('〔未填写〕',text)))
    return '\n'.join(dict.fromkeys([*context,text]))


def verify_contract_clauses(store, db, case_id, candidates):
    if not isinstance(candidates,list) or not candidates:
        return []
    links = {l['path']:l for l in store._materials(db,case_id) if not l['changed'] and not l['missing']}
    originals, bindings = {}, {}
    def original(link,mode):
        key = (link['link_id'],mode)
        if key not in originals:
            originals[key] = Original(store,db,link,mode)
        return originals[key]
    def bind(source):
        path,version,digest,mode = (source.get(k) for k in ('path','version','sha256','revision_mode'))
        if not isinstance(path,str) or type(version) is not int or (mode is not None and mode not in ('original','accepted_view')):
            return
        link = links.get(path)
        if not link or link['version']!=version or link['sha256']!=digest:
            return
        key = (path,mode)
        if key not in bindings:
            suffix = Path(path).suffix.lower()
            if suffix == '.txt':
                numbered = numbered_copy(store,link)
                if not numbered:
                    bindings[key] = original(link,mode)
                else:
                    first = next(iter(numbered))
                    formats = {'.pdf'} if first.startswith('P') else {'.html','.htm'} if first.startswith('H-') else {'.docx'}
                    hits = [original(l,mode) for l in links.values() if Path(l['path']).suffix.lower() in formats and original(l,mode).matches_copy(numbered)]
                    bindings[key] = hits[0] if len(hits)==1 else None
            elif suffix in NATIVE_TYPES:
                bindings[key] = original(link,mode)
        return bindings.get(key)

    entries = []
    pages = defaultdict(set)
    for row in candidates:
        if not isinstance(row,dict) or not isinstance(row.get('source'),dict) or not isinstance(row.get('key'),str) or not GROUP.fullmatch(row['key']):
            continue
        try:
            doc = bind(row['source'])
        except (OSError,ValueError,etree.LxmlError,BadZipFile,KeyError):
            # Supplemental evidence must never prevent archiving the user's original note.
            continue
        if doc is None:
            continue
        entries.append((doc,row))
        if doc.suffix=='.pdf' and isinstance(row.get('source_quotes'),list):
            for part in row['source_quotes']:
                if isinstance(part,dict) and isinstance(part.get('location'),str):
                    pages[doc].update(c['page'] for c,_,_ in doc.index.get(part['location'],()) if c['page'])
                    if row.get('kind')=='pdf_payment_grid':
                        doc.form_pages.update(c['page'] for c,_,_ in doc.index.get(part['location'],()) if c['page'])
    for doc,nums in pages.items():
        doc.prepare_pdf(nums)
    result,seen = [],set()
    for doc,row in entries:
        if row.get('kind') in ('pdf_alternative','pdf_checked_fees','pdf_payment_grid','word_date_field'):
            from contract_form_evidence import verified_form
            selected = (verified_form(row,doc) if row['kind'] in ('pdf_payment_grid','word_date_field')
                        else pdf_selected_clause(row,doc))
            if not selected:
                continue
            found,claim = selected
        else:
            found = source_clauses(row,doc)
            if not found or not (claim:=excerpt_claim(row,found)):
                continue
        identifier = sha256(json.dumps([doc.link['link_id'],doc.mode,[(c['ordinal'],a,b) for _,_,c,a,b in found]]).encode()).hexdigest()
        if identifier in seen:
            continue
        refs = [dict(path=doc.link['path'],version=doc.link['version'],sha256=doc.link['sha256'],chunk=c['ordinal'],
                     location=c['location'],start=a,end=b,quote=c['text'][a:b],source_label=label,
                     **({'revision_mode':doc.mode} if doc.mode else {})) for _,label,c,a,b in found]
        archive,warnings = store._citations(db,case_id,refs,archive=True,contract_review=True)
        if warnings or not all(c['status']=='matched' for c in archive):
            continue
        meta = dict(id=identifier,group=row['key'].split('_')[0],claim=claim)
        result.extend(dict(c,verified_clause=meta,claim=claim) for c in archive)
        seen.add(identifier)
    return result
