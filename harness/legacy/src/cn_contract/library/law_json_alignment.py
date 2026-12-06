"""Check upstream article labels and equivalent editions against independently archived law text."""
from collections import defaultdict
from functools import lru_cache
import json
from pathlib import Path
import re
import unicodedata

from .catalog import digest
from .law_sections import ARTICLE, article_number, _v3_boundaries, _mostly_quoted
from .supplements import _editions, _filename
from .law_instruments import _CAPTION, _TERMINAL_CLAUSE

def title_key(title):
    return re.sub(r'[\s+_,、《》〈〉\u200b-\u200d\u2060\ufeff]', '', unicodedata.normalize('NFKC', title)).casefold()

def compact(s):
    # Layout alone may differ between Markdown and a JSON view. Keep all printed punctuation.
    return re.sub(r'\s+', '', re.sub(r'(?m)^[ \t]*(?:[>#]+[ \t]*)+', '', s)).replace('**','')

def label_key(label):
    match = ARTICLE.fullmatch(unicodedata.normalize('NFKC',label))
    if match:
        return (article_number(match[1]),article_number(match[2]) if match[2] else 0)
    return None

def comparison_text(s):
    return re.sub(r'[^\w]', '', unicodedata.normalize('NFKC', s)).casefold()

def aligns(value, reference):
    if not value or not reference.startswith(value):
        return False
    tail = reference[len(value):]
    # Do not corroborate a changed word, an added substantive paragraph or a different
    # statute number via a broadly similar edition. Splitters can retain the next chapter
    # heading or the label of an attachment after the source's operative text.
    return not tail or bool(re.match(
        r'^(?:第[一二三四五六七八九十百0-9]+(?:分编|[章节编])|附件|附表|附录|附图|附则$|[\u4e00-\u9fff]{2,14}标志式样附图$|主送|抄送|(?:page[0-9]+){1,5}最高人民检察院(?:办公厅|高检发释字)|最高人民检察院办公厅)',tail))

# These pinned JSON files contain the selected enclosure(s), not the operative text
# of the parent notice. The paired local originals explicitly print each attachment heading.
QUOTED_DOCUMENTS = {
    'e1e117c297fa6105aba3942c559bdf75b0a7a598ae19db128053246852c0db5c':
        '这一版本的结构化文件摘录了通知附件内的刑法条文。通知自身没有这些条号。',
    '951899cfc32a6604c2d136d9db01b2d42098712782ed86e0fa4e4227fd78f504':
        '这一版本的结构化文件摘录了通知附件内的公约和诉讼法条文。通知自身没有这些条号。',
}
ATTACHED_INSTRUMENTS = {
    '496def88c403c2f62a682bf57d5bdd3d12d02b043ef5cb4991cf2472076aa8f2':
        [(0,'仲裁委员会章程示范文本'),(29,'仲裁委员会仲裁暂行规则示范文本')],
    'e6bc71a988f259963dd7257b0dcae63106f14ff35b4945f525a741c9fa2ac290':
        [(0,'关于规范人民法院再审立案的若干意见（试行）')],
}
APPENDIX = re.compile(r'(?:^|\n)([ \t　]*(?:附[ \t　]*[:：]|附[ \t　]*[表件录][ \t　]*(?:[一二三四五六七八九十0-9１-９]+(?=[ \t　])|[一二三四五六七八九十0-9１-９]*[ \t　]*(?=[:：\n]|$))|(?:主送|抄送)[：:]|[^\n。；：:]{2,42}式样(?=\s*\n附图)|附图(?=[：: \t　\n])|最高人民检察院(?=\s*\n高检发释字)))')

EMBEDDED = re.compile(r'(?:[。；]\s+|\n\s*)(第[零〇一二三四五六七八九十百千万0-9]+条(?:之[零〇一二三四五六七八九十百千万0-9]+)?)(?=\s)')

def match_witness(witnesses, key, text):
    value=comparison_text(text)
    return next((name for name, mapping in witnesses
                 if any(aligns(value,candidate) for candidate in mapping.get(key,()))),None)

class CorpusAlignment:
    def __init__(self, root, db):
        self.root,self.db=Path(root),db
        self.sources=defaultdict(list)
        self.supplement_dir = self.root / 'supplements'
        self.official = _editions(self.root)
        for rid,h,data in db.execute("""SELECT r.record_id,r.raw_sha256,r.record_json FROM records r
             JOIN sources s USING(source_id) WHERE s.kind='law_markdown'"""):
            f=json.loads(data)['fields']
            title=f['title']
            self.sources[title_key(title)].append((rid,h,f.get('filename_date_candidate') or '',title))

    @lru_cache(maxsize=30)
    def source(self, rid, h):
        raw=(self.root/'assets'/h/'original').read_bytes()
        if digest(raw)!=h:
            raise ValueError('ASSET_HASH_MISMATCH')
        body=raw.decode('utf-8-sig')
        pieces=[]
        for j, in self.db.execute('SELECT fragment_json FROM fragments WHERE record_id=? ORDER BY ordinal',(rid,)):
            f=json.loads(j);a,b=f['start'],f['end'];lab=f.get('article')
            if pieces and lab and pieces[-1][1]==lab and not f.get('ambiguous') and pieces[-1][2]==f['role'] and pieces[-1][4]==a:
                pieces[-1][4]=b
            else:pieces.append([a,lab,f['role'],bool(f.get('ambiguous')),b])
        first=None;by_label=defaultdict(list);sequence=[]
        for a,lab,role,ambiguous,b in pieces:
            if lab is None or role!='article_candidate':
                continue
            key=label_key(lab)
            if not key:continue
            if first is None:first=a
            value=compact(body[a:b]);match=ARTICLE.match(unicodedata.normalize('NFKC',value))
            # For alignment only, remove an actual article heading or converted numeric list prefix.
            if value.startswith(lab): value=value[len(lab):]
            elif match:value=unicodedata.normalize('NFKC',value)[match.end():]
            else:value=re.sub(r'^[0-9]{1,4}[.、．]', '', value)
            by_label[key].append(comparison_text(value));sequence.append(key)
        return body,first,by_label,sequence

    def inspect(self, document, raw_sha=None):
        matches=self.sources.get(title_key(document['title']),())
        date=document.get('promulgationDate') or ''
        exact=[r for r in matches if date and r[2]==date]
        articles=document['articles'];keys=[label_key(a['displayNumber']) for a in articles]
        texts=[comparison_text(a['text']) for a in articles]
        codes=['U' if k else 'P' for k in keys];verified_by=set();equivalents=[]
        proofs=[None]*len(codes); witnesses=[]
        # Date and title are mandatory for merging. An independently identical article in another
        # edition can corroborate its number, but cannot establish that both editions are identical.
        for rid,h,day,title in sorted(matches, key=lambda r:(r not in exact,r[0])):
            body,first,numbered,sequence=self.source(rid,h)
            witnesses.append((rid,numbered))
            for n,(k,value) in enumerate(zip(keys,texts)):
                if k and codes[n]=='U' and any(aligns(value,candidate) for candidate in numbered.get(k,())):
                    codes[n]='A';verified_by.add(rid);proofs[n]=rid
            if (not first and first!=0) or not date or day!=date or not all(keys) or len(keys)!=len(set(keys)):
                continue
            ordered=sorted(enumerate(articles),key=lambda r:r[1]['order'])
            if [keys[i] for i,art in ordered]!=sequence:continue
            first_order=ordered[0][1]['order']
            blocks=[(a['order'],a['displayNumber']+a['text']) for a in articles]
            blocks.extend((s['order'],s['title']) for s in document['sections'] if s['order']>first_order)
            json_body=compact(''.join(text for order,text in sorted(blocks)))
            local_body=compact(body[first:])
            if json_body!=local_body:continue
            # A substantive preamble or an unaccounted-for appendix must remain an independent source.
            permitted={compact(title),compact(document['title']),'目录','目錄',*(compact(s['title']) for s in document['sections'])}
            preface=body[:first]
            normal=compact(preface)
            section_end=0
            for section in sorted((s for s in document['sections'] if s['order']<first_order),key=lambda row:row['order']):
                value=compact(section['title'])
                position=normal.find(value,section_end)
                if position<0:
                    section_end=-1
                    break
                section_end=position+len(value)
            if section_end<0:continue
            for item in sorted((s for s in permitted if s),key=len,reverse=True):normal=normal.replace(item,'')
            normal=re.sub(r'[（(](?=(?:根据|于|[\u4e00-\u9fff]{2,22}批准)?(?:[0-9]{4}|[二一][〇零○一二三四五六七八九]{3})年)[^（）()]{0,900}(?:通过|公布|施行|修订|修正|发布|实施)[^（）()]{0,900}[）)]','',normal)
            if normal.strip('。.,，：:；;—-'):continue
            equivalents.append(rid)
        official = self.official.get(raw_sha)
        original = None
        if official and _filename(official) and official.get('published') == date and title_key(official.get('title','')) == title_key(document['title']):
            path = self.supplement_dir / _filename(official)
            raw = path.read_bytes()
            if digest(raw) != official['sha256']: raise ValueError('LAW_SUPPLEMENT_HASH_MISMATCH')
            original = {'id':official['id'],'sha256':official['sha256'],'format':official['format']}
            own, quoted = official_articles(raw, official['format'])
            witnesses.insert(0,('official',own))
            for i,(key,value) in enumerate(zip(keys,texts)):
                if not key:continue
                if any(aligns(value,candidate) for candidate in own.get(key,())):
                    codes[i]='A';proofs[i]='official'
                elif any(aligns(value,candidate) for candidate in quoted.get(key,())):
                    codes[i]='Q';proofs[i]='official'
        # A criminal offense concordance explicitly maps another statute’s printed numbers.
        # Its non-sequential entries name the Criminal Law provision and the offense.
        if '确定罪名' in document['title'] and len({key for key in keys if key})>1:
            for i,(key,art) in enumerate(zip(keys,articles)):
                if key and codes[i]!='A':
                    codes[i]='Q'
        pieces={}
        for i,article in enumerate(articles):
            text=article['text']; first_key=keys[i]
            if not first_key:continue
            appendix=APPENDIX.search(text)
            body_end=appendix.start(1) if appendix else len(text)
            if i==len(articles)-1:
                for line in re.finditer(r'(?m)^[^\n]{2,110}$',text):
                    caption=unicodedata.normalize('NFKC',line[0].strip())
                    if line.start() and _CAPTION.fullmatch(caption) and _TERMINAL_CLAUSE.search(text[:line.start()]):
                        if match_witness(witnesses,first_key,text[:line.start()]):
                            body_end=min(body_end,line.start())
                            break
            matches=list(EMBEDDED.finditer(text,0,body_end))
            following=[]
            for j,m in enumerate(matches):
                number=label_key(m[1])
                if number is None or number <= first_key:continue
                until=matches[j+1].start(1) if j+1<len(matches) else body_end
                witness=match_witness(witnesses,number,text[m.end(1):until])
                if witness:following.append([m.start(1),m[1],'A',witness])
            if body_end==len(text) and not following:continue
            end=following[0][0] if following else body_end
            witness=match_witness(witnesses,first_key,text[:end])
            if witness:
                codes[i]='A';proofs[i]=witness
            if body_end<len(text):following.append([body_end,None,'P',None])
            if following:pieces[str(i)]=following
        if original:
            # A missing printed label can be restored when the entire next official article
            # matches a unique newline-delimited suffix before the following numbered JSON row.
            for i in range(len(articles)-1):
                left,right=keys[i:i+2]
                if not left or not right or left[1] or right!=(left[0]+2,0) or str(i) in pieces:continue
                absent=(left[0]+1,0)
                if len(own.get(absent,()))!=1:continue
                text=articles[i]['text']
                offsets=[m.end() for m in re.finditer(r'\n+',text)
                         if comparison_text(text[m.end():])==own[absent][0]]
                if len(offsets)!=1 or not match_witness(witnesses,left,text[:offsets[0]]):continue
                label='第'+str(absent[0])+'条'
                pieces[str(i)]=[[offsets[0],label,'A','official']]
        court_source=None
        court_hash='d13653be1369dbeb5e2d26f1cf304731eba91527485c49435c94406c50d3848b'
        if raw_sha=='e2a624a00dfbcd2b082365303b9197bc8b56ecade46e676cadf1c19e3b70265f':
            # The same-date NPC Word drops this label. The issuing court's republished paragraph
            # prints 第二条 and matches the entire JSON suffix at character 129, between articles 1 and 3.
            item=self.official.get(court_hash,{})
            if item.get('sha256')==court_hash:
                witness=self.supplement_dir/(court_hash+'.html')
                if digest(witness.read_bytes())!=court_hash:raise ValueError('LAW_SUPPLEMENT_HASH_MISMATCH')
                court_source={'sha256':court_hash,'url':item['archive_url']}
                pieces['0']=[[129,'第二条','A','issuing_court']]
        source_note=None
        if raw_sha in QUOTED_DOCUMENTS:
            codes=['Q' if k else 'P' for k in keys]
            equivalents=[]
            source_note=QUOTED_DOCUMENTS[raw_sha]
        owners=[]
        if raw_sha in ATTACHED_INSTRUMENTS:
            selection=dict(ATTACHED_INSTRUMENTS[raw_sha])
            ordered=sorted(enumerate(articles),key=lambda it:it[1]['order'])
            layout=[(a['order'],len(a['text'])+1+(len(a['displayNumber'])+1 if codes[i]=='A' else 0)) for i,a in ordered]
            layout.extend((s['order'],len(s['title'])+1) for s in document['sections'] if s['title'])
            previous=-1
            for i,article in ordered:
                if i in selection:owners.append([sum(n for rank,n in layout if rank<=previous),selection[i]])
                previous=article['order']
            equivalents=[]
            source_note='这一结构化文件摘录通知或方案的附件。条文按附件的实际篇名定位。原始通知或方案还可从本地来源查阅。'
        references=sorted({p for p in proofs if p})
        plan=dict(codes=''.join(codes),include_sections=True,corroborating_records=sorted(verified_by),
                  equivalent_records=sorted(equivalents),references=references,
                  proof_for=[references.index(p)+1 if p else 0 for p in proofs])
        if court_source:plan['issuing_court']=court_source
        if source_note:plan['source_note']=source_note
        if owners:plan['owners']=owners
        if pieces:plan['pieces']=pieces
        if original:plan['official']=original
        return plan


def official_articles(raw, fmt):
    if fmt == 'docx':
        from io import BytesIO
        from xml.etree import ElementTree as ET
        from zipfile import ZipFile
        w='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
        with ZipFile(BytesIO(raw)) as z:
            body=ET.fromstring(z.read('word/document.xml')).find(w+'body')
        # Table designators, amendment comparisons and footers are not operative article headings.
        lines=[]
        for paragraph in body.findall(w+'p'):
            for parent in list(paragraph.iter()):
                for child in list(parent):
                    if child.tag in (w+'drawing',w+'pict',w+'txbxContent',w+'del'):
                        parent.remove(child)
            lines.append(''.join(t.text or '' for t in paragraph.iter(w+'t')))
    elif fmt=='doc':
        from legacy_doc import extract_text,ExtractionOptions,LegacyDocError
        try:text=extract_text(raw).text
        except LegacyDocError:
            from ..documents.material_adapter import _word97_main_text
            text=_word97_main_text(raw,ExtractionOptions())
        lines=re.split(r'[\r\n\x07\x0b\x0c]+',text)
    else:return {},{}
    text='\n'.join(lines);lines=text.splitlines(True)
    cuts=_v3_boundaries(lines,_mostly_quoted(lines));own=defaultdict(list);quoted=defaultdict(list)
    for i,(off,label,role) in enumerate(cuts):
        if not label or role not in ('article_candidate','quoted_candidate'): continue
        end=cuts[i+1][0] if i+1<len(cuts) else len(text)
        body=compact(text[off:end]);m=ARTICLE.match(unicodedata.normalize('NFKC',body))
        if m:body=unicodedata.normalize('NFKC',body)[m.end():]
        (own if role=='article_candidate' else quoted)[label_key(label)].append(comparison_text(body))
    return own,quoted

