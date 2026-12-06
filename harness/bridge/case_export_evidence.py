import re


def selected_notes(page, audience, note_ids, expected_note=None):
    if audience not in {'internal', 'client'}:
        raise ValueError('audience只能为internal或client。')
    notes = page['notes']
    if note_ids is not None:
        by_id = {note['id']: note for note in notes}
        if any(identifier not in by_id for identifier in note_ids):
            raise ValueError('所选笔记不在本案当前记录中，请回读后选择。')
        notes = [by_id[identifier] for identifier in dict.fromkeys(note_ids)]
    if expected_note is not None:
        if not note_ids or len(notes) != 1:
            raise ValueError('所核对的意见须为单条已保存笔记。')
        note = notes[0]
        identity = {key: note[key] for key in ('id', 'kind', 'source', 'citations', 'warnings', 'content_sha256')}
        if identity != expected_note:
            raise ValueError('材料引用或意见正文已变化，请重新读取意见后导出。')
    if audience == 'client':
        if note_ids is not None and any(note['kind'] != 'client_reply' for note in notes):
            raise ValueError('客户版只能导出client_reply，内部底稿不会夹入。')
        if note_ids is None:
            notes = [note for note in notes if note['kind'] == 'client_reply'][-1:]
    if not notes:
        raise ValueError('尚无所选范围的已保存内容，请先保存回复或工作稿。')
    return notes


def needs_evidence(note):
    return re.search(r'(?<![A-Za-z0-9_:])(?:KB|LAW):[A-Za-z0-9_:-]+', note['content']) is not None


def verify_note_proofs(case_id, notes, meta):
    proof=(meta or {}).get('qxExportEvidence',{})
    hashes=proof.get('notes',{}) if proof.get('project')==case_id else {}
    for note in notes:
        if needs_evidence(note) and hashes.get(note['id'])!=note['content_sha256']:
            raise ValueError('导出笔记中有未从本案已保存回答核验的本地引用，或笔记正文已变化。')
