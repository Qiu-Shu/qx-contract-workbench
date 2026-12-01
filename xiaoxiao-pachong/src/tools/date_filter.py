# -*- coding: utf-8 -*-
"""内容发布时间过滤（--start_date）。

各平台时间字段格式不一：毫秒时间戳、秒时间戳、日期字符串都有，统一解析后比较。

两个入口：
- 平台 core 里主动调用 is_after() 跳过条目（能省掉后续请求）
- tools/async_file_writer 在落盘前兜底调用 in_range()（所有平台必经，防止漏接）
"""
import re
from datetime import datetime
from typing import Any, Dict, Optional

import config

# 各平台「发布时间」字段名，按可靠性排序
TIME_KEYS = ("create_time", "created_at", "time", "pubdate", "publish_time",
             "publish_date", "video_publish_time", "create_date_time",
             "last_update_time")

_DATE_PAT = re.compile(r"(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})")


def normalize_date_str(raw: Any) -> Optional[str]:
    """把用户随手输入的起始日期统一成 YYYY-MM-DD，认不出来返回 None

    支持 2026-11-11 / 2026/11/11 / 2026.11.11 / 2026年11月11日 / 20261111，
    也容忍多打一位（22026年11月11日 → 2026-11-11）。空串返回 ""。
    """
    s = str(raw or "").strip()
    if not s:
        return ""
    for m in _DATE_PAT.finditer(s):
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 2000 <= y <= 2100 and 1 <= mo <= 12 and 1 <= d <= 31:
            return "%04d-%02d-%02d" % (y, mo, d)
    digits = re.sub(r"\D", "", s)
    if len(digits) == 8:
        return "%s-%s-%s" % (digits[:4], digits[4:6], digits[6:])
    return None


def _to_ts(value: Any) -> Optional[float]:
    """把各种时间表示转成秒级时间戳；无法识别返回 None"""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        return v / 1000.0 if v > 1e11 else v
    s = str(value).strip()
    if not s:
        return None
    if s.isdigit():
        v = float(s)
        return v / 1000.0 if v > 1e11 else v
    # 兼容中文日期写法：2026年11月11日 / 2026年11月11日 12:00
    alt = s.replace("年", "-").replace("月", "-").replace("日", " ").strip()
    for cand in (s, alt):
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d",
                    "%Y/%m/%d %H:%M:%S", "%Y/%m/%d",
                    "%a %b %d %H:%M:%S %z %Y", "%a %b %d %H:%M:%S %Y"):
            try:
                return datetime.strptime(cand, fmt).timestamp()
            except ValueError:
                continue
    return None


_warned = False


def start_ts() -> Optional[float]:
    """用户设定的起始时间（当天 00:00:00），未设置返回 None"""
    global _warned
    raw = getattr(config, "CRAWLER_START_DATE", "") or ""
    raw = str(raw).strip()
    if not raw:
        return None
    norm = normalize_date_str(raw)
    if norm:
        raw = norm
    ts = _to_ts(raw)
    if ts is None:
        # 认不出来就当没设：必须吵一次，否则日期过滤会静默失效
        if not _warned:
            _warned = True
            try:
                from tools import utils
                utils.logger.error(
                    "[日期过滤] 起始日期无法识别：%r，本次不按日期过滤"
                    "（可用格式 2026-11-11 / 2026/11/11 / 2026年11月11日）", raw)
            except Exception:
                print("[日期过滤] 起始日期无法识别：%r，本次不按日期过滤" % raw)
        return None
    # 只给了日期时，取当天零点
    if len(raw) <= 10:
        d = datetime.fromtimestamp(ts)
        return datetime(d.year, d.month, d.day).timestamp()
    return ts


def is_after(value: Any) -> bool:
    """判断内容发布时间是否在起始时间之后。

    - 未设置起始日期：一律放行
    - 时间字段缺失/无法解析：放行（宁可多抓，不可误杀）
    """
    limit = start_ts()
    if limit is None:
        return True
    ts = _to_ts(value)
    if ts is None:
        return True
    return ts >= limit


def item_time_ts(item: Dict[str, Any]) -> Optional[float]:
    """从一条内容记录里取出发布时间（各平台字段名不同，逐个试）"""
    if not isinstance(item, dict):
        return None
    for key in TIME_KEYS:
        ts = _to_ts(item.get(key))
        if ts is not None:
            return ts
    return None


def in_range(item: Dict[str, Any]) -> bool:
    """落盘前的兜底判断：这条内容是否在起始日期之后

    与 is_after() 的区别是从整条记录里自己找时间字段，供 async_file_writer 统一调用，
    这样任何平台都不用单独接线。
    """
    limit = start_ts()
    if limit is None:
        return True
    ts = item_time_ts(item)
    if ts is None:
        return True
    return ts >= limit
