# -*- coding: utf-8 -*-
# Copyright (c) 2025 relakkes@gmail.com
#
# This file is part of MediaCrawler project.
# Repository: https://github.com/NanmiCoder/MediaCrawler/blob/main/media_platform/xhs/extractor.py
# GitHub: https://github.com/NanmiCoder
# Licensed under NON-COMMERCIAL LEARNING LICENSE 1.1
#

# 声明：本代码仅供学习和研究目的使用。使用者应遵守以下原则：
# 1. 不得用于任何商业用途。
# 2. 使用时应遵守目标平台的使用条款和robots.txt规则。
# 3. 不得进行大规模爬取或对平台造成运营干扰。
# 4. 应合理控制请求频率，避免给目标平台带来不必要的负担。
# 5. 不得用于任何非法或不当的用途。
#
# 详细许可条款请参阅项目根目录下的LICENSE文件。
# 使用本代码即表示您同意遵守上述原则和LICENSE中的所有条款。

import json
import re
from typing import Dict, Optional

import humps


class XiaoHongShuExtractor:
    def __init__(self):
        pass

    @staticmethod
    def _balanced_json(html: str, key: str = "window.__INITIAL_STATE__") -> Optional[str]:
        """从 HTML 里按大括号配平截出 __INITIAL_STATE__ 的 JSON

        原来用 `({.*})</script>` 贪婪匹配，页面一变就截歪（报 Expecting ',' delimiter）。
        """
        pos = html.find(key)
        if pos < 0:
            return None
        start = html.find("{", pos + len(key))
        if start < 0:
            return None
        depth, in_str, esc = 0, False, False
        for i in range(start, len(html)):
            ch = html[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return html[start:i + 1]
        return None

    def extract_note_detail_from_html(self, note_id: str, html: str) -> Optional[Dict]:
        """Extract note details from HTML

        Args:
            html (str): HTML string

        Returns:
            Dict: Note details dictionary
        """
        if "noteDetailMap" not in html:
            # Either a CAPTCHA appeared or the note doesn't exist
            return None

        state = self._balanced_json(html)
        if not state:
            return None
        # JS 里的 undefined / NaN 不是合法 JSON，先换成 null
        state = re.sub(r'(?<![\w"])undefined(?![\w"])', "null", state)
        state = re.sub(r'(?<![\w"])NaN(?![\w"])', "null", state)
        try:
            note_dict = humps.decamelize(json.loads(state))
        except json.JSONDecodeError:
            # 兜底：只把 noteDetailMap 那一段单独抠出来解析
            seg = self._balanced_json(html, '"noteDetailMap"')
            if not seg:
                return None
            try:
                note_dict = humps.decamelize(json.loads(
                    '{"note_detail_map":' + seg + "}"))
            except json.JSONDecodeError:
                return None
            return (note_dict.get("note_detail_map") or {}).get(note_id)
        node = (note_dict.get("note") or {}).get("note_detail_map") or {}
        entry = node.get(note_id) or {}
        return entry.get("note") or None

    def extract_creator_info_from_html(self, html: str) -> Optional[Dict]:
        """Extract user information from HTML

        Args:
            html (str): HTML string

        Returns:
            Dict: User information dictionary
        """
        match = re.search(
            r"<script>window.__INITIAL_STATE__=(.+)<\/script>", html, re.M
        )
        if match is None:
            return None
        info = json.loads(match.group(1).replace(":undefined", ":null"), strict=False)
        if info is None:
            return None
        return info.get("user").get("userPageData")
