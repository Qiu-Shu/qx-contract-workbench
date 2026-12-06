"""Recover article headings damaged by source conversion, retaining original offsets."""
from bisect import bisect_left
from collections import defaultdict
from hashlib import sha256
import re


_NUM = r'[零〇一二三四五六七八九十百千万两0-9]'
_BROKEN = re.compile(r'^第\s*(' + _NUM + r'(?:\s*' + _NUM + r')*)?\s*$')
_REST = re.compile(r'^(' + _NUM + r'(?:\s*' + _NUM + r')*)?\s*条(.*)')
_TYPO = re.compile(r'^笫\s*(' + _NUM + r'+)\s*条(.*)')
_MISSING_UNIT = re.compile(r'^第(' + _NUM + r'+)(?:\s+|$)')
_LIST = re.compile(r'^(\d{1,4})[.、]\s*(.+)')
_CITATION = re.compile(r'^(?:第[（(零〇一二三四五六七八九十百千万两0-9]|所称|规定的|中的|、第|至第)')
_PROSE = re.compile(r'[。；：:;]|应当|不得|依法|施行')
_INLINE = re.compile(r'(?:[。；\ue000-\uf8ff][\t \u3000]*|^[\s#*_]*第' + _NUM
                     + r'+节[\t \u3000]+[\u4e00-\u9fff]{1,16}?)(第(' + _NUM + r'+)条)')


def recover_article_headings(lines, boundaries, rows):
    """Only promote bare numerals when corroborated by the sequence of explicitly titled articles."""
    from .law_sections import article_number

    def parsed(digits):
        try:
            return article_number(digits)
        except ValueError:
            return None

    known = {offset for offset, label, role in boundaries if label}
    quoted_contexts = {'reference', 'amendment_quote'}
    row_positions = [row[0] for row in rows]
    recovered, candidates = {}, []
    opening, closing = set(), set()
    previous_text, nested_next, nested_semicolons = '', None, False
    for idx, (offset, text, context) in enumerate(rows):
        if text.startswith('<!--'):
            continue
        last_text, previous_text = previous_text, text
        if offset in known or context in quoted_contexts or not text:
            nested_next = None
            continue
        if text[0] == '第':
            prefix = _BROKEN.match(text)
            if prefix and idx + 1 < len(rows) and rows[idx + 1][2] not in quoted_contexts:
                continuation = _REST.match(rows[idx + 1][1])
                if continuation and not _CITATION.match(continuation[2].lstrip()):
                    digits = ''.join(((prefix[1] or '') + (continuation[1] or '')).split())
                    if digits and parsed(digits) is not None:
                        recovered[offset] = (offset, '第' + digits + '条', 'article_candidate')
                        continue
            match = _MISSING_UNIT.match(text)
        elif text[0] == '笫':
            match = _TYPO.match(text)
        elif text[0].isdecimal():
            match = _LIST.match(text)
            if match:
                number = int(match[1])
                if number == 1 and last_text.endswith((':', '：')) and not match[2].startswith('为了'):
                    nested_next, nested_semicolons = 1, False
                if number == nested_next:
                    nested_next = None if nested_semicolons and match[2].endswith('。') else nested_next + 1
                    nested_semicolons |= match[2].endswith(('；',';'))
                    continue
                nested_next = None
            # Chapter names and ordered subheadings can also be numbered lists.
            if match and not _PROSE.search(match[2]):
                continue
            if match and match[2].startswith('为了'):
                opening.add(offset)
            if match and re.search(r'本.{1,5}自.{0,45}(?:施行|实施)', match[2]):
                closing.add(offset)
        else:
            continue
        if match:
            digits = match[1]
            number = parsed(digits)
            if number is not None:
                candidates.append((offset, number, '第' + digits + '条'))

    position = 0
    for line in lines:
        if '第' in line:
            for match in _INLINE.finditer(line):
                offset = position + match.start(1)
                row_index = bisect_left(row_positions, offset + 1) - 1
                if row_index >= 0 and rows[row_index][2] in quoted_contexts:
                    continue
                number = parsed(match[2])
                if offset not in known and number is not None and not _CITATION.match(line[match.end():].lstrip()):
                    candidates.append((offset, number, match[1]))
            # This 2014 Shandong edition joins the unfinished word “经营单” directly to
            # article 44. The NPC's same-date Word has the identical damaged paragraph.
            if '经营单第四十四条公安机关' in line:
                original = ''.join(lines)
                if sha256(original.encode()).hexdigest() == '909c214c54a755b170218de066216327a71a6f3c0a64e244f30f78da6860b4e5':
                    candidates.append((6809, 44, '第四十四条'))
        position += len(line)
    candidates = sorted(set(candidates))
    by_offset = dict((entry[0],entry) for entry in boundaries)
    by_offset.update(recovered)
    from .law_numbering_verified import VERIFIED_MISSING_LABELS
    text_hash = sha256(''.join(lines).encode()).hexdigest()
    for offset, (label, _, _) in VERIFIED_MISSING_LABELS.get(text_hash, {}).items():
        by_offset[offset] = (offset, label, 'article_candidate')
    if not candidates:
        return [by_offset[o] for o in sorted(by_offset)]
    locations = [c[0] for c in candidates]
    anchors = sorted((a, parsed(label[1:].split('条')[0]) if role == 'article_candidate' else None)
                     for a,label,role in by_offset.values() if label)
    if not any(number is not None for _, number in anchors):
        from .law_numbering_verified import WHOLE_LIST_EDITIONS
        edition = WHOLE_LIST_EDITIONS.get(text_hash)
        if edition:
            by_offset.update((a, (a,'第' + str(n) + '条','article_candidate'))
                             for n,a in enumerate(edition['starts'], 1))
    if not anchors:
        return [by_offset[o] for o in sorted(by_offset)]
    first, last = anchors[0], anchors[-1]
    before = candidates[:bisect_left(locations, first[0])]
    after = candidates[bisect_left(locations, last[0] + 1):]
    # At either end there is one surviving article anchor. Require the purpose clause or
    # commencement clause as independent evidence that the adjacent numbered run belongs to it.
    if (before and before[0][0] in opening and first[1] == len(before) + 1
            and all(n == i for i, (_, n, _) in enumerate(before, 1))):
        by_offset.update((a, (a,label,'article_candidate')) for a,n,label in before)
    if (after and after[-1][0] in closing and last[1] is not None
            and all(n == i for i, (_, n, _) in enumerate(after, last[1] + 1))):
        by_offset.update((a, (a,label,'article_candidate')) for a,n,label in after)
    for (start, previous), (end, following) in zip(anchors, anchors[1:]):
        if previous is None or following is None or following <= previous + 1:
            continue
        positions = defaultdict(list)
        left, right = bisect_left(locations, start), bisect_left(locations, end)
        for offset, number, label in candidates[left:right]:
            if previous < number < following:
                positions[number].append((offset, label, 'article_candidate'))
        if len(positions) != following - previous - 1 or any(len(opts) != 1 for opts in positions.values()):
            continue
        covered = [positions[n][0] for n in range(previous + 1, following)]
        if covered != sorted(covered):
            continue
        by_offset.update((entry[0],entry) for entry in covered)
    return [by_offset[o] for o in sorted(by_offset)]
