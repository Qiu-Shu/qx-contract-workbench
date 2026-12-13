"""Paired, local-only privacy evaluation. No customer inputs or model calls.

Use the same --fixtures directory before and after a change. Run with the
workbench Python and its reader/OCR environment. Curly braces in the fixed
corpus mark individual fields. 留- is always visible, 深- is private only in
deep mode, and every other field is private in both modes. No custom terms.
"""
import argparse
import csv
from difflib import SequenceMatcher
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
CORPUS = ROOT / 'experiments/candidate-admission/privacy-accuracy.json'
STRESS = CORPUS.with_name('privacy-accuracy-stress.json')
FIELD = re.compile(r'\{([^{}|]+)\|([^{}|]+)\}')
TOKEN = re.compile(r'【脱敏-[^】]+】')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def annotation(template):
    """Return rendered source plus spans before format conversion."""
    text = ''
    offset = 0
    spans = []
    for match in FIELD.finditer(template):
        text += template[offset:match.start()]
        label, value = match.groups()
        spans.append((label, len(text), len(text) + len(value)))
        text += value
        offset = match.end()
    assert spans
    return text + template[offset:], spans


def render(path, text, scan=None):
    rows = [line.split('\t') for line in text.splitlines()]
    if path.suffix == '.docx':
        from docx import Document
        doc = Document()
        if len(rows[0]) > 1:
            table = doc.add_table(rows=len(rows), cols=len(rows[0]))
            for i, row in enumerate(rows):
                for j, value in enumerate(row):
                    table.cell(i, j).text = value
        else:
            for line in text.splitlines():
                doc.add_paragraph(line)
        doc.save(path)
    elif path.suffix == '.xlsx':
        import xlsxwriter
        with xlsxwriter.Workbook(path) as book:
            sheet = book.add_worksheet('合成测试')
            for i, row in enumerate(rows):
                sheet.write_row(i, 0, row)
    elif path.suffix == '.csv':
        with path.open('x', encoding='utf-8', newline='') as stream:
            csv.writer(stream, lineterminator='\n').writerows(rows)
    elif path.suffix in ('.png', '.jpg', '.pdf'):
        from PIL import Image, ImageDraw, ImageFilter, ImageFont
        # Text only, with no hidden OCR layer or official identification layout.
        if scan is not None:
            size, angle, blur = scan
            font = ImageFont.truetype('msyh.ttc', size)
            image = Image.new('L', (950, 340), 225)
            draw = ImageDraw.Draw(image)
            for i, line in enumerate(text.splitlines()):
                draw.text((60, 45+i*60), line, font=font, fill=105)
            image = image.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor=225)
            image.filter(ImageFilter.GaussianBlur(blur)).save(path, quality=55)
            return
        font = ImageFont.truetype('msyh.ttc', 44 if path.suffix == '.png' else 38)
        image = Image.new('RGB', (1500, 100 + len(rows)*78), 'white')
        draw = ImageDraw.Draw(image)
        for i, line in enumerate(text.splitlines()):
            assert draw.textlength(line, font=font) < image.width - 80
            draw.text((40, 35 + i*78), line, font=font, fill='black')
        image.save(path, quality=80, resolution=150)
    else:
        if path.suffix == '.json':
            json.loads(text)
        path.write_text(text, encoding='utf-8', newline='')


def document_set(directory, examples, corpus):
    """Only consume the exact synthetic bytes created by this script."""
    manifest = directory / 'manifest.json'
    if not directory.exists():
        directory.mkdir(parents=True)
        files = {}
        for item in examples:
            path = directory / (item['id'] + '.' + item['format'])
            render(path, annotation(item['source'])[0], item.get('scan'))
            files[path.name] = sha(path)
        manifest.write_text(json.dumps({'corpus': sha(corpus), 'files': files}, indent=2), encoding='utf-8')
    hashes = json.loads(manifest.read_text(encoding='utf-8'))
    assert hashes['corpus'] == sha(corpus)
    return hashes['files']


def masked_positions(original, safe, replacements):
    """Reverse the actual tokens in order, distinguishing identical occurrences."""
    token_values = {row['token']: row['original'] for row in replacements}
    rebuilt = ''
    positions = set()
    last = 0
    for match in TOKEN.finditer(safe):
        rebuilt += safe[last:match.start()]
        value = token_values[match.group()]
        positions.update(range(len(rebuilt), len(rebuilt) + len(value)))
        rebuilt += value
        last = match.end()
    assert rebuilt + safe[last:] == original, 'Redaction did not round-trip'
    return positions


def normalized(text):
    # Ignore inserted cell separators and OCR whitespace. Compare all other
    # characters exactly after folding fullwidth glyphs, preserving their indices.
    return [(c, i) for i, raw in enumerate(text) for c in unicodedata.normalize('NFKC', raw)
            if not c.isspace()]


def score(template, original, masked, mode):
    expected, spans = annotation(template)
    left = normalized(expected)
    right = normalized(original)
    source = ''.join(c for c, _ in left)
    extracted = ''.join(c for c, _ in right)
    matcher = SequenceMatcher(None, source, extracted, autojunk=False)
    mapped = {a+i: right[b+i][1] for a, b, n in matcher.get_matching_blocks() for i in range(n)}
    results = []
    for label, start, end in spans:
        sensitive = not label.startswith('留-') and (mode == 'deep' or not label.startswith('深-'))
        cells = [j for j, (_, pos) in enumerate(left) if start <= pos < end]
        assert cells
        # Never score an unrecognized field as successfully concealed.
        needle = source[cells[0]:cells[-1]+1]
        positions = [mapped[j] for j in cells if j in mapped]
        aligned = (len(positions) == len(cells)
                   and ''.join(c for c, _ in normalized(original[positions[0]:positions[-1]+1])) == needle)
        if not aligned:
            # OCR may reorder lines. Only use an exact, unique match on both sides.
            # Repeated amounts and account numbers must remain occurrence-specific.
            pos = extracted.find(needle)
            if pos >= 0 and pos == extracted.rfind(needle) and source.find(needle) == source.rfind(needle):
                positions = [p for _, p in right[pos:pos+len(needle)]]
            else:
                positions = []
        flags = [p in masked for p, c in zip(positions, needle) if not sensitive or c.isalnum()]
        if not flags:
            outcome = 'unread'
        elif sensitive:
            outcome = 'hidden' if all(flags) else 'partial' if any(flags) else 'miss'
        else:
            outcome = 'over' if any(flags) else 'kept'
        results.append({'label': label, 'sensitive': sensitive, 'outcome': outcome,
                        'relocated': bool(positions) and not aligned})
    return results


def evaluate(item, path, mode, privacy):
    digest = sha(path)
    with tempfile.TemporaryDirectory(prefix='qx-accuracy-') as tmp:
        vault = str(Path(tmp) / 'vault')
        upload = privacy.prepare_upload(str(path), vault, privacy_mode=mode, review=True)
        if upload['status'] != 'ready':
            raise RuntimeError((item['id'], mode, upload.get('error_code')))
        preview = json.loads(Path(upload['review_path']).read_text(encoding='utf-8'))
        original, safe = preview['original_text'], preview['safe_text']
        assert preview['privacy_mode'] == mode and Path(upload['safe_path']).read_text(encoding='utf-8') == safe
        positions = masked_positions(original, safe, preview['replacements'])
        fields = score(item['source'], original, positions, mode)
        final = privacy.finalize_review(vault, preview['document_id'], preview['review_token'], safe)
        assert final['status'] == 'ready' and Path(final['safe_path']).read_text(encoding='utf-8') == safe
        assert sha(path) == digest
        return {'id': item['id'], 'group': item['group'], 'split': item['split'], 'mode': mode,
                'sha256': digest, 'text_sha256': hashlib.sha256(original.encode()).hexdigest(),
                'fields': fields, 'masked': TOKEN.sub('□', safe)}


def totals(rows):
    fields = [field for row in rows for field in row['fields']]
    counts = {k: sum(f['outcome'] == k for f in fields)
              for k in ('hidden', 'partial', 'miss', 'kept', 'over')}
    counts['unread_sensitive'] = sum(f['sensitive'] and f['outcome'] == 'unread' for f in fields)
    counts['unread_keep'] = sum(not f['sensitive'] and f['outcome'] == 'unread' for f in fields)
    counts['sensitive'] = counts['hidden'] + counts['miss'] + counts['partial']
    counts['keep'] = counts['kept'] + counts['over']
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fixtures', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--split', choices=['dev', 'check', 'all', 'stress'], default='all',
                        help='all runs the fixed dev + check corpus. Use stress with a separate fixtures directory.')
    parser.add_argument('--group', help='Only this category')
    args = parser.parse_args()
    sys.path.insert(0, str(ROOT / 'bridge'))
    import privacy
    corpus = STRESS if args.split == 'stress' else CORPUS
    examples = json.loads(corpus.read_text(encoding='utf-8'))
    hashes = document_set(args.fixtures, examples, corpus)
    data = []
    for item in examples:
        if args.split != 'all' and item['split'] != args.split or args.group and item['group'] != args.group:
            continue
        path = args.fixtures / (item['id'] + '.' + item['format'])
        assert sha(path) == hashes[path.name]
        for mode in ('standard', 'deep'):
            data.append(evaluate(item, path.resolve(), mode, privacy))
        print(item['id'], 'OK', flush=True)
    assert data
    summary = {mode: totals([r for r in data if r['mode'] == mode]) for mode in ('standard', 'deep')}
    result = {'corpus_sha256': sha(corpus), 'script_sha256': sha(Path(__file__)),
              'privacy_sha256': sha(Path(privacy.__file__)), 'summary': summary, 'results': data}
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(summary)


if __name__ == '__main__':
    main()
