"""Locate visible HTML text in its source block without splitting inline formatting."""
import re

from lxml import html


_BLOCK = set('address article aside blockquote body caption dd details dialog div dl dt fieldset '
             'figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p '
             'pre section summary table tbody td tfoot th thead tr ul'.split())
_HIDDEN = {'head', 'script', 'style', 'template', 'noscript'}
_HIDDEN_STYLE = re.compile(r'(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)', re.I)
_HTML_SPACE = re.compile(r'[ \t\r\n\f]+')


def html_paragraphs(source):
    if not source.strip():
        return
    parser = html.HTMLParser(encoding='utf-8', no_network=True, remove_comments=True)
    try:
        document = html.document_fromstring(source.replace('\r\n', '\n').replace('\r', '\n').encode('utf-8'), parser=parser)
    except html.etree.ParserError:  # A saved page can contain only a declaration or comment.
        return
    tree = document.getroottree()
    rows = {row: i for i, row in enumerate(document.iter('tr'), 1)}

    def xpath(element):
        path = tree.getpath(element)
        if rows:
            row = element if element.tag == 'tr' else next(element.iterancestors('tr'), None)
            if row is not None:
                # Browsers insert an implicit tbody. Anchor below the same source row in either DOM.
                return f'(//tr)[{rows[row]}]' + path[len(tree.getpath(row)):]
        return path

    def block(node, preformatted=False):
        parts = []
        run = 0

        def flush():
            nonlocal run
            text = ''.join(parts)
            parts.clear()
            if not preformatted:
                text = _HTML_SPACE.sub(' ', text).strip(' ')
            if text.strip():
                run += 1
                yield f'{xpath(node)}:run[{run}]', text

        def collect(element):
            if element.text:
                parts.append(element.text)
            for child in element:
                if (not isinstance(child.tag, str) or child.tag in _HIDDEN or 'hidden' in child.attrib
                        or _HIDDEN_STYLE.search(child.get('style', ''))):
                    pass
                elif child.tag == 'br':
                    yield from flush()
                elif child.tag in _BLOCK:
                    yield from flush()
                    yield from block(child, preformatted or child.tag == 'pre')
                else:
                    yield from collect(child)
                if child.tail:
                    parts.append(child.tail)

        yield from collect(node)
        yield from flush()

    yield from block(document)
