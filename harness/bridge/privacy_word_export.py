"""Build a new Word package from approved text and allowlisted layout properties."""
from bisect import bisect_right
from difflib import SequenceMatcher
from io import BytesIO
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED

from lxml import etree
from docx_delivery import _bytes, _w, _xml, W, CT, R, OFFICE_REL


_NUMBER = r'-?[0-9]{1,6}'
_SIZE = r'[0-9]{1,6}'
_BOOL = r'0|1|true|false|on|off'
_BORDER = r'none|nil|single|double|dotted|dashed|thick|dashSmallGap'
_FONT = r'宋体|仿宋(?:_GB2312)?|楷体(?:_GB2312)?|黑体|微软雅黑|等线|华文仿宋|华文中宋|SimSun|SimHei|KaiTi|FangSong|Microsoft YaHei|Times New Roman|Arial|Calibri|Aptos|Cambria'
_WIDTH = {'w': _NUMBER, 'type': 'auto|dxa|pct|nil'}
_FLAGS = 'b bCs i iCs keepNext keepLines pageBreakBefore widowControl cantSplit tblHeader'
_FORMAT = {
    **{tag: {'val': _BOOL} for tag in _FLAGS.split()},
    'sz': {'val': _SIZE}, 'szCs': {'val': _SIZE}, 'rFonts': {a: _FONT for a in ('ascii', 'hAnsi', 'eastAsia', 'cs')},
    'u': {'val': 'single|double|thick|words|dotted|dash|wave|none'},
    'jc': {'val': 'left|right|center|both|distribute|start|end'},
    'spacing': {**{a: _NUMBER for a in ('before', 'after', 'line')}, 'lineRule': 'exact|auto|atLeast'},
    'ind': {a: _NUMBER for a in ('left', 'right', 'firstLine', 'hanging', 'firstLineChars', 'hangingChars')},
    'pgSz': {'w': _SIZE, 'h': _SIZE, 'orient': 'portrait|landscape'},
    'pgMar': {a: _NUMBER for a in ('top', 'right', 'bottom', 'left', 'header', 'footer', 'gutter')},
    'type': {'val': 'nextPage|continuous|evenPage|oddPage|nextColumn'},
    'tblW': _WIDTH, 'tcW': _WIDTH, 'tblInd': _WIDTH, 'gridCol': {'w': _SIZE},
    'gridSpan': {'val': _SIZE}, 'vMerge': {'val': 'restart|continue'}, 'vAlign': {'val': 'top|center|bottom'},
    'tblLayout': {'type': 'fixed|autofit'}, 'trHeight': {'val': _SIZE, 'hRule': 'atLeast|exact|auto'},
    **{t: {'val': _BORDER, 'sz': _SIZE, 'space': _SIZE, 'color': r'auto|[A-Fa-f0-9]{6}'}
       for t in 'top left bottom right insideH insideV'.split()},
}
_GROUPS = {'pPr', 'rPr', 'sectPr', 'tblPr', 'tblGrid', 'trPr', 'tcPr', 'pBdr', 'tblBorders', 'tcBorders'}


def _format(node):
    """Return a new layout element. Never copy source text, generic attributes or relationships."""
    tag = etree.QName(node).localname
    if node.tag != _w(tag):
        return None
    dest = etree.Element(node.tag)
    if tag in _GROUPS:
        for child in node:
            if isinstance(child.tag, str):
                clean = _format(child)
                if clean is not None:
                    dest.append(clean)
        return dest if len(dest) else None
    if tag not in _FORMAT:
        return None
    for name, pattern in _FORMAT[tag].items():
        value = node.get(_w(name))
        if value is not None and re.fullmatch(pattern, value):
            dest.set(_w(name), value)
    return dest if dest.attrib or tag in _FLAGS.split() or tag == 'vMerge' else None


def _copy_format(target, tag, sources):
    values = {}
    for source in sources:
        if source is None:
            continue
        props = source.find(_w(tag))
        if props is not None:
            clean = _format(props)
            if clean is not None:
                for prop in clean:
                    earlier = values.get(prop.tag)
                    if earlier is not None and prop.attrib and not len(prop):
                        merged = dict(earlier.attrib)
                        merged.update(prop.attrib)
                        prop.attrib.update(merged)
                    values[prop.tag] = prop
    if values:
        etree.SubElement(target, _w(tag)).extend(values.values())


def _styles_for(styles, node, path, default=None):
    ref = node.find(path)
    style_id = ref.get(_w('val')) if ref is not None else default
    chain, seen = [], set()
    while style_id in styles and style_id not in seen:
        seen.add(style_id)
        style = styles[style_id]
        chain.append(style)
        base = style.find(_w('basedOn'))
        style_id = base.get(_w('val')) if base is not None else None
    return chain[::-1]


def _put_text(run, value, breaks=None):
    for part in re.split(r'([\t\n])', value):
        if part == '\n' or part == '\t':
            element = etree.SubElement(run, _w('br' if part == '\n' else 'tab'))
            if part == '\n' and breaks is not None:
                kind = next(breaks, None)
                if kind in {'page', 'column'}:
                    element.set(_w('type'), kind)
        elif part:
            node = etree.SubElement(run, _w('t'))
            node.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            node.text = part


def _paragraph(source, parent, styles, defaults):
    dest = etree.SubElement(parent, _w('p'))
    style = _styles_for(styles, source, _w('pPr') + '/' + _w('pStyle'), 'Normal')
    _copy_format(dest, 'pPr', [defaults[0], *style, source])
    runs, offsets, words, breaks = [], [], [], []
    for run in source.findall(_w('r')):
        text = ''.join((n.text or '') if n.tag == _w('t') else '\t' if n.tag == _w('tab') else '\n'
                       for n in run if n.tag in {_w('t'), _w('tab'), _w('br'), _w('cr')})
        if not text:
            continue
        out = etree.SubElement(dest, _w('r'))
        char_styles = _styles_for(styles, run, _w('rPr') + '/' + _w('rStyle'))
        _copy_format(out, 'rPr', [defaults[1], *style, *char_styles, run])
        runs.append(out)
        offsets.append((offsets[-1] if offsets else 0) + len(text))
        words.append(text)
        breaks.extend(n.get(_w('type')) for n in run if n.tag in {_w('br'), _w('cr')})
    if not runs:
        runs.append(etree.SubElement(dest, _w('r')))
    text = ''.join(words)
    if not text.strip():
        for kind in breaks:
            if kind in {'page', 'column'}:
                etree.SubElement(runs[0], _w('br')).set(_w('type'), kind)
    return (text, runs, offsets, breaks)


def _fill(slot, reviewed):
    original, runs, ends, break_types = slot
    breaks = iter(break_types)
    if not reviewed:
        return
    if len(runs) == 1 or max(len(original), len(reviewed)) > 8192 and original != reviewed:
        _put_text(runs[0], reviewed, breaks)
        return
    edits = [('equal', 0, len(original), 0, len(reviewed))] if original == reviewed else (
        SequenceMatcher(None, original, reviewed).get_opcodes())
    for op, a, b, c, d in edits:
        index = min(bisect_right(ends, a), len(runs) - 1)
        if op != 'equal':
            _put_text(runs[index], reviewed[c:d], breaks)
            continue
        while a < b:
            size = min(ends[index], b) - a
            _put_text(runs[index], reviewed[c:c + size], breaks)
            a += size
            c += size
            index += 1


def _body():
    root = etree.Element(_w('document'), nsmap={'w': W})
    return root, etree.SubElement(root, _w('body'))


def _resolve_fonts(theme, roots):
    drawing = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
    fonts = {}
    for family in ('major', 'minor'):
        group = theme.find('.//' + drawing + family + 'Font')
        if group is None:
            continue
        for script, channel in [('latin', 'HAnsi'), ('latin', 'Ascii'), ('ea', 'EastAsia'), ('cs', 'Bidi')]:
            node = group.find(drawing + script)
            if node is not None and re.fullmatch(_FONT, node.get('typeface', '')):
                fonts[family + channel] = node.get('typeface')
    for root in roots:
        if root is None:
            continue
        for prop in root.iter(_w('rFonts')):
            for channel in ('ascii', 'hAnsi', 'eastAsia', 'cs'):
                name = fonts.get(prop.get(_w('cstheme' if channel == 'cs' else channel + 'Theme')))
                if name:
                    prop.set(_w(channel), name)


def _layout(source, original, reviewed):
    try:
        with ZipFile(source) as archive:
            from reader import available_memory
            names = ['word/document.xml'] + [n for n in ('word/styles.xml', 'word/theme/theme1.xml') if n in archive.namelist()]
            if sum(archive.getinfo(n).file_size for n in names) > available_memory() // 8:
                return None
            body = _xml(archive.read(names[0])).find(_w('body'))
            style_root = _xml(archive.read('word/styles.xml')) if 'word/styles.xml' in names else None
            styles = {s.get(_w('styleId')): s for s in style_root.findall(_w('style'))} if style_root is not None else {}
            defaults = [style_root.find(_w('docDefaults') + '/' + _w(tag)) if style_root is not None else None
                        for tag in ('pPrDefault', 'rPrDefault')]
            if 'word/theme/theme1.xml' in names:
                _resolve_fonts(_xml(archive.read('word/theme/theme1.xml')), (body, style_root))
    except (KeyError, BadZipFile, etree.XMLSyntaxError, ValueError):
        return None
    if body is None:
        return None
    root, dest = _body()
    blocks = []
    continuations = []
    for elem in body:
        if elem.tag == _w('p'):
            slot = _paragraph(elem, dest, styles, defaults)
            if slot[0].strip():
                blocks.append([slot])
        elif elem.tag == _w('sectPr'):
            section = _format(elem)
            if section is not None:
                dest.append(section)
        elif elem.tag == _w('tbl'):
            if any(True for _ in elem.iterdescendants(_w('tbl'))):
                return None
            table = etree.SubElement(dest, _w('tbl'))
            style = _styles_for(styles, elem, _w('tblPr') + '/' + _w('tblStyle'))
            _copy_format(table, 'tblPr', [*style, elem])
            grid = elem.find(_w('tblGrid'))
            if grid is not None:
                clean = _format(grid)
                if clean is not None:
                    table.append(clean)
            for row in elem.findall(_w('tr')):
                new_row = etree.SubElement(table, _w('tr'))
                _copy_format(new_row, 'trPr', [row])
                slots = []
                for cell in row.findall(_w('tc')):
                    if slots:
                        slots.append('\t')
                    new_cell = etree.SubElement(new_row, _w('tc'))
                    _copy_format(new_cell, 'tcPr', [cell])
                    merge = new_cell.find(_w('tcPr') + '/' + _w('vMerge'))
                    if merge is not None and merge.get(_w('val')) != 'restart':
                        continuations.append(new_cell)
                    paragraphs = [_paragraph(p, new_cell, styles, defaults) for p in cell.findall(_w('p'))]
                    visible = [slot for slot in paragraphs if slot[0].strip()]
                    if not visible and not paragraphs:
                        return None
                    for i, slot in enumerate(visible or [('', paragraphs[0][1], [], [])]):
                        if i:
                            slots.append('\n')
                        slots.append(slot)
                if any(isinstance(s, tuple) and s[0].strip() for s in slots):
                    blocks.append(slots)
    # In an aligned document, original slots and row separators reproduce the exact review input.
    items = []
    for block in blocks:
        if items:
            items.append('\n')
        items.extend(block)
    if not items or ''.join(s if isinstance(s, str) else s[0] for s in items) != original:
        return None
    segments = iter(re.split(r'([\n\t])', reviewed))
    pending = next(segments)
    for item in items:
        if isinstance(item, str):
            if next(segments, None) != item:
                return None
            pending = next(segments)
        else:
            parts = [pending]
            for sep in re.findall(r'[\n\t]', item[0]):
                if next(segments, None) != sep:
                    return None
                parts.extend((sep, next(segments)))
            _fill(item, ''.join(parts))
    # A vertical merge displays only its starting cell. Never leave an edit in a hidden row.
    if any(node.text.strip() for cell in continuations for node in cell.iter(_w('t'))):
        return None
    return root if next(segments, None) is None else None


def write_reviewed_word(source: Path, original_text: str, reviewed_text: str, destination: Path) -> str:
    source, destination = Path(source), Path(destination)
    if source.resolve() == destination.resolve() or destination.exists() and destination.samefile(source):
        raise ValueError('请将脱敏副本写入新文件。')
    approved = reviewed_text.replace('\r\n', '\n').replace('\r', '\n')
    root = _layout(source, original_text, approved) if source.suffix.lower() in {'.docx', '.doc'} else None
    mode = 'layout' if root is not None else 'reflow'
    if root is None:
        root, body = _body()
        for line in approved.split('\n'):
            _put_text(etree.SubElement(etree.SubElement(body, _w('p')), _w('r')), line)
    # Only the new document and two fixed package descriptors enter the exported file.
    package = BytesIO()
    with ZipFile(package, 'w', ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml', f'<Types xmlns="{CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        archive.writestr('_rels/.rels', f'<Relationships xmlns="{R}"><Relationship Id="rId1" Type="{OFFICE_REL}officeDocument" Target="word/document.xml"/></Relationships>')
        archive.writestr('word/document.xml', _bytes(root))
    destination.write_bytes(package.getvalue())
    return mode
