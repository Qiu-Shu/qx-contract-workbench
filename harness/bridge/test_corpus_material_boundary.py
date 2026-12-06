from uuid import uuid4

import pytest

from knowledge import KnowledgeStore
from store import MaterialStore


def test_document_tools_cannot_open_private_kb_or_law_assets(tmp_path):
    outer = MaterialStore(tmp_path)
    kb = KnowledgeStore(tmp_path, project='fixture-case')
    identifier = str(uuid4())
    doc = kb.store.root / 'documents' / identifier / 'reference.txt'
    doc.parent.mkdir(parents=True)
    doc.write_text('合成资料', encoding='utf-8')
    assert kb.register(identifier, doc.name, '案例资料')['id'] == identifier
    hidden = tmp_path / '.qx-law-library' / 'origin.json'
    hidden.parent.mkdir()
    hidden.write_text('{}', encoding='utf-8')
    for path in (doc, hidden):
        with pytest.raises(ValueError):
            outer.register(path)
    assert outer.list()['materials'] == []

