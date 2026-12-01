#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小红书原图提取器

爬虫只负责采集「图片链接」，本脚本拿着链接去 CDN 拉**原始文件**（不重编码）。

用法：
    python xhs_origin.py --data                 # 下载 data/xhs 里所有已采集笔记的原图
    python xhs_origin.py --data --date 2026-11-30
    python xhs_origin.py --data --note 6a37a89f000000001503cf64
    python xhs_origin.py --url "https://sns-webpic-qc.xhscdn.com/...."

原图会落在 data/xhs/media/<笔记ID>/001.png 这样的路径，和爬虫直接下载的位置一致。
"""
import argparse
import asyncio
import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

import config  # noqa: E402
from media_downloader import MediaDownloader, MediaItem, MediaType  # noqa: E402
from tools.httpx_util import make_async_client  # noqa: E402


def _urls_of(image_list):
    """image_list 可能是逗号拼接的字符串，也可能是列表"""
    if not image_list:
        return []
    if isinstance(image_list, str):
        return [u.strip() for u in image_list.split(",") if u.strip()]
    return [str(u) for u in image_list if str(u).strip()]


def _iter_notes(date=None, note_id=None):
    jl_dir = BASE / "data" / "xhs" / "jsonl"
    if not jl_dir.is_dir():
        return
    for f in sorted(jl_dir.glob("search_contents_*.jsonl")):
        if date and date not in f.name:
            continue
        with open(f, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    continue
                nid = str(d.get("note_id") or d.get("id") or "")
                if note_id and nid != note_id:
                    continue
                yield nid, _urls_of(d.get("image_list"))


# 并发下载上限：原图动辄 10~26MB，太高会吃满带宽/内存，太低又退回串行的慢
CONCURRENCY = 6


def _progress(done, total, label=""):
    """输出一行进度，带 flush 保证 GUI 能逐行实时读到（不用 \r，管道下会堆积）"""
    print(f"PROGRESS {done}/{total} {label}", flush=True)


async def run_from_data(date=None, note_id=None, min_mb=0.0):
    """并发提取所有笔记的原图（整批共享一个连接池与并发闸门）"""
    downloader = MediaDownloader(platform="xhs")
    # 先摊平成 (nid, MediaItem) 列表，再全局并发，避免逐篇串行等待
    pairs = []
    for nid, urls in _iter_notes(date=date, note_id=note_id):
        if not nid or not urls:
            continue
        for i, u in enumerate(urls, start=1):
            primary, backups = MediaDownloader._xhs_original(u)
            pairs.append((nid, MediaItem(url=primary, backup_urls=backups,
                                         media_type=MediaType.IMAGE,
                                         content_id=nid, stem=f"{i:03d}")))
    notes = len({nid for nid, _ in pairs})
    total_items = len(pairs)
    if total_items:
        print(f"开始提取：{notes} 篇笔记 / {total_items} 张，并发 {CONCURRENCY}", flush=True)

    sem = asyncio.Semaphore(CONCURRENCY)
    counter = {"done": 0, "ok": 0}

    async with make_async_client(proxy=None, follow_redirects=True,
                                 timeout=downloader.timeout) as client:
        async def one(nid, item):
            async with sem:
                path = await downloader.download(item, client=client)
                if path is not None and min_mb > 0:
                    try:
                        if path.stat().st_size < min_mb * 1024 * 1024:
                            path.unlink(missing_ok=True)
                            path = None
                    except OSError:
                        pass
                counter["done"] += 1
                if path is not None:
                    counter["ok"] += 1
                _progress(counter["done"], total_items, nid)

        await asyncio.gather(*(one(nid, item) for nid, item in pairs))
    got = counter["ok"]
    skipped = total_items - got
    print(f"完成：{notes} 篇笔记，成功 {got} 张，失败/跳过 {skipped} 张", flush=True)
    return got


async def run_from_urls(urls):
    nid = "url_import"
    downloader = MediaDownloader(platform="xhs")
    items = []
    for i, u in enumerate(urls, start=1):
        primary, backups = MediaDownloader._xhs_original(u)
        items.append(MediaItem(url=primary, backup_urls=backups,
                               media_type=MediaType.IMAGE,
                               content_id=nid, stem=f"{i:03d}"))
    sem = asyncio.Semaphore(CONCURRENCY)
    counter = {"done": 0, "ok": 0}

    async with make_async_client(proxy=None, follow_redirects=True,
                                 timeout=downloader.timeout) as client:
        async def one(item):
            async with sem:
                path = await downloader.download(item, client=client)
                counter["done"] += 1
                if path is not None:
                    counter["ok"] += 1
                _progress(counter["done"], len(items), nid)

        await asyncio.gather(*(one(it) for it in items))
    print(f"完成：成功 {counter['ok']}/{len(items)} 张", flush=True)
    return counter["ok"]


def sweep_small(min_mb):
    """清理 media 目录下所有小于阈值、且不是本次提取产物的残留（如视频封面）"""
    if min_mb <= 0:
        return 0
    limit = min_mb * 1024 * 1024
    root = BASE / "data" / "xhs" / "media"
    removed = 0
    for fp in root.rglob("*"):
        if not fp.is_file():
            continue
        try:
            if fp.stat().st_size < limit:
                fp.unlink()
                removed += 1
        except OSError:
            pass
    # 顺手清掉空目录
    for d in sorted(root.rglob("*"), key=lambda x: -len(str(x))):
        if d.is_dir() and not any(d.iterdir()):
            try:
                d.rmdir()
            except OSError:
                pass
    if removed:
        print(f"清理残留小图 {removed} 个（<{min_mb}MB）")
    return removed


def main():
    ap = argparse.ArgumentParser(description="小红书原图提取器")
    ap.add_argument("--data", action="store_true", help="从已采集数据中提取链接并下载原图")
    ap.add_argument("--date", default=None, help="只处理该日期的数据，如 2026-11-30")
    ap.add_argument("--note", default=None, help="只处理指定笔记 ID")
    ap.add_argument("--sweep", action="store_true",
                    help="提取后再扫一遍 media 目录，删掉所有小于阈值的残留")
    ap.add_argument("--min-mb", type=float, default=0.0,
                    help="只保留不小于该体积(MB)的原图，其余删除")
    ap.add_argument("--url", action="append", default=None,
                    help="直接给图片地址（可重复），会自动转成原图直链")
    args = ap.parse_args()

    if args.url:
        asyncio.run(run_from_urls(args.url))
    elif args.data or args.date or args.note:
        asyncio.run(run_from_data(date=args.date, note_id=args.note,
                                  min_mb=args.min_mb))
        if args.sweep and args.min_mb > 0:
            sweep_small(args.min_mb)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
