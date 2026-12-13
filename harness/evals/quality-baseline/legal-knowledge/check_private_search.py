"""Check private material retrieval and denial without recording filenames, titles or original text."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'bridge'))
from knowledge import KnowledgeStore


def benchmark(workspace):
    raw = Path(__file__).with_name('mk-queries.json').read_bytes()
    case = json.loads(raw)
    stores = {name: KnowledgeStore(workspace, project)
              for name, project in [('owner', case['owner']), ('foreign', case['foreign']), ('shared', '*')]}
    report = {'protocol': 'Python KnowledgeStore with explicit owner, foreign and shared scope. No model.',
              'queries_sha256': hashlib.sha256(raw).hexdigest(), 'terms': []}
    for term in case['terms']:
        result = {'term': term, 'samples': []}
        for scope, store in stores.items():
            for iteration in range(3):
                started = time.perf_counter()
                hits = store.search(term, limit=case['limit'])['matches']
                elapsed = round(1000 * (time.perf_counter() - started), 2)
                result['samples'].append({
                    'scope': scope, 'iteration': iteration + 1, 'ms': elapsed,
                    'found': [{'file_sha256': h['sha256'], 'chunk': h['chunk'], 'page': h['page']} for h in hits],
                })
                if scope != 'owner' and hits:
                    raise ValueError('UNAUTHORIZED_PRIVATE_SEARCH')
                if scope == 'owner' and hits and 'source_read' not in result:
                    reference = hits[0]['citation']
                    original = store.citation(reference)
                    result['source_read'] = {'file_sha256': original['sha256'], 'chunk': original['ordinal'],
                        'reference': reference, 'quote_sha256': hashlib.sha256(original['text'].encode()).hexdigest()}
                    if term not in original['text']:
                        citations = hits[0].get('citations', [])
                        if len(citations) != 2:
                            raise ValueError('PRIVATE_HIT_NOT_AT_CITED_POSITION')
                        neighbor = store.citation(citations[1]['citation'])
                        if neighbor['ordinal'] != original['ordinal'] + 1 or term not in original['text'] + neighbor['text']:
                            raise ValueError('PRIVATE_BOUNDARY_NOT_VERIFIED')
                        result['source_read']['next_reference'] = citations[1]['citation']
        for scope in ('foreign', 'shared'):
            if 'source_read' in result:
                try:
                    stores[scope].citation(result['source_read']['reference'])
                except ValueError:
                    result[scope + '_read_denied'] = True
                else:
                    raise ValueError('UNAUTHORIZED_PRIVATE_ORIGINAL')
        report['terms'].append(result)
    report['isolated'] = all(t.get('foreign_read_denied') and t.get('shared_read_denied') for t in report['terms'])
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workspace', type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    result = benchmark(args.workspace)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
    print(result['isolated'], [(row['term'], len(row['samples'][0]['found'])) for row in result['terms']])
