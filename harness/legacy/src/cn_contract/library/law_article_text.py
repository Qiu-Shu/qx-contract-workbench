"""Find the boundary between a provision and the next section's heading in its source range."""
import re
import unicodedata


_NUMBER = r'[〇○零一二三四五六七八九十百千两0-9]'
_SECTION = re.compile(r'^第\s*' + _NUMBER + r'(?:\s*' + _NUMBER + r')*\s*(?:分编|编|篇|章|节)(.*)$')
_ARTICLE = re.compile(r'^第\s*' + _NUMBER + r'(?:\s*' + _NUMBER + r')*\s*条')
_LAYOUT = re.compile(r'^[\s+|:=*~_#—―–\-\\]*$|^[-—\s]+\d{1,4}[-—\s]+$')
_NOISE = dict.fromkeys(map(ord, '\u200b\u200c\u200d\u2060\ufeff'))
_PUA = re.compile(r'[\ue000-\uf8ff]')
_PROSE = re.compile(r'[。；;：:！？!?“”《》]|应当|不得|依照|按照|自.+起施行')
_REFERENCE = re.compile(r'^(?:所称|所指|所列|所规定|中的|中规定|规定的|规定办理|第.{1,10}[条款])')
_INLINE = re.compile(r'(?<=。)[ \t\u3000]*(?=第\s*' + _NUMBER + r')')
_MARKED_TEXT = re.compile(r'\[([^\[\]]{1,160})\](?:\{[.#][^{}]{1,120}\}|\((?:https?://|#)[^)\s]+\))')
_LIST_HEADING = re.compile(r'^(\d{1,2})\.\s+([\u3400-\u9fff][\u3400-\u9fff、,，() ]{1,44})$')
_CHAPTER_NAME = re.compile(r'^第(' + _NUMBER + r'+)(?:分编|编|篇|章|节)(.+)$')


def _line(source):
    cleaned = _PUA.sub('', unicodedata.normalize('NFKC', source).translate(_NOISE)).strip()
    if cleaned.startswith('<!--') and re.fullmatch(r'<!--\s*-->', cleaned):
        return '', False
    if '[' in cleaned:
        cleaned = _MARKED_TEXT.sub(r'\1', cleaned)
    value = cleaned.strip(' \t|>*_\\').strip()
    markdown = value.startswith('#')
    value = value.lstrip('#').strip(' \t*_').strip()
    return value, markdown


def _heading(value, markdown):
    if len(value) > 120 or '|' in value:
        return False
    numbered = _SECTION.match(value)
    if numbered:
        title = numbered[1].strip()
        if re.fullmatch(r'[\u3400-\u9fff]{1,15}应当履行的责任', title):
            return True
        return not _PROSE.search(title) and not _REFERENCE.match(title)
    if _PROSE.search(value):
        return False
    compact = ''.join(value.split())
    if compact in ('附则','总则','法律责任'):
        return True
    # A Markdown heading alone is insufficient: some source converters mark
    # every line of the operative text with '#'.
    title = re.sub(r'\([\u3400-\u9fff]\)', '', value)
    return (markdown and 1 < len(compact) <= 30 and re.search(r'[\u3400-\u9fff]', compact)
            and not _ARTICLE.match(value) and not re.search(r'[,，()]', title))


def _chapter_label(value):
    from .law_sections import article_number

    bare = _LIST_HEADING.fullmatch(value)
    if bare:
        return int(bare[1]), ''.join(bare[2].split())
    numbered = _CHAPTER_NAME.fullmatch(''.join(value.split()))
    if numbered:
        number = numbered[1].replace('○', '〇')
        if number.isascii() or not re.search('[0-9]', number):
            return article_number(number), numbered[2]
    return None


def _confirmed_list_heading(original, start, pos, match):
    label = (int(match[1]), ''.join(match[2].split()))
    prefix = original[:min(start, 12000)]
    contents = re.search(r'目\s*录', prefix)
    if contents:
        for line in prefix[contents.end():].splitlines():
            value, _ = _line(line)
            if _ARTICLE.match(value):
                break
            if _chapter_label(value) == label:
                return True

    # Some editions render chapters as an ordered list and omit the contents
    # page. Require chapter one and another neighboring chapter; the caller has
    # verified that the next fragment after the candidate starts a provision.
    neighbors = []
    previous = previous_pos = None
    offset = 0
    for line in original.splitlines(keepends=True):
        value, _ = _line(line)
        if value and not _LAYOUT.fullmatch(value):
            first_article = previous == (1, '总则') and re.match(r'^(?:1\.\s|第一)', value)
            if previous and (_ARTICLE.match(value) or previous_pos == pos or first_article):
                neighbors.append((previous_pos, previous))
            previous, previous_pos = _chapter_label(value), offset
        offset += len(line)
    if neighbors and neighbors[0][1] == (1, '总则'):
        for i, entry in enumerate(neighbors):
            if entry == (pos, label):
                return ((i > 0 and neighbors[i-1][1][0] == label[0] - 1)
                        or (i + 1 < len(neighbors) and neighbors[i+1][1][0] == label[0] + 1)
                        or (i == len(neighbors) - 1 and i >= 2 and label[1] == '附则'))
    return False


def chapter_suffix_start(original, start, end):
    """Return a source offset only for headings at the very end of this article."""
    lines = original[start:end].splitlines(keepends=True)
    pos = end
    cut = None
    wrapped = 0
    markdown_heading = False
    for line in reversed(lines):
        pos -= len(line)
        value, markdown = _line(line)
        if not value or _LAYOUT.fullmatch(value):
            continue
        listed = _LIST_HEADING.fullmatch(value)
        if _heading(value, markdown) or (listed and _confirmed_list_heading(original, start, pos, listed)):
            cut, wrapped = pos, 0
            markdown_heading = markdown
            continue
        if (markdown_heading and markdown and len(value) <= 50 and re.search(r'[,，]', value)
                and not _ARTICLE.match(value) and not _PROSE.search(value)):
            cut = pos
            continue
        if '。' in line and '第' in line:
            for match in _INLINE.finditer(line):
                tail, _ = _line(line[match.end():])
                if _heading(tail, False):
                    cut = pos + match.end()
                    break
        # PDF line wrapping can put the title on a separate line from its number.
        if not _ARTICLE.match(value) and not _PROSE.search(value) and len(value) <= 46 and wrapped < 3:
            wrapped += 1
            markdown_heading = False
            continue
        break
    if cut is None or cut <= start:
        return None
    before = original[start:cut].rstrip().rstrip('*_|> \\')
    if before.endswith((':','：')):
        return None
    return cut


def article_chapter_boundary(original, fragments, fragment):
    """A peer article must follow. Preserve source IDs and the full physical fragment extents."""
    if not fragment.article or fragment.role != 'article_candidate':
        return None
    first = last = fragment.ordinal - 1
    while last+1 < len(fragments):
        peer = fragments[last+1]
        if fragment.ambiguous or peer.article != fragment.article or peer.role != fragment.role:
            break
        last += 1
    if last+1 >= len(fragments) or fragments[last+1].role != 'article_candidate':
        return None
    while first and not fragment.ambiguous:
        peer = fragments[first-1]
        if peer.article != fragment.article or peer.role != fragment.role:
            break
        first -= 1
    return chapter_suffix_start(original, fragments[first].start, fragments[last].end)
