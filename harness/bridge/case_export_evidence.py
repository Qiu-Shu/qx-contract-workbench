import re
from urllib.parse import parse_qs, urlsplit

NOTE_KINDS = {
    'fact':'事实记录', 'timeline':'时间线', 'consultation':'接待记录', 'client_reply':'客户回复',
    'internal_note':'内部笔记', 'todo':'待办', 'manual':'手工记忆', 'inference':'分析推断',
    'stance':'当事人立场', 'review':'审查意见', 'contract_review':'合同审查意见',
    'employment_review':'劳动用工审查', 'evidence_analysis':'证据分析',
    'legal_research_issue_memo':'法律检索争点备忘录', 'corporate_record_draft':'公司事项原文台账',
    'compliance_work':'合规事项原文台账', 'ip_register':'知识产权原文台账',
}
SOURCE_KINDS = {
    'oral':'当事人口述', 'material':'案件材料', 'material_statement':'材料陈述',
    'manual':'手工记录', 'inference':'分析推断', 'unknown':'来源待核对', 'pending':'来源待核对',
}
MATCH_STATUS = {'matched':'已匹配', 'unmatched':'未匹配', 'ambiguous':'有多处匹配', 'unverified':'待核对'}


_REFERENCE = r'(?:LAW:[a-f0-9]{64}|CASE:[a-f0-9]{64}|KB:[a-f0-9-]{36}:\d+:[a-f0-9]{12}(?::[a-f0-9]{16})?)'
_LOCATION = r'(?:word/document\.xml:[^\s`|]+?|(?:page|image|text):\d+(?::native)?):chars:\d+-\d+'
_URL = r'(?:https?://|/api/qx-knowledge/)[^\s<>`"\]\)。，、；！？]+'
_DISPLAY_RE = re.compile(
    r'\[(?P<link_label>[^\]\n]+)\]\((?P<link_url>'+_URL+r')\)'
    r'|(?P<url>'+_URL+r')|(?P<code>`+[^`\n]*`+)'
    r'|(?P<location>'+_LOCATION+r')'
    r'|(?<![A-Za-z0-9_:])(?P<reference>'+_REFERENCE+r')(?![A-Za-z0-9_:])')
_KIND = {'LAW':'法规出处待核对', 'CASE':'案例出处待核对', 'KB':'资料出处待核对'}


def _local_evidence(url):
    try:
        parts=urlsplit(url.replace('\\&','&').replace('&amp;','&'))
        if parts.netloc and parts.hostname not in {'127.0.0.1','localhost','::1'}:
            return None
        if parts.path not in {'/api/qx-knowledge/answer-evidence','/api/qx-knowledge/citation'}:
            return None
        refs=parse_qs(parts.query).get('reference',[])
        return refs[0] if len(refs)==1 and re.fullmatch(_REFERENCE,refs[0]) else ''
    except ValueError:
        return None


def citation_text(text, labels=None):
    """Format visible exported prose. Keep code examples, URLs and stored receipts intact."""
    if not any(prefix+':' in text for prefix in _KIND) and '/api/qx-knowledge/' not in text and ':chars:' not in text:
        return text
    from material_scan import location_label
    def label(reference):
        return (labels or {}).get(reference) or _KIND[reference.split(':',1)[0]]
    def replace(match):
        if match['location']:
            return location_label({'location':match[0]}) or match[0]
        if match['reference']:
            return label(match['reference'])
        if match['link_label']:
            original=match['link_label']
            shown=original.strip('*_`')
            internal=_local_evidence(match['link_url'])
            if internal is not None:
                if re.fullmatch(_REFERENCE,shown):
                    return label(shown) if shown==internal else _KIND[shown.split(':',1)[0]]
                if shown==match['link_url']:
                    return label(internal) if internal else '资料出处待核对'
                return re.sub(_REFERENCE,lambda item:label(item[0]),original)
            if re.fullmatch(_REFERENCE,shown):
                return f"[{_KIND[shown.split(':',1)[0]]}]({match['link_url']})"
        if match['url']:
            internal=_local_evidence(match['url'])
            if internal is not None:
                return label(internal) if internal else '资料出处待核对'
        if match['code'] and not match[0].startswith('``'):
            prefix=match.string[:match.start()].rstrip()
            raw=match[0][1:-1]
            if not re.search(r'示例|举例|例如|样例|示范|\b(?:example|sample)\b',prefix,re.I):
                if ':chars:' in raw:
                    return location_label({'location':raw}) or match[0]
                if re.fullmatch(_REFERENCE,raw) and prefix.endswith(('。','！','？','”','」','依据：','来源：','引用：')):
                    return label(raw)
        return match[0]
    lines=[]
    fence=''
    for line in text.splitlines(keepends=True):
        marker=re.match(r'^ {0,3}(?:> ?)*(`{3,}|~{3,})',line)
        if fence:
            if marker and marker[1].startswith(fence) and not line[marker.end():].strip():fence=''
        elif marker:
            fence=marker[1]
        elif not line.startswith(('    ','\t')):
            line=_DISPLAY_RE.sub(replace,line)
        lines.append(line)
    return ''.join(lines)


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
    return proof.get('labels',{}) if proof.get('project')==case_id else {}
