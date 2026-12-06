"""Optional, version-bound official originals for illustrations or annexes absent from a source."""
from datetime import date
from contextlib import closing
import json
import re
import shutil
from io import BytesIO
from html.parser import HTMLParser
from xml.etree import ElementTree
from urllib.parse import urlsplit
from zipfile import ZipFile
from .assets import file_hash
from .catalog import checked_path, digest

OFFICIAL_WORD_VIEWS = {'official_docx_paragraphs', 'official_docx_main_story'}
OFFICIAL_HTML_VIEWS = {'official_html_paragraphs', 'official_html_heading_paragraphs', 'official_html_linebreaks'}
OFFICIAL_TEXT_VIEWS = OFFICIAL_WORD_VIEWS | OFFICIAL_HTML_VIEWS | {'official_pdf_text'}

def official_pdf_text(raw):
    """Text layer of a verified single-column PDF. Preserve its printed line order."""
    import pypdfium2 as pdfium
    pages = []
    with closing(pdfium.PdfDocument(raw)) as document:
        for index in range(len(document)):
            with closing(document[index]) as page, closing(page.get_textpage()) as text:
                lines = [line.strip() for line in text.get_text_bounded().splitlines() if line.strip()]
            if lines and re.fullmatch(r'[-—]\s*\d+\s*[-—]', lines[0]):
                lines.pop(0)
            if not lines:
                raise ValueError('LAW_PDF_TEXT_MISSING')
            pages.extend(lines)
    if not pages:
        raise ValueError('LAW_PDF_TEXT_MISSING')
    return '\n'.join(pages)

def official_text(raw, view):
    if view in OFFICIAL_HTML_VIEWS:
        return official_html_text(raw, view)
    if view == 'official_pdf_text':
        return official_pdf_text(raw)
    return official_word_text(raw, view)

class _GovernmentArticle(HTMLParser):
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.regions = 0
        self.current = None
        self.paragraphs = []
        self.headings = []
        self.heading = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == 'h1' and not self.depth:
            self.heading = []
        article_region = attributes.get('id') == 'zoom' or 'news_cont_d_wrap' in (attributes.get('class') or '').split()
        if tag == 'div' and (self.depth or article_region):
            if not self.depth:
                self.regions += 1
            self.depth += 1
        elif self.depth and tag == 'p':
            if self.current is not None:
                raise ValueError('LAW_HTML_STRUCTURE_UNSUPPORTED')
            self.current = []
        elif self.depth and tag == 'br' and self.current is not None:
            self.current.append('\n')
        elif self.depth and tag not in {'span', 'br', 'meta', 'strong', 'b', 'i', 'em', 'a', 'ol', 'li'}:
            raise ValueError('LAW_HTML_STRUCTURE_UNSUPPORTED')

    def handle_endtag(self, tag):
        if tag == 'h1' and self.heading is not None:
            self.headings.append(''.join(self.heading).strip())
            self.heading = None
        if self.depth and tag == 'div':
            self.depth -= 1
        elif self.depth and tag == 'p' and self.current is not None:
            text = ''.join(self.current).strip()
            if text:
                self.paragraphs.append(text)
            self.current = None

    def handle_data(self, data):
        if self.heading is not None:
            self.heading.append(data)
        if self.depth and self.current is not None:
            self.current.append(data)

class _CommerceArticle(HTMLParser):
    """The ministry's law pages store the printed document in a div, with br-separated lines."""
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.regions = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == 'div' and (self.depth or dict(attrs).get('class') == 'article'):
            if not self.depth:
                self.regions += 1
            self.depth += 1
        elif self.depth and tag == 'br':
            self.parts.append('\n')
        elif self.depth and tag not in {'font', 'span', 'b', 'strong'}:
            raise ValueError('LAW_HTML_STRUCTURE_UNSUPPORTED')

    def handle_endtag(self, tag):
        if self.depth and tag == 'div':
            self.depth -= 1

    def handle_data(self, data):
        if self.depth:
            self.parts.append(data)

def official_html_text(raw, view='official_html_paragraphs'):
    if view == 'official_html_linebreaks':
        page = _CommerceArticle()
        page.feed(raw.decode('utf-8-sig'))
        page.close()
        lines = [s.strip().rstrip('\x00').rstrip() for s in ''.join(page.parts).splitlines() if s.strip()]
        if page.regions != 1 or page.depth or not lines:
            raise ValueError('LAW_HTML_STRUCTURE_UNSUPPORTED')
        if lines[-1].startswith('免责声明：本网站法规文本来源于'):
            lines.pop()
        if not lines or any('\x00' in s for s in lines):
            raise ValueError('LAW_HTML_STRUCTURE_UNSUPPORTED')
        return '\n'.join(lines)
    page = _GovernmentArticle()
    page.feed(raw.decode('utf-8-sig'))
    page.close()
    if view not in OFFICIAL_HTML_VIEWS or page.regions != 1 or page.depth or page.current is not None or not page.paragraphs:
        raise ValueError('LAW_HTML_STRUCTURE_UNSUPPORTED')
    if view == 'official_html_heading_paragraphs':
        if len(page.headings) != 1 or not page.headings[0] or page.heading is not None:
            raise ValueError('LAW_HTML_HEADING_UNSUPPORTED')
        return '\n'.join(page.headings + page.paragraphs)
    return '\n'.join(page.paragraphs)

def official_word_text(raw, view='official_docx_paragraphs'):
    """Paragraph view of a plain Word main story; refuse structures this view cannot represent."""
    ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    with ZipFile(BytesIO(raw)) as document:
        body = ElementTree.fromstring(document.read('word/document.xml')).find(ns+'body')
    if view not in OFFICIAL_WORD_VIEWS or body is None:
        raise ValueError('LAW_WORD_STRUCTURE_UNSUPPORTED')
    main_story = view == 'official_docx_main_story'
    body_tags = {'p','sectPr'} | ({'bookmarkStart','bookmarkEnd'} if main_story else set())
    if any(part.tag.removeprefix(ns) not in body_tags for part in body):
        raise ValueError('LAW_WORD_STRUCTURE_UNSUPPORTED')
    unsupported = {'drawing','pict','object','fldChar','fldSimple','tab','br','ins','del','altChunk','sym','noBreakHyphen','softHyphen','footnoteReference','endnoteReference'}
    if main_story:
        # Some published Word originals anchor each page number inside the first
        # body paragraph on that page, including duplicate drawing/VML variants.
        for parent in body.iter():
            for child in list(parent):
                if child.tag in (ns+'drawing',ns+'pict'):
                    printed = ''.join(n.text or '' for n in child.iter(ns+'t')).strip()
                    if re.fullmatch(r'[—–－-]\s*\d{1,4}\s*[—–－-]',printed):
                        parent.remove(child)
        unsupported -= {'tab','br'}
        if any(n.get(ns+'val') not in (None,'0') for n in body.iter(ns+'numId')):
            raise ValueError('LAW_WORD_STRUCTURE_UNSUPPORTED')
    if any(node.tag.removeprefix(ns) in unsupported for node in body.iter()):
        raise ValueError('LAW_WORD_STRUCTURE_UNSUPPORTED')
    separators = {ns+'tab':'\t',ns+'br':'\n'}
    return '\n'.join(''.join(node.text or '' if node.tag==ns+'t' else separators.get(node.tag,'')
                             for node in p.iter()) for p in body.findall(ns+'p'))

def _editions(root):
    manifest = checked_path(root / 'supplements' / 'editions.json')
    if not manifest.is_file():
        return {}
    return json.loads(manifest.read_text(encoding='utf-8'))

def _filename(item):
    sha, fmt = item.get('sha256'), item.get('format')
    if sha is None and fmt is None:
        return None
    if not isinstance(sha, str) or not re.fullmatch('[a-f0-9]{64}', sha) or fmt not in ('doc', 'docx', 'pdf','html'):
        raise ValueError('LAW_SUPPLEMENT_INVALID')
    return f'{sha}.{fmt}'

def official_edition(root, record):
    item = _editions(root).get(record.raw_sha256)
    if not item:
        return None
    identity = item['id']
    if not re.fullmatch('[a-f0-9]{32}', identity) or date.fromisoformat(item['published']).isoformat() != item['published']:
        raise ValueError('LAW_SUPPLEMENT_INVALID')
    result = {k:item[k] for k in ('title','published','embedded_media')}
    result['url'] = 'https://flk.npc.gov.cn/detail?id=' + identity
    if item.get('archive_url'):
        url=urlsplit(item['archive_url'])
        if url.scheme!='https' or not re.fullmatch(r'(?:[a-z0-9-]+\.)+gov\.cn',url.netloc):
            raise ValueError('LAW_SUPPLEMENT_INVALID')
        result['url']=item['archive_url']
    if item.get('annex_sources'):
        links = []
        for link in item['annex_sources']:
            url = urlsplit(link['url'])
            if url.scheme != 'https' or not re.fullmatch(r'(?:[a-z0-9-]+\.)+gov\.cn', url.netloc):
                raise ValueError('LAW_SUPPLEMENT_INVALID')
            links.append({k:link[k] for k in ('publisher','scope','url')})
        result['annex_sources'] = links
    filename = _filename(item)
    if filename and checked_path(root / 'supplements' / filename).is_file():
        result.update(sha256=item['sha256'], format=item['format'])
    view = record.fields.get('source_format')
    if view in OFFICIAL_TEXT_VIEWS:
        expected_format = 'html' if view in OFFICIAL_HTML_VIEWS else 'pdf' if view == 'official_pdf_text' else 'docx'
        if result.get('format') != expected_format or result.get('sha256') != record.fields.get('derived_from_sha256'):
            raise ValueError('LAW_OFFICIAL_ORIGINAL_MISSING')
        raw = checked_path(root / 'supplements' / filename).read_bytes()
        if digest(raw) != result['sha256']:
            raise ValueError('LAW_OFFICIAL_ORIGINAL_MISMATCH')
        text = official_text(raw, view)
        if digest(text.encode()) != record.body_sha256:
            raise ValueError('LAW_OFFICIAL_ORIGINAL_MISMATCH')
    return result

def verify_supplements(root, destination=None):
    editions = _editions(root)
    if not editions:
        return {}
    directory = root / 'supplements'
    if destination:
        (destination / 'supplements').mkdir()
    for filename in {_filename(item) for item in editions.values()} - {None}:
        path = checked_path(directory / filename)
        if file_hash(path) != filename.split('.')[0]:
            raise ValueError('LAW_SUPPLEMENT_HASH_MISMATCH')
        if destination:
            shutil.copyfile(path, destination / 'supplements' / filename)
    if destination:
        shutil.copyfile(checked_path(directory / 'editions.json'), destination / 'supplements/editions.json')
    return editions

