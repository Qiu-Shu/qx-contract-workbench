"""Review explicit delete-as-inapplicable fields against the current PDF's vector marks."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

INSTRUCTION = re.compile(r'(?:刪去|删去|劃去|划去|删除|刪除)\s*不[適适]用')
EMPTY = re.compile(r'^\s*(?:\[\s*\]|□)\s*#?')
CHOICE = re.compile(r'^\s*(?:[（(][\w一二三四五六七八九十]+[）)]\s*)?\*\s*([^/／]{1,96}?)\s*[/／]\s*([^/／]+)$')


def strokes(page, *, excerpt_review=False):
    from ctypes import byref, c_float, c_int, c_uint
    from pypdfium2 import raw
    # A coloured, stroked, single straight segment. Filled underline rectangles,
    # compound drawings (including signatures and tables) have no selection semantics.
    # Only marks laid over the printed page are considered. An earlier background
    # drawing or a form with its own transform cannot establish a visible deletion.
    objects = list(page.get_objects(max_depth=1))
    last_text = max((i for i, obj in enumerate(objects) if obj.type in
                     (raw.FPDF_PAGEOBJ_TEXT, raw.FPDF_PAGEOBJ_FORM)), default=-1)
    for obj in (objects if excerpt_review else objects[last_text+1:]):
        if obj.type != raw.FPDF_PAGEOBJ_PATH:
            continue
        active = c_int()
        if not raw.FPDFPageObj_GetIsActive(obj, byref(active)) or not active.value:
            continue
        clip = raw.FPDFPageObj_GetClipPath(obj)
        if clip and raw.FPDFClipPath_CountPaths(clip) > 0:
            continue
        fill, stroke = c_int(), c_int()
        if not raw.FPDFPath_GetDrawMode(obj, byref(fill), byref(stroke)) or not stroke.value or fill.value:
            continue
        if raw.FPDFPath_CountSegments(obj) != 2:
            continue
        rgba = [c_uint() for _ in range(4)]
        if not raw.FPDFPageObj_GetStrokeColor(obj, *[byref(v) for v in rgba]):
            continue
        red, green, blue, alpha = (v.value for v in rgba)
        if not excerpt_review and (alpha < 150 or max(red, green, blue) - min(red, green, blue) < 45):
            continue
        width = c_float()
        if not raw.FPDFPageObj_GetStrokeWidth(obj, byref(width)) or not excerpt_review and not 0 < width.value <= 5:
            continue
        points = []
        for i, kind in enumerate((raw.FPDF_SEGMENT_MOVETO, raw.FPDF_SEGMENT_LINETO)):
            seg = raw.FPDFPath_GetPathSegment(obj, i)
            if not seg or raw.FPDFPathSegment_GetType(seg) != kind:
                break
            x, y = c_float(), c_float()
            if not raw.FPDFPathSegment_GetPoint(seg, byref(x), byref(y)):
                break
            points.append(obj.get_matrix().on_point(x.value, y.value))
        if len(points) == 2:
            yield sorted(points)


def crossed(box, line):
    (x0, y0), (x1, y1) = line
    left, bottom, right, top = box
    mid = (left + right) / 2
    if right <= left or top-bottom < 2 or not x0 <= mid <= x1 or x1-x0 < 1:
        return False
    y = y0 + (y1-y0) * (mid-x0) / (x1-x0)
    return bottom + .20 * (top-bottom) <= y <= top - .20 * (top-bottom)


def visual_fields(lines, paths, possible_strikes=None):
    texts = [t for t, _ in lines]
    # Additional strokes may veto an interpretation; they never select an option.
    possible_strikes = paths if possible_strikes is None else possible_strikes
    def intact(text, boxes):
        return not any(crossed(box, stroke) for ch, box in zip(text, boxes) if ch.isalnum()
                       for stroke in possible_strikes)
    flat = [p for p in paths if p[1][0]-p[0][0] > 4 and abs(p[1][1]-p[0][1]) <= .035 * (p[1][0]-p[0][0])]
    diagonals = [p for p in paths if abs(p[1][1]-p[0][1]) > 15 and p[1][0]-p[0][0] > 20]
    for i, (text, boxes) in enumerate(lines):
        if not any(INSTRUCTION.search(t) for t in texts[max(i-3, 0):i]):
            continue
        for line in flat:
            hit = {j for j, (ch, box) in enumerate(zip(text, boxes)) if ch.isalnum() and crossed(box, line)}
            if not hit:
                continue
            choice = CHOICE.match(text)
            if choice:
                for drop, keep in [(1, 2), (2, 1)]:
                    chars = {j for j in range(*choice.span(drop)) if text[j].isalnum()}
                    # The entire alternative must be crossed, the other untouched.
                    start, end = choice.span(keep)
                    if not chars or chars != hit or not intact(text[start:end], boxes[start:end]):
                        continue
                    kept = choice[keep].strip()
                    last = i
                    if re.search(r'[-—–：:]$', kept):
                        if (i+1 >= len(lines) or not re.fullmatch(r'[^*/／#]{2,150}[。.]', texts[i+1])
                                or not intact(*lines[i+1])):
                            continue
                        last += 1
                    record = dict(kind='struck_alternative', anchor=i, last=last, dropped=choice[drop].strip(),
                                  retained=kept, stroke=line)
                    if last > i:
                        record['retained_continuation'] = texts[last]
                    yield record
                continue
            # A partial sentence strike by itself does not cancel its entire duty.
            # Require an explicit option (*), a substantially struck list heading
            # and a second stroke cancelling the full block of unchecked choices.
            alnum = sum(c.isalnum() for c in text)
            if i == 0 or not texts[i-1].rstrip().endswith('*') or not re.search(r'[-—–：:]$', text):
                continue
            if len(hit) < .65 * alnum or alnum < 6:
                continue
            end = i+1
            while end < len(lines) and EMPTY.match(texts[end]):
                end += 1
            if end < len(lines) and re.match(r'^\s*(?:\[|[☑☒✓✔])', texts[end]):
                continue
            if end-i < 3:
                continue
            item_boxes = [box for item, bs in lines[i+1:end] for ch, box in zip(item, bs) if ch.isalnum()]
            if not item_boxes:
                continue
            low, high = min(box[1] for box in item_boxes), max(box[3] for box in item_boxes)
            left = min(box[0] for box in item_boxes+boxes if box[2] > box[0])
            right = max(box[2] for box in item_boxes+boxes if box[2] > box[0])
            for diag in diagonals:
                (xa, ya), (xb, yb) = diag
                if min(ya, yb) < low-30 or max(ya, yb) > high+15:
                    continue
                if abs(ya-yb) < .75*(high-low) or min(xb, right)-max(xa, left) < .55*(right-left):
                    continue
                record = dict(kind='struck_unchecked_list', anchor=i, last=end-1, lead=i-1,
                              dropped=text, stroke=line, list_stroke=diag)
                if intact(*lines[i-1]):
                    record['retained_lead'] = texts[i-1]
                yield record
                break


def page_fields(page, *, check_fee_lists=False):
    from contextlib import closing
    from pypdfium2 import raw
    paths = list(strokes(page))
    if (not paths and not check_fee_lists) or page.get_rotation() or raw.FPDFPage_GetAnnotCount(page):
        return []
    with closing(page.get_textpage()) as textpage:
        if textpage.count_chars() > 16000:
            return []
        native = textpage.get_text_bounded()
        from contract_pdf_checklist import checked_fee_lists, INSTRUCTION as CHECK_INSTRUCTION
        check_fee_lists = check_fee_lists and CHECK_INSTRUCTION.search(native)
        if not paths and not check_fee_lists:
            return []
        lines, chars, boxes, first_chars = [], [], [], []
        for i in range(textpage.count_chars()):
            ch = chr(raw.FPDFText_GetUnicode(textpage, i))
            if ch in '\r\n':
                if chars:
                    lines.append((''.join(chars), boxes))
                chars, boxes = [], []
            else:
                if not chars:
                    first_chars.append(i)
                chars.append(ch)
                boxes.append(textpage.get_charbox(i))
        if chars:
            lines.append((''.join(chars), boxes))
        fields = list(visual_fields(lines, paths, list(strokes(page, excerpt_review=True))))
        if check_fee_lists:
            from ctypes import byref, c_int, c_uint
            def visible(n):
                for j,ch in enumerate(lines[n][0],first_chars[n]):
                    if ch.isspace():
                        continue
                    obj=raw.FPDFText_GetTextObject(textpage,j)
                    active=c_int()
                    clip=raw.FPDFPageObj_GetClipPath(obj) if obj else None
                    rgba=[c_uint() for _ in range(4)]
                    if (not obj or raw.FPDFTextObj_GetTextRenderMode(obj) not in (0,2)
                            or not raw.FPDFPageObj_GetIsActive(obj,byref(active)) or not active.value
                            or clip and raw.FPDFClipPath_CountPaths(clip)>0
                            or not raw.FPDFText_GetFillColor(textpage,j,*[byref(v) for v in rgba])
                            or rgba[3].value<200 or min(v.value for v in rgba[:3])>160):
                        return False
                return True
            obstacles=[obj.get_bounds() for obj in page.get_objects(max_depth=1) if obj.type!=raw.FPDF_PAGEOBJ_TEXT]
            fields.extend(checked_fee_lists(lines,obstacles,visible))
    records = []
    for mark in fields:
        first = mark.get('lead', mark['anchor'])
        evidence = [lines[i][0] for i in range(first, mark['last']+1)]
        block = '\r\n'.join(evidence)
        if native.count(block) != 1:
            continue
        start = native.index(block)
        spans = []
        for quote in evidence:
            spans.append(dict(start=start, end=start+len(quote), quote=quote))
            start += len(quote)+2
        mark.update(lines=spans, anchor=mark['anchor']-first)
        mark.pop('last')
        mark.pop('lead', None)
        if 'dropped' in mark:
            mark['search_text'] = simplified(mark['dropped'])
        if 'retained' in mark:
            mark['retained_search'] = simplified(mark['retained'])
        if 'retained_lead' in mark:
            mark['lead_search'] = simplified(mark['retained_lead'])
        records.append(mark)
    return records


def excerpt_blocks(page, selections=None):
    """Spans on which a newly published extract could lose a visible strike or deletion instruction."""
    from contextlib import closing
    from ctypes import byref
    from pypdfium2 import raw
    if page.get_rotation():
        return None
    overlays = []
    for index in range(raw.FPDFPage_GetAnnotCount(page)):
        annotation = raw.FPDFPage_GetAnnot(page,index)
        if not annotation:
            return None
        try:
            rect = raw.FS_RECTF()
            if not raw.FPDFAnnot_GetRect(annotation,byref(rect)):
                return None
            overlays.append((rect.left,rect.bottom,rect.right,rect.top))
        finally:
            raw.FPDFPage_CloseAnnot(annotation)
    paths = list(strokes(page, excerpt_review=True))
    blocked = [(m['lines'][0]['start'],m['lines'][-1]['end']) for m in (page_fields(page) if selections is None else selections)]
    if not paths and not overlays:
        return blocked
    with closing(page.get_textpage()) as textpage:
        if textpage.count_chars() > 16000:
            return None
        native = textpage.get_text_bounded()
        chars, hit, pos = [], False, 0
        for i in range(textpage.count_chars()+1):
            ch = chr(raw.FPDFText_GetUnicode(textpage,i)) if i<textpage.count_chars() else '\n'
            if ch not in '\r\n':
                chars.append(ch)
                if not hit and ch.isalnum():
                    box = textpage.get_charbox(i)
                    hit = (any(crossed(box,line) for line in paths) or any(
                        box[0]<right and box[2]>left and box[1]<top and box[3]>bottom
                        for left,bottom,right,top in overlays))
                continue
            if chars:
                line = ''.join(chars)
                at = native.find(line,pos)
                if at < 0:
                    if hit:
                        return None
                else:
                    pos = at+len(line)
                    if hit:
                        blocked.append((at,pos))
            chars, hit = [], False
    return blocked


def simplified(text):
    # Windows desktop already supplies the Chinese script conversion.
    if os.name == 'nt':
        import ctypes
        output = ctypes.create_unicode_buffer(len(text)*2+1)
        if ctypes.windll.kernel32.LCMapStringEx('zh-CN', 0x02000000, text, len(text),
                                                output, len(output), None, None, 0):
            return output.value
    return text


def attach_pdf_selection(store, result):
    chunks = result.get('chunks', [])
    if result.get('historical_snapshot') or not str(result.get('path', '')).lower().endswith('.pdf'):
        return
    eligible = []
    for chunk in chunks:
        native = re.fullmatch(r'page:(\d+):native:chars:(\d+)-(\d+)', chunk.get('location', ''))
        if native and chunk.get('read_id') and chunk.get('page') == int(native[1]) and INSTRUCTION.search(chunk['text']):
            eligible.append((chunk, int(native[2])))
    if not eligible:
        return
    pages = sorted({c['page'] for c, _ in eligible})
    request = dict(path=str(store.safe(result['path'])), directory=str(store.internal), sha256=result['sha256'], pages=pages)
    try:
        worker = subprocess.run([sys.executable, str(Path(__file__).resolve())], input=json.dumps(request),
                                text=True, encoding='utf-8', capture_output=True, timeout=45, check=True,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        marks = json.loads(worker.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        result['warnings'].append('PDF 划线状态未能从当前原件核实，请对照原页。')
        return
    confirmed = []
    for chunk, offset in eligible:
        for mark in marks[str(chunk['page'])]:
            spans = [{**s, 'start':s['start']-offset, 'end':s['end']-offset} for s in mark['lines']]
            if all(0 <= s['start'] < s['end'] <= len(chunk['text']) and chunk['text'][s['start']:s['end']] == s['quote'] for s in spans):
                confirmed.append({**mark, 'lines':spans, 'chunk':chunk['ordinal'], 'page':chunk['page'], 'read_id':chunk['read_id']})
    result['pdf_selection_review'] = dict(marks=confirmed, checked_pages=pages,
                                          note='仅列能由当前原页笔画、字形和选项共同确认的划线；其余选择需对照版面。')


if __name__ == '__main__':
    from contextlib import closing
    import pypdfium2
    from reader import verified_stream
    request = json.load(sys.stdin)
    result = {}
    with verified_stream(Path(request['path']), request['sha256'], request['directory']) as data, pypdfium2.PdfDocument(data) as pdf:
        for number in request['pages']:
            with closing(pdf[number-1]) as page:
                selections = page_fields(page,check_fee_lists=request.get('include_selections',False))
                if request.get('check_excerpts'):
                    blocks = excerpt_blocks(page,selections)
                    if request.get('include_selections'):
                        from contract_payment_grid import payment_forms
                        result[number] = dict(blocks=blocks,selections=selections,
                                              forms=payment_forms(page) if number in request.get('form_pages',()) else [])
                    else:
                        result[number] = blocks
                else:
                    result[number] = selections
    print(json.dumps(result))

