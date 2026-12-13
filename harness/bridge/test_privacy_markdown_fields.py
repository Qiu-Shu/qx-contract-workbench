import json
from pathlib import Path

import pytest

import privacy


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_single_row_multiple_field_pairs(tmp_path, mode):
    text = ('| 姓名 | 林汇夏 | **联系人** | 苏云明 | 银行账号 | `77777771982743` |\n'
            '| 姓名 | 未填写 | 联系人 | ____ | 银行账号 | ________ |\n')
    safe, count = privacy._redact(text, [], tmp_path/'map.db', mode, markdown=True)
    assert count == 3
    assert all(value not in safe for value in ('林汇夏', '苏云明', '77777771982743'))
    assert '| **联系人** | 【脱敏-' in safe and '| 银行账号 | `【脱敏-' in safe
    assert safe.endswith('| 姓名 | 未填写 | 联系人 | ____ | 银行账号 | ________ |\n')


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_markdown_fields_keep_format_and_replace_only_values(tmp_path, mode):
    text = ('## 项目实施方案\n'
            '**联系人：** 罗青兰；**联系人**：周南乔。\n'
            '联系人：`吕明溪`；联系人：**白青芷**。\n'
            '**银行账号：** `77777999812345`\n'
            '| 联系人 | 萧景和 |\n\n'
            '| 姓名 | 电话 | 金额 |\n| :--- | ---: | --- |\n'
            '| 林青枝 | 13800138000 | 5000 元 |\n\n'
            '字段 | 值\n--- | ---\n**联系人** | `李蕴之`\n\n'
            '联系人：________。比例 20%。\n'
            '[参考文档](https://docs.python.org/3/library/re.html)\n')
    source = tmp_path / '计划.md'
    source.write_text(text, encoding='utf-8', newline='')
    result = privacy.prepare_upload(str(source), str(tmp_path / 'vault'), privacy_mode=mode, review=True)
    assert result['status'] == 'ready', result
    preview = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    mapping = {entry['original']: entry['token'] for entry in preview['replacements']}
    assert set(mapping) == {'罗青兰', '周南乔', '吕明溪', '白青芷', '77777999812345',
                            '萧景和', '林青枝', '13800138000', '李蕴之'}
    expected = text
    for original, token in mapping.items():
        expected = expected.replace(original, token)
    assert preview['original_text'] == text
    assert preview['safe_text'] == expected
    assert Path(result['safe_path']).read_text(encoding='utf-8') == expected


def test_markdown_table_boundaries_and_formatted_amount(tmp_path):
    text = ('| **联系人** |\n| --- |\n| `徐海松` |\n\n'
            '| 备注 | 联系人 |\n| --- | --- |\n| 甲\\|乙 | 赵云岚 |\n\n'
            '**账号：** `77777999812345`\n**金额：** `77777999812345` 元。')
    safe, count = privacy._redact(text, [], tmp_path / 'map.db', markdown=True)
    assert count == 3
    assert '徐海松' not in safe and '赵云岚' not in safe
    assert '**金额：** `77777999812345` 元。' in safe


def test_markdown_form_placeholders_and_literal_field_values(tmp_path):
    text = ('**地址：** __________\n**产品名称：** 云篱。\n'
            '**联系地址**：`西园公寓五楼`。\n'
            '**姓名：** 向东。**联系人**：平安。\n'
            '| 姓名 | 待填写 |\n联系人 | 姓名\n'
            '姓名栏待填写，填写后核对联系人。')
    safe, count = privacy._redact(text, [], tmp_path / 'map.db', markdown=True)
    for value in ('云篱', '西园公寓五楼', '向东', '平安'):
        assert value not in safe
    assert count == 4
    assert '**地址：** __________\n**产品名称：** 【脱敏-' in safe
    assert '**联系地址**：`【脱敏-' in safe and '】`。' in safe
    assert '| 姓名 | 待填写 |\n联系人 | 姓名\n姓名栏待填写' in safe


def test_old_formatted_address_and_product_keys_do_not_override_new_values(tmp_path):
    text = '**地址：** __________\n**产品名称：** 云篱。'
    mapping = tmp_path / 'map.db'
    privacy._redact(text, [], mapping)  # Previous detector treated Markdown as plain text.
    safe, count = privacy._redact(text, [], mapping, markdown=True)
    assert count == 1
    assert safe.startswith('**地址：** __________\n**产品名称：** 【脱敏-')


def test_markdown_table_labels_are_preserved_with_old_plain_text_mapping(tmp_path):
    mapping = tmp_path / 'map.db'
    privacy._redact('联系人：姓名。姓名：待填写。', [], mapping)
    text = '| 姓名 | 待填写 |\n**备注**：联系人：待填写。'
    assert privacy._redact(text, [], mapping, markdown=True) == (text, 0)


@pytest.mark.parametrize('mode', ['standard', 'deep'])
def test_upload_markdown_explicit_table_fields_stay_inside_the_cell(tmp_path, mode):
    text = ('| 字段 | 值 | 备注 |\n| --- | --- | --- |\n'
            '| **联系地址：** | `映月公寓六楼` | 6 份 |\n'
            '| 产品名称 | **海棠云** | 500元 |\n'
            '| 机构名称 | 南桥协作中心 | 已审核 |\n'
            '| 银行账号 | 87650111223456 | 20% |\n\n'
            '| 地址 | 品牌名 | 公司名称 | 银行账号 |\n| --- | --- | --- | --- |\n'
            '| 竹影大厦三楼 | `星芒` | 云石实业 | 87650111221111 |\n'
            '| ________ | 待填写 | 公司 | ________ |\n\n'
            '| 条目 | 附注 |\n| --- | --- |\n'
            '| **地址：** 桂花新村八楼 | 留存 3 年 |\n'
            '| 产品名称：银杉 | 日期 2026-12-04 |\n'
            '| 地址：________ | [公开文档](https://docs.python.org/) |\n')
    source = tmp_path / '计划.md'
    source.write_text(text, encoding='utf-8', newline='')
    result = privacy.prepare_upload(str(source), str(tmp_path / 'vault'), privacy_mode=mode, review=True)
    assert result['status'] == 'ready', result
    preview = json.loads(Path(result['review_path']).read_text(encoding='utf-8'))
    mapping = {entry['original']: entry['token'] for entry in preview['replacements']}
    assert set(mapping) == {'映月公寓六楼', '海棠云', '南桥协作中心', '87650111223456',
                            '竹影大厦三楼', '星芒', '云石实业', '87650111221111', '桂花新村八楼', '银杉'}
    expected = text
    for original, token in mapping.items():
        expected = expected.replace(original, token)
    assert preview['original_text'] == text and preview['safe_text'] == expected
