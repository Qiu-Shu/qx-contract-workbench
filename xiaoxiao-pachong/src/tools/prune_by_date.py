#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按起始日期剪掉历史数据（一次性清理工具）

爬虫从今往后会在落盘前就挡住早于起始日期的内容（tools/async_file_writer.py），
这个脚本只用来清理「以前按旧规则爬下来的脏数据」。

用法：
    python tools/prune_by_date.py                       # 用 app 里当前填的「起始日期」
    python tools/prune_by_date.py 2026-11-11            # 指定日期
    python tools/prune_by_date.py 2026-11-11 xhs weibo  # 只处理这些平台

日期不写死：优先命令行，其次 app 设置里最后一次用的起始日期（data/_settings.json），
最后才退回 config.CRAWLER_START_DATE。

规则：
- contents：发布时间早于起始日期的记录被删除；无法识别时间的保留（宁可多留）
- comments：所属笔记已被删掉的评论一并删除（成品里不会出现无主评论）
- 每次都先写 .bak 备份，剪完可用 .bak 还原
"""
import json
import shutil
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE))

import config  # noqa: E402
from tools import date_filter as df  # noqa: E402


def _app_start_date():
    """app 里最后设置的起始日期（改了就跟着变，不依赖代码里的常量）"""
    try:
        cfg = json.loads((BASE / "data" / "_settings.json").read_text(encoding="utf-8"))
        return str(cfg.get("start_date") or "")
    except Exception:
        return ""


def _rows(p):
    return [json.loads(line) for line in p.open(encoding="utf-8") if line.strip()]


def _write(p, rows):
    shutil.copy2(p, p.with_suffix(p.suffix + ".bak"))
    with p.open("w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")


def prune_platform(pdir, limit):
    jl = pdir / "jsonl"
    if not jl.is_dir():
        return
    for cf in sorted(jl.glob("search_contents_*.jsonl")):
        rows = _rows(cf)
        limit_ts = limit
        # 文件里没有日期时，退化成「起始日期之后」的通用判断
        keep = [r for r in rows if df.item_time_ts(r) is None
                or df.item_time_ts(r) >= limit_ts]
        drop = len(rows) - len(keep)
        if drop:
            _write(cf, keep)
        nids = {str(r.get("note_id") or r.get("id") or "") for r in keep}
        # 同一天的评论跟着笔记走
        mf = jl / cf.name.replace("search_contents_", "search_comments_")
        cdrop = 0
        if mf.exists():
            crows = _rows(mf)
            ckeep = [r for r in crows if str(r.get("note_id") or "") in nids]
            cdrop = len(crows) - len(ckeep)
            if cdrop:
                _write(mf, ckeep)
        print(f"  {pdir.name}/{cf.name}: 内容 -{drop}，评论 -{cdrop}")


def main():
    args = [a for a in sys.argv[1:]]
    raw = args.pop(0) if args and not args[0].isdigit() else ""
    if not raw:
        raw = _app_start_date() or getattr(config, "CRAWLER_START_DATE", "")
    norm = df.normalize_date_str(raw)
    if not norm:
        print("起始日期无法识别：%r（示例 2026-11-11 / 2026年11月11日；"
              "或在 app 里填一个起始日期）" % raw)
        return 1
    config.CRAWLER_START_DATE = norm
    limit = df.start_ts()
    print(f"起始日期 {norm}，开始清理…")

    root = BASE / "data"
    targets = args or [d.name for d in root.iterdir()
                       if d.is_dir() and not d.name.startswith("_")]
    for name in targets:
        pdir = root / name
        if pdir.is_dir():
            prune_platform(pdir, limit)
    print("完成（原文件已备份为 *.jsonl.bak）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
