"""Measure the Harness law tool against frozen gold source hashes in one existing generation."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import platform
import sqlite3
import subprocess
import sys
import time

BRIDGE = Path(__file__).resolve().parents[1] / 'bridge'
sys.path.insert(0, str(BRIDGE))
from legal_library_adapter import read_law_range, search_laws
from cn_contract.library.budget import process_bytes
from cn_contract.library.catalog import get_record
from cn_contract.library.index import current_generation


def run_query(root, case, *, candidates=False):
    started = time.perf_counter()
    page = search_laws(root, case['query'], limit=8)
    elapsed = round(1000*(time.perf_counter()-started), 2)
    sample = {'id':case['id'], 'state':page['state'], 'hits':len(page['matches']), 'first_page_ms':elapsed,
              'memory_bytes':process_bytes()}
    if not candidates:
        return sample
    # Preserve the runtime's page budget. Keep the first ten distinct source/article positions.
    seen = set()
    top = []
    while True:
        for hit in page['matches']:
            loc = hit['locator']
            rec = get_record(root, loc['record_id'])
            identity = (rec.raw_sha256, loc['fragment_id'] or loc['record_id'])
            if identity in seen:
                continue
            seen.add(identity)
            top.append({'title':hit['title'], 'article':hit['article'], 'version':rec.version_id,
                        'file_sha256':rec.raw_sha256, 'locator':loc, 'rank':len(top)+1})
            if len(top) == 10:
                break
        if len(top) == 10 or not page['next_cursor'] or page['state'] != 'ready':
            break
        page = search_laws(root, case['query'], limit=8, cursor=page['next_cursor'])
    sample['top_ten_ms_including_identification'] = round(1000*(time.perf_counter()-started), 2)
    sample['ranks'] = [next((hit['rank'] for hit in top if hit['file_sha256'] == target['file_sha256']
                             and hit['article'] == target['article']), None) for target in case['required']]
    for rank in set([1, *(r for r in sample['ranks'] if r)]):
        if not top:
            break
        item = top[rank-1]
        try:
            read = read_law_range(root, **item['locator'])
            receipt = read['receipt']
            ref = receipt['native_ref']
            if ref['raw_sha256'] != item['file_sha256'] or ref['version_id'] != item['version']:
                raise ValueError('BENCHMARK_VERSION_MISMATCH')
            item['checked'] = {'state':read['state'], 'start':ref['start'], 'end':ref['end'],
                               'quote_sha256':ref['quote_sha256'], 'line_start':ref['line_start'],
                               'json_pointer':receipt['provenance'].get('json_pointer')}
        except (ValueError, OSError) as exc:
            item['read_error'] = str(exc)
    sample['top'] = top
    return sample


def quantiles(rows):
    times = sorted(row['first_page_ms'] for row in rows)
    return {'n':len(times), 'p50_ms':times[math.ceil(0.5*len(times))-1],
            'p95_ms':times[math.ceil(0.95*len(times))-1], 'max_ms':times[-1],
            'timeouts':sum(r['state']=='timeout' for r in rows), 'errors':sum(r['state']=='error' for r in rows),
            'max_observed_process_bytes':max(r['memory_bytes'] for r in rows)}


def measure(root, case, *, candidates=False):
    started = time.perf_counter()
    try:
        return run_query(root, case, candidates=candidates)
    except (OSError, ValueError, TimeoutError, sqlite3.Error) as exc:
        return {'id':case['id'], 'state':'error', 'error':str(exc), 'hits':0, 'memory_bytes':process_bytes(),
                'first_page_ms':round(1000*(time.perf_counter()-started), 2),
                'ranks':[None for _ in case['required']], 'top':[]}


def benchmark(root, query_file):
    frozen = query_file.read_bytes()
    cases = json.loads(frozen)['rows']
    manifest = current_generation(root)
    if not manifest:
        raise ValueError('NO_ACTIVE_GENERATION')
    report = {'when_utc':datetime.now(timezone.utc).isoformat(), 'python':sys.version, 'platform':platform.platform(),
              'root':str(root.resolve()), 'manifest':manifest, 'queries_sha256':hashlib.sha256(frozen).hexdigest(),
              'method':'Cold = fresh Python process per query; kernel cache retained. First-page latency excludes interpreter startup. Warm = same process, three complete passes after priming. Concurrent = four readers, existing rank cache. Peak sampled process bytes exclude indexes on disk. Candidate ranking and source reads reported separately.',
              'cold':[], 'warm':[], 'concurrent':[], 'rankings':[]}
    for case in cases:
        at = time.perf_counter()
        data = subprocess.check_output([sys.executable, '-X','utf8',__file__,str(root),str(query_file),
                                        '--single',case['id']], encoding='utf8')
        value = json.loads(data)
        value['process_wall_ms'] = round(1000*(time.perf_counter()-at), 2)
        report['cold'].append(value)
    for case in cases:
        report['rankings'].append(measure(root, case, candidates=True))
    for _ in range(3):
        for case in cases:
            report['warm'].append(measure(root, case))
    with ThreadPoolExecutor(max_workers=4) as executor:
        report['concurrent'] = list(executor.map(lambda case:measure(root, case), cases*2))
    if current_generation(root) != manifest:
        raise ValueError('GENERATION_CHANGED_DURING_BENCHMARK')
    report['latency'] = {phase:quantiles(report[phase]) for phase in ['cold','warm','concurrent']}
    report['latency_by_query_type'] = {}
    for phase in ['cold','warm','concurrent']:
        for group in ['exact','short','mixed']:
            ids = {case['id'] for case in cases if case['group']==group}
            report['latency_by_query_type'][phase+'_'+group] = quantiles([r for r in report[phase] if r['id'] in ids])
    counts = defaultdict(list)
    for case, result in zip(cases, report['rankings']):
        if case['required']:
            counts[case['group']+'_'+case['category']].append(sum(rank is not None for rank in result['ranks'])/len(case['required']))
    report['macro_recall_at_10'] = {domain:{'cases':len(scores), 'value':sum(scores)/len(scores)} for domain,scores in counts.items()}
    return report


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('library',type=Path)
    parser.add_argument('frozen_queries',type=Path)
    parser.add_argument('--single')
    parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    if args.single:
        case=next(item for item in json.loads(args.frozen_queries.read_bytes())['rows'] if item['id']==args.single)
        print(json.dumps(measure(args.library,case)))
    else:
        if not args.output:
            parser.error('a report path is required')
        result=benchmark(args.library,args.frozen_queries)
        args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps({'latency':result['latency'],'recall':result['macro_recall_at_10']}))
