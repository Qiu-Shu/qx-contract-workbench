"""Resolve hearing judgments only against the exact case paragraphs returned by read_case_material."""
from judge_dossier_inputs import DossierLedger


def resolve_ledger(cases, spec):
    entries = [row for block in spec.blocks if isinstance(block, DossierLedger) for row in block.rows]
    if not entries:
        return [{'judgment': '本案材料引文', 'status': 'pending', 'reason': '此稿未绑定材料读取记录，涉及本案材料的判断待核。'}]

    ledger = []
    live_versions = {}
    with cases.db() as db:
        db.execute('BEGIN')
        for entry in entries:
            row = {'judgment': entry.judgment, 'status': 'pending', 'reason': entry.reason}
            ledger.append(row)
            if entry.kind != 'material':
                row['status'] = entry.kind
                continue
            source = db.execute(
                'SELECT l.*, r.ordinal, r.page, r.location, r.text, r.revision_mode FROM legal_read_sources r '
                'JOIN legal_material_links l USING(link_id) '
                'WHERE l.case_id=? AND r.read_id=? AND l.version=(SELECT max(version) FROM legal_material_links '
                'WHERE case_id=l.case_id AND path=l.path)', (spec.case_id, entry.read_id)).fetchone()
            if source is None:
                row['reason'] = '缺少本案当前材料版本的读取记录。'
                continue
            if not entry.quote.strip() or entry.quote not in source['text']:
                row['reason'] = '逐字引文与已读取的原文片段不符。'
                continue
            key = source['link_id']
            if key not in live_versions:
                status = cases._material_status(source)
                live_versions[key] = not (status['missing'] or status['changed'])
            if not live_versions[key]:
                row['reason'] = '已读取的原件已移动或版本已变化。'
                continue
            row.update(status='material', path=source['path'], sha256=source['sha256'],
                       version=source['version'], chunk=source['ordinal'], location=source['location'],
                       page=source['page'], quote=entry.quote, read_id=entry.read_id)
            if source['revision_mode'] is not None:
                row['revision_mode'] = source['revision_mode']
    return ledger
