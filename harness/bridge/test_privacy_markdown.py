from pathlib import Path

import pytest

import privacy


def redact_plan(tmp_path, text, mode='standard', **options):
    source = tmp_path / 'plan.md'
    source.write_text(text, encoding='utf-8')
    result = privacy.prepare_upload(str(source), str(tmp_path / 'vault'), privacy_mode=mode, **options)
    assert result['status'] == 'ready'
    assert source.read_text(encoding='utf-8') == text
    return Path(result['safe_path']).read_text(encoding='utf-8')


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_plan_title_and_its_quoted_filename_identify_the_same_project(tmp_path, mode):
    text = ('# WX 青篱：归档与检索 Implementation Plan\n\n'
            '项目仓库：qingli/archive。\n'
            '请实施《WX青篱_归档实施计划.md》。\n'
            'WX 青篱使用 SQLite 检索。本期不重新训练大模型。')
    safe = redact_plan(tmp_path, text, mode)
    assert 'WX 青篱' not in safe and 'WX青篱' not in safe
    for retained in ('# ', '：归档与检索 Implementation Plan', '_归档实施计划.md》',
                     '使用 SQLite 检索。本期不重新训练大模型。'):
        assert retained in safe


def test_plan_project_identified_by_repeated_title_or_product_scope(tmp_path):
    title = 'WX青篱：归档与检索 Implementation Plan'
    safe = redact_plan(tmp_path, f'# {title}\n\n项目仓库：qingli/archive。\n请阅读《{title}》。')
    assert 'WX青篱' not in safe and safe.count('归档与检索 Implementation Plan') == 2
    safe = redact_plan(tmp_path, '# WX 青篱个人律师版：实施计划\n**适用产品：** 当前维护的 WX 青篱；其他产品停用。')
    assert 'WX 青篱' not in safe and '个人律师版：实施计划' in safe
    safe = redact_plan(tmp_path, '# 海桐：归档实施计划\n**适用产品**：海桐。')
    assert '海桐' not in safe


def test_plan_keeps_uncorroborated_headings_and_generic_model_action(tmp_path):
    text = ('# 迁移：索引实施方案\n\n先重新训练大模型。\n'
            '## SQLite：迁移实施方案\n请阅读《SQLite_迁移实施方案.md》。')
    assert redact_plan(tmp_path, text) == text


@pytest.mark.parametrize('topic', ['数据迁移', '目录', 'API 网关', 'AI 检索', 'GitHub'])
def test_a_referenced_topic_or_contents_heading_does_not_establish_an_identity(tmp_path, topic):
    text = f'# {topic}：分阶段实施计划\n请实施《{topic}_实施计划.md》。\n## 数据迁移\n[目录](#目录)'
    assert redact_plan(tmp_path, text, context_id='topic') == text
    assert redact_plan(tmp_path, topic, context_id='topic') == topic


def test_example_product_scope_does_not_declare_plan_ownership(tmp_path):
    text = ('# GitHub：归档实施计划\n请实施《GitHub_归档实施计划.md》。\n'
            '示例格式如下。\n```md\n**适用产品**：GitHub。\n```')
    assert redact_plan(tmp_path, text) == text


def test_project_name_stops_at_latin_word_boundaries_in_current_and_related_files(tmp_path):
    body = 'FrostGate、FrostGateway、MyFrostGate、FrostGate2。'
    title = '# FrostGate：归档实施计划\n项目仓库：example/archive。\n请实施《FrostGate_归档实施计划.md》。\n'
    first = redact_plan(tmp_path, title + body, context_id='one')
    followup = redact_plan(tmp_path, body, context_id='one')
    assert first.splitlines()[-1] == followup
    alias, remainder = followup.split('、', 1)
    assert alias.startswith('【脱敏-') and alias.endswith('】')
    assert remainder == 'FrostGateway、MyFrostGate、FrostGate2。'
    assert redact_plan(tmp_path, body, context_id='other') == body

    # An older custom token can be reused with this document's project-name boundaries.
    redact_plan(tmp_path, 'FrostGate', context_id='former-custom', custom_terms=['FrostGate'])
    current = redact_plan(tmp_path, title + body, context_id='former-custom')
    assert current.splitlines()[-1].split('、', 1)[1] == remainder
    explicit = redact_plan(tmp_path, body, context_id='one', custom_terms=['FrostGate'])
    assert 'FrostGate' not in explicit


def test_explicit_project_fields_without_a_titled_plan_and_their_case_spellings(tmp_path):
    text = ('# 归档安排\n- **项目名称**：`WX 星帷`\n项目代号：青岑\n'
            'WX星帷与青岑已立项。\n## 参考链接\n项目名称：公共示例\n产品名称：SQLite\n')
    safe = redact_plan(tmp_path, text, context_id='archive')
    assert all(value not in safe for value in ('WX 星帷', 'WX星帷', '青岑'))
    assert '公共示例' in safe and '产品名称：SQLite' in safe
    followup = '跟进 WX  星帷、青岑，公开示例仍为公共示例。'
    safe = redact_plan(tmp_path, followup, context_id='archive')
    assert 'WX  星帷' not in safe and '青岑' not in safe and '公共示例' in safe
    assert redact_plan(tmp_path, followup, context_id='unrelated') == followup


def test_inline_repo_links_establish_the_target_but_not_reference_dependencies(tmp_path):
    text = ('# 实施记录\n- **项目仓库：** [打开源码](https://git.example.org/Private-Lab/Plan-Kit.git)\n'
            '[源码仓库](https://git.example.org/Second-Lab/Archive.GIT)\n'
            '引文：private-lab/plan-kit/issues/7，Second-Lab/Archive/tree/main。\n'
            '## 参考链接\n仓库：[第三方](https://git.example.org/public-org/tool)\n'
            '依赖仓库：[公共库](https://git.example.org/other/tool)\n'
            '## 依赖\n仓库：[上游](https://git.example.org/upstream/lib)\n')
    safe = redact_plan(tmp_path, text, context_id='links')
    assert all(name.lower() not in safe.lower() for name in ('Private-Lab/Plan-Kit', 'Second-Lab/Archive'))
    for retained in ('[打开源码](https://git.example.org/', '[源码仓库](', '.git)', '.GIT)', '/issues/7',
                     'public-org/tool', 'other/tool', 'upstream/lib'):
        assert retained in safe
    related = redact_plan(tmp_path, 'PRIVATE-LAB/PLAN-KIT 与 public-org/tool', context_id='links')
    assert 'PRIVATE-LAB/PLAN-KIT' not in related and 'public-org/tool' in related

