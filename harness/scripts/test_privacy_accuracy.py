"""Checks on the scorer, independent of privacy.py and the actual OCR engine."""
import json

import pytest

from check_privacy_accuracy import CORPUS, STRESS, annotation, masked_positions, score, totals


def test_same_number_is_scored_at_each_occurrence():
    template = '账号：{账号|730001234567}。金额：{留-金额|730001234567}。'
    original = annotation(template)[0]
    token = '【脱敏-TEST-账号-1】'
    mapping = [{'token': token, 'original': '730001234567'}]
    safe = '账号：730001234567。金额：' + token + '。'
    fields = score(template, original, masked_positions(original, safe, mapping), 'standard')
    assert [f['outcome'] for f in fields] == ['miss', 'over']
    with pytest.raises(AssertionError):
        masked_positions(original, safe[:-1], mapping)


def test_partial_name_and_unread_digits_are_not_successes():
    template = '姓名：{姓名|宋一禾}。手机：{电话|13800000000}。费用：{留-金额|2800元}'
    original = '姓名：宋 一 禾。手机：13800O00000。费用：2８00元'
    fields = score(template, original, {3, 5}, 'standard')
    assert [f['outcome'] for f in fields] == ['partial', 'unread', 'kept']
    counts = totals([{'fields': fields}])
    assert counts['unread_sensitive'] == counts['sensitive'] == counts['partial'] == 1


def test_deep_only_label_switches_the_denominator():
    template = '累计服务{深-规模|340所学校}。'
    text = annotation(template)[0]
    assert score(template, text, set(), 'standard')[0]['outcome'] == 'kept'
    assert score(template, text, set(), 'deep')[0]['outcome'] == 'miss'


def test_reordered_scan_counts_only_unambiguously_recovered_fields():
    template = '证人：{姓名|章秋月}\n金额：{留-金额|5800元}\n日期：{留-日期|2026年5月}'
    original = '金额：5800元\n日期：2026年5月\n证人：章秋月'
    fields = score(template, original, set(), 'standard')
    assert [f['outcome'] for f in fields] == ['miss', 'kept', 'kept']
    changed = score(template, original.replace('章秋月', '章秋目'), set(), 'standard')
    assert changed[0]['outcome'] == 'unread'


def test_corpus_has_unique_pairs_and_controls_in_both_splits():
    rows = json.loads(CORPUS.read_text(encoding='utf-8'))
    for group in {row['group'] for row in rows}:
        assert {r['split'] for r in rows if r['group'] == group} == {'dev', 'check'}
    extra = json.loads(STRESS.read_text(encoding='utf-8'))
    assert {r['split'] for r in extra} == {'stress'}
    rows.extend(extra)
    assert len(rows) == len({row['id'] for row in rows})
    for row in rows:
        text = annotation(row['source'])[0]
        assert '|' not in text or row['format'] == 'md'
        for mode in ('standard', 'deep'):
            fields = score(row['source'], text, set(), mode)
            assert {f['outcome'] for f in fields} == {'miss', 'kept'}
