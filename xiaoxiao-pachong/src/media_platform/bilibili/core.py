# -*- coding: utf-8 -*-
# Copyright (c) 2025 relakkes@gmail.com
#
# This file is part of MediaCrawler project.
# Repository: https://github.com/NanmiCoder/MediaCrawler/blob/main/media_platform/bilibili/core.py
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

# -*- coding: utf-8 -*-
# @Author  : relakkes@gmail.com
# @Time    : 2023/12/2 18:44
# @Desc    : Bilibili Crawler

import asyncio
import json
import os
import sys
# import random  # Removed as we now use fixed config.CRAWLER_MAX_SLEEP_SEC intervals
from asyncio import Task
from typing import Dict, List, Optional, Tuple, Union
from datetime import datetime, timedelta
import pandas as pd

from playwright.async_api import (
    BrowserContext,
    BrowserType,
    Page,
    Playwright,
    async_playwright,
)
from playwright._impl._errors import TargetClosedError

import config
from base.base_crawler import AbstractCrawler
from media_downloader import MediaDownloader, MediaItem, MediaType, is_ffmpeg_available
from proxy.proxy_ip_pool import IpInfoModel, create_ip_pool
from store import bilibili as bilibili_store
from tools import utils, date_filter
from tools.cdp_browser import CDPBrowserManager
from var import crawler_type_var, source_keyword_var

from . import media as bili_media
from .client import BilibiliClient
from .exception import DataFetchError
from .field import SearchOrderType
from .help import parse_video_info_from_url, parse_creator_info_from_url
from .login import BilibiliLogin


class BilibiliCrawler(AbstractCrawler):
    context_page: Page
    bili_client: BilibiliClient
    browser_context: BrowserContext
    cdp_manager: Optional[CDPBrowserManager]

    def __init__(self):
        self.index_url = "https://www.bilibili.com"
        self.cookie_urls = [self.index_url]
        self.user_agent = utils.get_user_agent()
        self.cdp_manager = None
        self.ip_proxy_pool = None  # Proxy IP pool for automatic proxy refresh
        self._media_downloader: Optional[MediaDownloader] = None

    async def start(self):
        playwright_proxy_format, httpx_proxy_format = None, None
        if config.ENABLE_IP_PROXY:
            self.ip_proxy_pool = await create_ip_pool(config.IP_PROXY_POOL_COUNT, enable_validate_ip=True)
            ip_proxy_info: IpInfoModel = await self.ip_proxy_pool.get_proxy()
            playwright_proxy_format, httpx_proxy_format = utils.format_proxy_info(ip_proxy_info)

        async with async_playwright() as playwright:
            # Choose launch mode based on configuration
            if config.ENABLE_CDP_MODE:
                utils.logger.info("[BilibiliCrawler] Launching browser using CDP mode")
                self.browser_context = await self.launch_browser_with_cdp(
                    playwright,
                    playwright_proxy_format,
                    self.user_agent,
                    headless=config.CDP_HEADLESS,
                )
            else:
                utils.logger.info("[BilibiliCrawler] Launching browser using standard mode")
                # Launch a browser context.
                chromium = playwright.chromium
                self.browser_context = await self.launch_browser(chromium, None, self.user_agent, headless=config.HEADLESS)
                # stealth.min.js is a js script to prevent the website from detecting the crawler.
                await self.browser_context.add_init_script(path="libs/stealth.min.js")

            self.context_page = await self.browser_context.new_page()
            await self.context_page.goto(self.index_url)

            # Create a client to interact with the xiaohongshu website.
            self.bili_client = await self.create_bilibili_client(httpx_proxy_format)
            if not await self.bili_client.pong():
                login_obj = BilibiliLogin(
                    login_type=config.LOGIN_TYPE,
                    login_phone="",  # your phone number
                    browser_context=self.browser_context,
                    context_page=self.context_page,
                    cookie_str=config.COOKIES,
                )
                await login_obj.begin()
                await self.bili_client.update_cookies(
                    browser_context=self.browser_context,
                    urls=self.cookie_urls,
                )
                # 登录流程结束后再校验一次，宁可在这里失败也不要带着未登录状态跑完全程：
                # B 站的清晰度由 playurl 依据 Cookie 决定，死会话不会报错，
                # 只会把带 get_media 的视频静默限制在 480P
                if not await self.bili_client.pong():
                    utils.logger.error(
                        "[BilibiliCrawler.start] 登录流程结束后仍未登录：请确认扫码已完成、"
                        "或 config.COOKIES 是否有效。已终止，否则视频会被静默限制在 480P。"
                    )
                    sys.exit(1)

            crawler_type_var.set(config.CRAWLER_TYPE)
            if config.CRAWLER_TYPE == "search":
                await self.search()
            elif config.CRAWLER_TYPE == "detail":
                # Get the information and comments of the specified post
                await self.get_specified_videos(config.BILI_SPECIFIED_ID_LIST)
            elif config.CRAWLER_TYPE == "creator":
                if config.CREATOR_MODE:
                    for creator_url in config.BILI_CREATOR_ID_LIST:
                        try:
                            creator_info = parse_creator_info_from_url(creator_url)
                            utils.logger.info(f"[BilibiliCrawler.start] Parsed creator ID: {creator_info.creator_id} from {creator_url}")
                            await self.get_creator_videos(int(creator_info.creator_id))
                        except ValueError as e:
                            utils.logger.error(f"[BilibiliCrawler.start] Failed to parse creator URL: {e}")
                            continue
                else:
                    await self.get_all_creator_details(config.BILI_CREATOR_ID_LIST)
            else:
                pass
            utils.logger.info("[BilibiliCrawler.start] Bilibili Crawler finished ...")

    async def search(self):
        """
        search bilibili video
        """
        # Search for video and retrieve their comment information.
        if config.BILI_SEARCH_MODE == "normal":
            await self.search_by_keywords()
        elif config.BILI_SEARCH_MODE == "all_in_time_range":
            await self.search_by_keywords_in_time_range(daily_limit=False)
        elif config.BILI_SEARCH_MODE == "daily_limit_in_time_range":
            await self.search_by_keywords_in_time_range(daily_limit=True)
        else:
            utils.logger.warning(f"Unknown BILI_SEARCH_MODE: {config.BILI_SEARCH_MODE}")

    @staticmethod
    async def get_pubtime_datetime(
        start: str = config.START_DAY,
        end: str = config.END_DAY,
    ) -> Tuple[str, str]:
        """
        Get bilibili publish start timestamp pubtime_begin_s and publish end timestamp pubtime_end_s
        ---
        :param start: Publish date start time, YYYY-MM-DD
        :param end: Publish date end time, YYYY-MM-DD

        Note
        ---
        - Search time range is from start to end, including both start and end
        - To search content from the same day, to include search content from that day, pubtime_end_s should be pubtime_begin_s plus one day minus one second, i.e., the last second of start day
            - For example, searching only 2024-01-05 content, pubtime_begin_s = 1704384000, pubtime_end_s = 1704470399
              Converted to readable datetime objects: pubtime_begin_s = datetime.datetime(2024, 1, 5, 0, 0), pubtime_end_s = datetime.datetime(2024, 1, 5, 23, 59, 59)
        - To search content from start to end, to include search content from end day, pubtime_end_s should be pubtime_end_s plus one day minus one second, i.e., the last second of end day
            - For example, searching 2024-01-05 - 2024-01-06 content, pubtime_begin_s = 1704384000, pubtime_end_s = 1704556799
              Converted to readable datetime objects: pubtime_begin_s = datetime.datetime(2024, 1, 5, 0, 0), pubtime_end_s = datetime.datetime(2024, 1, 6, 23, 59, 59)
        """
        # Convert start and end to datetime objects
        start_day: datetime = datetime.strptime(start, "%Y-%m-%d")
        end_day: datetime = datetime.strptime(end, "%Y-%m-%d")
        if start_day > end_day:
            raise ValueError("Wrong time range, please check your start and end argument, to ensure that the start cannot exceed end")
        elif start_day == end_day:  # Searching content from the same day
            end_day = (start_day + timedelta(days=1) - timedelta(seconds=1))  # Set end_day to start_day + 1 day - 1 second
        else:  # Searching from start to end
            end_day = (end_day + timedelta(days=1) - timedelta(seconds=1))  # Set end_day to end_day + 1 day - 1 second
        # Convert back to timestamps
        return str(int(start_day.timestamp())), str(int(end_day.timestamp()))

    async def search_by_keywords(self):
        """
        search bilibili video with keywords in normal mode
        :return:
        """
        utils.logger.info("[BilibiliCrawler.search_by_keywords] Begin search bilibli keywords")
        bili_limit_count = 20  # bilibili limit page fixed value
        target_count = getattr(config, "USER_TARGET_NOTES_COUNT", config.CRAWLER_MAX_NOTES_COUNT)
        if config.CRAWLER_MAX_NOTES_COUNT < bili_limit_count:
            config.CRAWLER_MAX_NOTES_COUNT = bili_limit_count
        collected_total = 0
        seen_aids = set()     # 搜索结果翻页会重复返回同一个视频，按 aid 去重
        author_mids: List[str] = []   # 大图模式：记录作者，稍后抓其动态图片
        start_page = config.START_PAGE  # start page number
        for keyword in config.KEYWORDS.split(","):
            source_keyword_var.set(keyword)
            utils.logger.info(f"[BilibiliCrawler.search_by_keywords] Current search keyword: {keyword}")
            page = 1
            _large = getattr(config, "LARGE_IMAGE_MODE", False)
            # 与小红书/微博一致：带日期过滤时页数上限放宽，连续两页零收获就收手
            _pages_needed = max(3, (target_count + bili_limit_count - 1) // bili_limit_count)
            _max_pages = 15 if (_large or date_filter.start_ts()) else _pages_needed
            empty_pages = 0
            while page <= _max_pages:
                if page < start_page:
                    utils.logger.info(f"[BilibiliCrawler.search_by_keywords] Skip page: {page}")
                    page += 1
                    continue

                utils.logger.info(f"[BilibiliCrawler.search_by_keywords] search bilibili keyword: {keyword}, page: {page}")
                video_id_list: List[str] = []
                _page_start_total = collected_total
                videos_res = await self.bili_client.search_video_by_keyword(
                    keyword=keyword,
                    page=page,
                    page_size=bili_limit_count,
                    order=SearchOrderType.DEFAULT,
                    pubtime_begin_s=int(date_filter.start_ts() or 0),  # 发布日期起
                    pubtime_end_s=0,  # Publish date end timestamp
                )
                video_list: List[Dict] = videos_res.get("result")

                if not video_list:
                    utils.logger.info(f"[BilibiliCrawler.search_by_keywords] No more videos for '{keyword}', moving to next keyword.")
                    break

                semaphore = asyncio.Semaphore(config.MAX_CONCURRENCY_NUM)
                task_list = []
                try:
                    task_list = [self.get_video_info_task(aid=video_item.get("aid"), bvid="", semaphore=semaphore) for video_item in video_list]
                except Exception as e:
                    utils.logger.warning(f"[BilibiliCrawler.search_by_keywords] error in the task list. The video for this page will not be included. {e}")
                video_items = await asyncio.gather(*task_list)
                for video_item in video_items:
                    if not video_item:
                        continue
                    if collected_total >= target_count:
                        break
                    _aid = str((video_item.get("View") or {}).get("aid") or "")
                    if _aid and _aid in seen_aids:
                        utils.logger.info("[去重] 重复视频，跳过: %s", _aid)
                        continue
                    if not date_filter.is_after((video_item.get("View") or {}).get("pubdate")):
                        utils.logger.info("[日期过滤] 早于起始日期，跳过: %s",
                                          (video_item.get("View") or {}).get("bvid"))
                        continue
                    if getattr(config, "LARGE_IMAGE_MODE", False):
                        # 大图模式：不看封面，只看该视频评论区是否含合格大图
                        view: Dict = video_item.get("View") or {}
                        aid = view.get("aid")
                        kept_imgs = 0
                        if aid:
                            kept_imgs = await self._crawl_large_image_comments(
                                str(aid),
                                getattr(config, "CRAWLER_MAX_COMMENTS_COUNT_SINGLENOTES", 10))
                        if not kept_imgs:
                            utils.logger.info(
                                "[大图模式] 评论区无合格大图，跳过视频: %s", view.get("bvid"))
                            continue
                        video_id_list.append(aid)
                        seen_aids.add(str(aid))
                        await bilibili_store.update_bilibili_video(video_item)
                        await bilibili_store.update_up_info(video_item)
                        collected_total += 1
                        owner: Dict = view.get("owner") or {}
                        mid = owner.get("mid")
                        if mid and str(mid) not in author_mids:
                            author_mids.append(str(mid))
                    else:
                        video_id_list.append(video_item.get("View").get("aid"))
                        seen_aids.add(_aid)
                        await bilibili_store.update_bilibili_video(video_item)
                        await bilibili_store.update_up_info(video_item)
                        await self.download_media(video_item, semaphore)
                        collected_total += 1
                page += 1
                utils.logger.info(f"[BilibiliCrawler.search_by_keywords] 已抓取 {collected_total}/{target_count} 条")
                if collected_total == _page_start_total:
                    empty_pages += 1
                else:
                    empty_pages = 0
                if empty_pages >= 2 and not _large:
                    utils.logger.warning(
                        "[日期过滤] 连续 %d 页没有符合日期的新视频，停止翻页", empty_pages)
                    break

                # 先抓本轮视频的评论（否则达标就 break，评论永远抓不到）
                # 大图模式已在上面逐条抓过（用于判定合格），不再重复
                if video_id_list and not getattr(config, "LARGE_IMAGE_MODE", False):
                    await self.batch_get_video_comments(video_id_list)

                if collected_total >= target_count:
                    utils.logger.info(f"[BilibiliCrawler.search_by_keywords] 已达目标条数 {target_count}，停止")
                    break

                # Sleep after page navigation
                await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
                utils.logger.info(f"[BilibiliCrawler.search_by_keywords] Sleeping for {config.CRAWLER_MAX_SLEEP_SEC} seconds after page {page-1}")

        # 大图模式：顺带抓作者动态里的图片
        if getattr(config, "LARGE_IMAGE_MODE", False) and author_mids:
            utils.logger.info(f"[BilibiliCrawler] 大图模式：抓取 {len(author_mids)} 位作者的动态图片")
            for mid in author_mids:
                max_dyn = getattr(config, "CRAWLER_MAX_DYNAMICS_COUNT_SINGLENOTES", 20)
                try:
                    await self.bili_client.get_creator_all_dynamics(
                        creator_info={"id": mid, "name": ""},
                        crawl_interval=config.CRAWLER_MAX_SLEEP_SEC,
                        callback=self._dynamics_callback,
                        max_count=max_dyn,
                    )
                    continue
                except Exception as exc:
                    utils.logger.warning(
                        f"[BilibiliCrawler] 作者 {mid} 动态接口直连失败（多半是 412 风控），"
                        f"改用浏览器内请求: {str(exc)[:80]}")
                try:
                    await self._crawl_dynamics_via_browser(mid, max_dyn)
                except Exception as exc:
                    utils.logger.error(f"[BilibiliCrawler] 作者 {mid} 动态抓取失败: {exc}")

        if collected_total < target_count:
            utils.logger.warning(
                "[BilibiliCrawler.search] 目标 %d 条，实际 %d 条：差额被日期过滤"
                "（起始日期之后的视频就这么多）或大图体积阈值筛掉的，不是数据丢了。",
                target_count, collected_total)

    async def _dynamics_via_browser(self, mid: str, offset: str = "") -> Dict:
        """在已登录的页面里 fetch 动态列表：带上浏览器 cookie / referer，避开 API 直连的 412"""
        page = getattr(self, "context_page", None)
        if page is None:
            return {}
        space = f"https://space.bilibili.com/{mid}/dynamic"
        try:
            if f"/{mid}/dynamic" not in (page.url or ""):
                await page.goto(space, wait_until="domcontentloaded")
                await asyncio.sleep(1.5)
        except Exception:
            pass
        js = """
        async ([mid, offset]) => {
            const q = new URLSearchParams({
                offset: offset || "",
                host_mid: String(mid),
                platform: "web",
                features: "itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote",
                timezone_offset: "-480",
            });
            const r = await fetch("https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space?" + q.toString(),
                {credentials: "include",
                 headers: {"referer": `https://space.bilibili.com/${mid}/dynamic`}});
            return await r.text();
        }
        """
        try:
            txt = await page.evaluate(js, [str(mid), offset or ""])
        except Exception as exc:
            utils.logger.error(f"[BilibiliCrawler] 浏览器内取动态失败: {exc}")
            return {}
        try:
            return json.loads(txt) if txt else {}
        except Exception:
            utils.logger.error("[BilibiliCrawler] 动态返回不是 JSON（大概率仍是风控页）")
            return {}

    async def _crawl_dynamics_via_browser(self, mid: str, max_count: int = 20):
        """分页取动态并交给回调处理（图片 + 动态评论区图片）"""
        offset, total, pages = "", 0, 0
        while total < max_count and pages < 10:
            payload = (await self._dynamics_via_browser(mid, offset)).get("data") or {}
            items = payload.get("items") or []
            if not items:
                utils.logger.info(f"[BilibiliCrawler] 作者 {mid} 浏览器方式也没拿到动态")
                break
            pages += 1
            total += len(items)
            await self._dynamics_callback({"id": mid, "name": ""}, items)
            utils.logger.info(f"[BilibiliCrawler] 作者 {mid} 第 {pages} 页动态 {len(items)} 条")
            if not payload.get("has_more"):
                break
            offset = payload.get("offset") or ""
            if not offset:
                break
            await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)

    # ---------- 大图模式：动态图片 ----------

    @classmethod
    def _extract_dynamic_images(cls, item: Dict, _depth: int = 0) -> List[str]:
        """从一条动态里提取图片原图地址（图文动态 / opus / 转发的原动态）"""
        urls: List[str] = []
        if not isinstance(item, dict):
            return urls
        modules = item.get("modules") or {}
        md = (modules.get("module_dynamic") or {}) if isinstance(modules, dict) else {}
        major = (md.get("major") or {}) if isinstance(md, dict) else {}

        # 图文动态：major.draw.items[].src
        draw = (major.get("draw") or {}) if isinstance(major, dict) else {}
        for it in (draw.get("items") or []) if isinstance(draw, dict) else []:
            if isinstance(it, dict):
                for k in ("src", "url"):
                    u = cls._norm_img_url(it.get(k))
                    if u:
                        urls.append(u)
                        break

        # opus 图文：major.opus.pics[].url
        opus = (major.get("opus") or {}) if isinstance(major, dict) else {}
        for p in (opus.get("pics") or []) if isinstance(opus, dict) else []:
            if isinstance(p, dict):
                for k in ("url", "src"):
                    u = cls._norm_img_url(p.get(k))
                    if u:
                        urls.append(u)
                        break

        # 兜底：顶层 pics
        for p in item.get("pics") or []:
            u = cls._norm_img_url(p)
            if u:
                urls.append(u)

        # 转发动态：图片在原动态里
        if _depth < 2:
            orig = item.get("orig")
            if isinstance(orig, dict):
                urls += cls._extract_dynamic_images(orig, _depth + 1)

        seen, out = set(), []
        for u in urls:
            if u not in seen:
                seen.add(u)
                out.append(u)
        return out

    async def _dynamics_callback(self, creator_info: Dict, dynamics_list: List[Dict]):
        """动态回调：大图模式下只下原图，不落库动态正文（避免表结构依赖）"""
        if not getattr(config, "LARGE_IMAGE_MODE", False):
            return
        try:
            downloader = self._get_media_downloader()
        except Exception as exc:
            utils.logger.error(f"[BilibiliCrawler] 动态图片下载器初始化失败: {exc}")
            return
        kept = 0
        dyn_img = 0
        dyn_cmt = 0
        for idx, dyn in enumerate(dynamics_list):
            dyn_id = str(dyn.get("id_str") or dyn.get("id") or idx)
            urls = self._extract_dynamic_images(dyn)
            for i, url in enumerate(urls, start=1):
                item = MediaItem(
                    url=MediaDownloader._original_url(url),
                    media_type=MediaType.IMAGE,
                    content_id=f"dyn{dyn_id}",
                    stem=f"{i:03d}",
                )
                try:
                    path = await downloader.download(item)
                    if path is not None:
                        kept += 1
                        dyn_img += 1
                except Exception as exc:
                    utils.logger.error(f"[BilibiliCrawler] 动态图片下载失败: {exc}")
            # 动态评论区的图片
            try:
                kept += await self._download_dynamic_comment_images(dyn)
            except Exception as exc:
                utils.logger.debug(f"[BilibiliCrawler] 动态 {dyn_id} 评论图片失败: {exc}")
        utils.logger.info(
            f"[大图模式] 动态 {len(dynamics_list)} 条：正文图片 {dyn_img} 张，"
            f"评论图片 {kept - dyn_img} 张")

    async def _download_dynamic_comment_images(self, dyn: Dict, max_pages: int = 2) -> int:
        """抓一条动态的评论区，把评论里的图片原图下载下来"""
        if not isinstance(dyn, dict):
            return 0
        oid, ctype = self._dyn_comment_target(dyn)
        kept = 0
        for page in range(max_pages):
            try:
                res = await self.bili_client.get_dynamic_comments(dyn, page=page)
            except Exception as exc:
                if page == 0 and not getattr(self, "_dyn_cmt_logged", False):
                    self._dyn_cmt_logged = True
                    utils.logger.info(
                        f"[BilibiliCrawler] 动态评论接口返回「{exc}」，改用浏览器内请求")
                res = await self._reply_via_browser(oid, ctype, page + 1)
            if not isinstance(res, dict):
                break
            replies = res.get("replies") or []
            if os.getenv("BILI_DUMP_CMT") and not getattr(self, "_cmt_dumped", False):
                self._cmt_dumped = True
                try:
                    with open("/tmp/bili_cmt_sample.json", "w", encoding="utf-8") as fh:
                        json.dump({"dyn": dyn.get("id_str"), "dyn_type": dyn.get("type"),
                                   "target": [oid, ctype],
                                   "resp_keys": list(res.keys()),
                                   "replies": replies[:2]}, fh, ensure_ascii=False, indent=2)
                    utils.logger.info("[调试] 评论样本已导出 /tmp/bili_cmt_sample.json")
                except Exception:
                    pass
            if not replies:
                break
            # 动态评论也落库（挂在 dyn<动态ID> 名下），成品里才能按动态归位
            try:
                await bilibili_store.batch_update_bilibili_video_comments(
                    "dyn%s" % (dyn.get("id_str") or dyn.get("id")), replies)
            except Exception as exc:
                utils.logger.debug(f"[BilibiliCrawler] 动态评论落库失败: {exc}")
            await self._download_comment_images(replies)
            got = sum(len(self._extract_comment_images(c)) for c in replies)
            kept += got
            utils.logger.info(
                f"[大图模式] 动态 {dyn.get('id_str')} 第 {page + 1} 页评论 "
                f"{len(replies)} 条，图片 {got} 张")
            cursor = res.get("cursor") or res.get("page") or {}
            if cursor.get("is_end") or (isinstance(cursor.get("count"), int)
                                        and page + 1 >= max_pages):
                break
            await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
        return kept

    @classmethod
    def _dyn_comment_target(cls, dyn: Dict):
        """动态评论的 (oid, type)：分享视频的动态评论挂在视频 aid 上"""
        dyn_id = str((dyn or {}).get("id_str") or (dyn or {}).get("id") or "")
        major = ((((dyn.get("modules") or {}).get("module_dynamic") or {})
                  .get("major") or {}) if isinstance(dyn, dict) else {})
        archive = (major.get("archive") or {}) if isinstance(major, dict) else {}
        if archive.get("aid"):
            return str(archive.get("aid")), 1
        return dyn_id, 11

    async def _reply_via_browser(self, oid: str, ctype: int, pn: int = 1) -> Dict:
        """在页面里 fetch 评论接口（带 cookie/referer，避开签名与风控问题）"""
        page = getattr(self, "context_page", None)
        if page is None or not oid:
            return {}
        js = """
        async ([oid, ctype, pn]) => {
            const q = new URLSearchParams({oid, type: String(ctype), pn: String(pn),
                                           ps: "20", sort: "2"});
            const r = await fetch("https://api.bilibili.com/x/v2/reply?" + q.toString(),
                {credentials: "include",
                 headers: {referer: "https://www.bilibili.com/"}});
            return await r.text();
        }
        """
        try:
            txt = await page.evaluate(js, [str(oid), int(ctype), int(pn)])
            data = json.loads(txt or "{}")
        except Exception as exc:
            utils.logger.debug(f"[BilibiliCrawler] 浏览器内取评论失败: {exc}")
            return {}
        return data.get("data") or {}

    async def search_by_keywords_in_time_range(self, daily_limit: bool):
        """
        Search bilibili video with keywords in a given time range.
        :param daily_limit: if True, strictly limit the number of notes per day and total.
        """
        utils.logger.info(f"[BilibiliCrawler.search_by_keywords_in_time_range] Begin search with daily_limit={daily_limit}")
        bili_limit_count = 20
        start_page = config.START_PAGE

        for keyword in config.KEYWORDS.split(","):
            source_keyword_var.set(keyword)
            utils.logger.info(f"[BilibiliCrawler.search_by_keywords_in_time_range] Current search keyword: {keyword}")
            total_notes_crawled_for_keyword = 0

            for day in pd.date_range(start=config.START_DAY, end=config.END_DAY, freq="D"):
                if (daily_limit and total_notes_crawled_for_keyword >= config.CRAWLER_MAX_NOTES_COUNT):
                    utils.logger.info(f"[BilibiliCrawler.search] Reached CRAWLER_MAX_NOTES_COUNT limit for keyword '{keyword}', skipping remaining days.")
                    break

                if (not daily_limit and total_notes_crawled_for_keyword >= config.CRAWLER_MAX_NOTES_COUNT):
                    utils.logger.info(f"[BilibiliCrawler.search] Reached CRAWLER_MAX_NOTES_COUNT limit for keyword '{keyword}', skipping remaining days.")
                    break

                pubtime_begin_s, pubtime_end_s = await self.get_pubtime_datetime(start=day.strftime("%Y-%m-%d"), end=day.strftime("%Y-%m-%d"))
                page = 1
                notes_count_this_day = 0

                while True:
                    if notes_count_this_day >= config.MAX_NOTES_PER_DAY:
                        utils.logger.info(f"[BilibiliCrawler.search] Reached MAX_NOTES_PER_DAY limit for {day.ctime()}.")
                        break
                    if (daily_limit and total_notes_crawled_for_keyword >= config.CRAWLER_MAX_NOTES_COUNT):
                        utils.logger.info(f"[BilibiliCrawler.search] Reached CRAWLER_MAX_NOTES_COUNT limit for keyword '{keyword}'.")
                        break
                    if (not daily_limit and total_notes_crawled_for_keyword >= config.CRAWLER_MAX_NOTES_COUNT):
                        break

                    try:
                        utils.logger.info(f"[BilibiliCrawler.search] search bilibili keyword: {keyword}, date: {day.ctime()}, page: {page}")
                        video_id_list: List[str] = []
                        videos_res = await self.bili_client.search_video_by_keyword(
                            keyword=keyword,
                            page=page,
                            page_size=bili_limit_count,
                            order=SearchOrderType.DEFAULT,
                            pubtime_begin_s=pubtime_begin_s,
                            pubtime_end_s=pubtime_end_s,
                        )
                        video_list: List[Dict] = videos_res.get("result")

                        if not video_list:
                            utils.logger.info(f"[BilibiliCrawler.search] No more videos for '{keyword}' on {day.ctime()}, moving to next day.")
                            break

                        semaphore = asyncio.Semaphore(config.MAX_CONCURRENCY_NUM)
                        task_list = [self.get_video_info_task(aid=video_item.get("aid"), bvid="", semaphore=semaphore) for video_item in video_list]
                        video_items = await asyncio.gather(*task_list)

                        for video_item in video_items:
                            if video_item:
                                if (daily_limit and total_notes_crawled_for_keyword >= config.CRAWLER_MAX_NOTES_COUNT):
                                    break
                                if (not daily_limit and total_notes_crawled_for_keyword >= config.CRAWLER_MAX_NOTES_COUNT):
                                    break
                                if notes_count_this_day >= config.MAX_NOTES_PER_DAY:
                                    break
                                notes_count_this_day += 1
                                total_notes_crawled_for_keyword += 1
                                video_id_list.append(video_item.get("View").get("aid"))
                                await bilibili_store.update_bilibili_video(video_item)
                                await bilibili_store.update_up_info(video_item)
                                await self.download_media(video_item, semaphore)

                        page += 1

                        # Sleep after page navigation
                        await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
                        utils.logger.info(f"[BilibiliCrawler.search_by_keywords_in_time_range] Sleeping for {config.CRAWLER_MAX_SLEEP_SEC} seconds after page {page-1}")

                        await self.batch_get_video_comments(video_id_list)

                    except Exception as e:
                        utils.logger.error(f"[BilibiliCrawler.search] Error searching on {day.ctime()}: {e}")
                        break

    async def batch_get_video_comments(self, video_id_list: List[str]):
        """
        batch get video comments
        :param video_id_list:
        :return:
        """
        if not config.ENABLE_GET_COMMENTS:
            utils.logger.info(f"[BilibiliCrawler.batch_get_note_comments] Crawling comment mode is not enabled")
            return

        utils.logger.info(f"[BilibiliCrawler.batch_get_video_comments] video ids:{video_id_list}")
        semaphore = asyncio.Semaphore(config.MAX_CONCURRENCY_NUM)
        task_list: List[Task] = []
        for video_id in video_id_list:
            task = asyncio.create_task(self.get_comments(video_id, semaphore), name=video_id)
            task_list.append(task)
        await asyncio.gather(*task_list)

    async def get_comments(self, video_id: str, semaphore: asyncio.Semaphore):
        """
        get comment for video id
        :param video_id:
        :param semaphore:
        :return:
        """
        async with semaphore:
            try:
                # 大图模式：评论数量指「含合格大图的评论条数」，无图/图过小的自动筛掉
                if getattr(config, "LARGE_IMAGE_MODE", False):
                    await self._crawl_large_image_comments(
                        video_id, config.CRAWLER_MAX_COMMENTS_COUNT_SINGLENOTES)
                    return
                utils.logger.info(f"[BilibiliCrawler.get_comments] begin get video_id: {video_id} comments ...")
                await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
                utils.logger.info(f"[BilibiliCrawler.get_comments] Sleeping for {config.CRAWLER_MAX_SLEEP_SEC} seconds after fetching comments for video {video_id}")
                await self.bili_client.get_video_all_comments(
                    video_id=video_id,
                    crawl_interval=config.CRAWLER_MAX_SLEEP_SEC,
                    is_fetch_sub_comments=config.ENABLE_GET_SUB_COMMENTS,
                    callback=self._comment_callback,
                    max_count=config.CRAWLER_MAX_COMMENTS_COUNT_SINGLENOTES,
                )

            except DataFetchError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_comments] get video_id: {video_id} comment error: {ex}")
            except Exception as e:
                utils.logger.error(f"[BilibiliCrawler.get_comments] may be been blocked, err:{e}")
                # Propagate the exception to be caught by the main loop
                raise

    # ---------- 大图模式：按"含大图评论数"抓取 ----------

    async def _crawl_large_image_comments(self, video_id: str, target_qualified: int) -> int:
        """只保留"至少含一张合格大图"的评论，凑够 target_qualified 条即停。

        无图的评论、图片全小于阈值的评论，一律不落库也不计数。
        """
        target = max(1, int(target_qualified))
        try:
            downloader = self._get_media_downloader()
        except Exception as exc:
            utils.logger.error(f"[BilibiliCrawler] 评论图片下载器初始化失败: {exc}")
            return 0

        from .field import CommentOrderType
        qualified = 0
        scanned = 0
        kept_total = 0
        next_page = 0
        pages = 0
        max_pages = 40          # 兜底，避免无限翻页
        max_scan = target * 30  # 兜底，避免扫过多评论

        while qualified < target and pages < max_pages and scanned < max_scan:
            pages += 1
            try:
                res = await self.bili_client.get_video_comments(
                    video_id, CommentOrderType.DEFAULT, next_page)
            except Exception as exc:
                utils.logger.error(f"[BilibiliCrawler] 取评论失败 {video_id}: {exc}")
                break
            replies = res.get("replies") or []
            if not replies:
                break
            cursor = res.get("cursor") or {}

            kept_comments = []
            for comment in replies:
                if qualified >= target:
                    break
                scanned += 1
                urls = self._extract_comment_images(comment)
                if not urls:
                    continue
                rpid = str(comment.get("rpid") or comment.get("id") or "")
                kept = 0
                for i, url in enumerate(urls, start=1):
                    item = MediaItem(
                        url=MediaDownloader._original_url(url),
                        media_type=MediaType.IMAGE,
                        content_id=f"c{rpid}",
                        stem=f"{i:03d}",
                    )
                    try:
                        path = await downloader.download(item)
                        if path is not None:
                            kept += 1
                    except Exception as exc:
                        utils.logger.error(f"[BilibiliCrawler] 评论图片下载失败: {exc}")
                if kept:
                    qualified += 1
                    kept_total += kept
                    kept_comments.append(comment)

            if kept_comments:
                await bilibili_store.batch_update_bilibili_video_comments(video_id, kept_comments)

            utils.logger.info(
                f"[大图模式] {video_id} 已筛得 {qualified}/{target} 条含大图评论（扫过 {scanned} 条）")
            if cursor.get("is_end", True):
                break
            next_page = cursor.get("next") or 0
            await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
        return kept_total

    # ---------- 大图模式：评论区图片 ----------

    _IMG_KEYS = ("img_src", "img_url", "imgUrl", "url")

    @staticmethod
    def _norm_img_url(u) -> str:
        """B 站图片常见 `//i0.hdslb.com/...` 这种协议相对地址，统一补成 https"""
        if not isinstance(u, str) or not u:
            return ""
        if u.startswith("//"):
            return "https:" + u
        return u if u.startswith("http") else ""

    @classmethod
    def _extract_comment_images(cls, comment: Dict) -> List[str]:
        """从一条评论里提取图片原图地址"""
        urls: List[str] = []
        if not isinstance(comment, dict):
            return urls
        content = comment.get("content")
        containers = [content] if isinstance(content, dict) else []
        containers.append(comment)
        for box in containers:
            if not isinstance(box, dict):
                continue
            pics = box.get("pictures") or box.get("pic")
            if isinstance(pics, list):
                for p in pics:
                    if isinstance(p, dict):
                        for k in cls._IMG_KEYS:
                            u = cls._norm_img_url(p.get(k))
                            if u:
                                urls.append(u)
                                break
                    else:
                        u = cls._norm_img_url(p)
                        if u:
                            urls.append(u)
            elif isinstance(pics, dict):
                for k in cls._IMG_KEYS:
                    u = cls._norm_img_url(pics.get(k))
                    if u:
                        urls.append(u)
                        break
            else:
                u = cls._norm_img_url(pics)
                if u:
                    urls.append(u)
        # 去重保序
        seen = set()
        out = []
        for u in urls:
            if u not in seen:
                seen.add(u)
                out.append(u)
        return out

    async def _comment_callback(self, video_id: str, comment_list: List[Dict]):
        """评论落库；大图模式下额外下载评论图片的原图"""
        await bilibili_store.batch_update_bilibili_video_comments(video_id, comment_list)
        if not getattr(config, "LARGE_IMAGE_MODE", False):
            return
        await self._download_comment_images(comment_list)

    async def _download_comment_images(self, comment_list: List[Dict]):
        try:
            downloader = self._get_media_downloader()
        except Exception as exc:
            utils.logger.error(f"[BilibiliCrawler] 评论图片下载器初始化失败: {exc}")
            return
        total = 0
        for comment in comment_list:
            rpid = str(comment.get("rpid") or comment.get("id") or "")
            if not rpid:
                continue
            urls = self._extract_comment_images(comment)
            for idx, url in enumerate(urls, start=1):
                original = MediaDownloader._original_url(url)
                item = MediaItem(
                    url=original,
                    media_type=MediaType.IMAGE,
                    content_id=f"c{rpid}",
                    stem=f"{idx:03d}",
                )
                try:
                    path = await downloader.download(item)
                    if path is not None:
                        total += 1
                except Exception as exc:
                    utils.logger.error(f"[BilibiliCrawler] 评论图片下载失败 {url}: {exc}")
        if total:
            utils.logger.info(f"[大图模式] 本批评论图片保留 {total} 张（≥阈值）")

    async def get_creator_videos(self, creator_id: int):
        """
        get videos for a creator
        :return:
        """
        ps = 30
        pn = 1
        while True:
            result = await self.bili_client.get_creator_videos(creator_id, pn, ps)
            video_bvids_list = [video["bvid"] for video in result["list"]["vlist"]]
            await self.get_specified_videos(video_bvids_list)
            if int(result["page"]["count"]) <= pn * ps:
                break
            await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
            utils.logger.info(f"[BilibiliCrawler.get_creator_videos] Sleeping for {config.CRAWLER_MAX_SLEEP_SEC} seconds after page {pn}")
            pn += 1

    async def get_specified_videos(self, video_url_list: List[str]):
        """
        get specified videos info from URLs or BV IDs
        :param video_url_list: List of video URLs or BV IDs
        :return:
        """
        utils.logger.info("[BilibiliCrawler.get_specified_videos] Parsing video URLs...")
        bvids_list = []
        for video_url in video_url_list:
            try:
                video_info = parse_video_info_from_url(video_url)
                bvids_list.append(video_info.video_id)
                utils.logger.info(f"[BilibiliCrawler.get_specified_videos] Parsed video ID: {video_info.video_id} from {video_url}")
            except ValueError as e:
                utils.logger.error(f"[BilibiliCrawler.get_specified_videos] Failed to parse video URL: {e}")
                continue

        semaphore = asyncio.Semaphore(config.MAX_CONCURRENCY_NUM)
        task_list = [self.get_video_info_task(aid=0, bvid=video_id, semaphore=semaphore) for video_id in bvids_list]
        video_details = await asyncio.gather(*task_list)
        video_aids_list = []
        for video_detail in video_details:
            if video_detail is not None:
                video_item_view: Dict = video_detail.get("View")
                video_aid: str = video_item_view.get("aid")
                if video_aid:
                    video_aids_list.append(video_aid)
                await bilibili_store.update_bilibili_video(video_detail)
                await bilibili_store.update_up_info(video_detail)
                await self.download_media(video_detail, semaphore)
        await self.batch_get_video_comments(video_aids_list)

    async def get_video_info_task(self, aid: int, bvid: str, semaphore: asyncio.Semaphore) -> Optional[Dict]:
        """
        Get video detail task
        :param aid:
        :param bvid:
        :param semaphore:
        :return:
        """
        async with semaphore:
            try:
                result = await self.bili_client.get_video_info(aid=aid, bvid=bvid)

                # Sleep after fetching video details
                await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
                utils.logger.info(f"[BilibiliCrawler.get_video_info_task] Sleeping for {config.CRAWLER_MAX_SLEEP_SEC} seconds after fetching video details {bvid or aid}")

                return result
            except DataFetchError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_video_info_task] Get video detail error: {ex}")
                return None
            except KeyError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_video_info_task] have not fund note detail video_id:{bvid}, err: {ex}")
                return None
            except Exception as ex:
                # 网络抖动 / ConnectError / 超时等，跳过该视频，不让整批任务崩溃
                utils.logger.error(f"[BilibiliCrawler.get_video_info_task] Unexpected error for video {bvid or aid}: {type(ex).__name__}: {ex}")
                return None

    async def get_video_play_url_task(
        self,
        aid: int,
        cid: int,
        semaphore: asyncio.Semaphore,
        fnval: int = bili_media.DASH_FNVAL,
    ) -> Union[Dict, None]:
        """
        Get video play url
        :param aid:
        :param cid:
        :param semaphore:
        :param fnval: 媒体格式位掩码，默认请求 DASH 分轨流
        :return:
        """
        async with semaphore:
            try:
                result = await self.bili_client.get_video_play_url(aid=aid, cid=cid, fnval=fnval)
                return result
            except DataFetchError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_video_play_url_task] Get video play url error: {ex}")
                return None
            except KeyError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_video_play_url_task] have not fund play url from :{aid}|{cid}, err: {ex}")
                return None

    async def create_bilibili_client(self, httpx_proxy: Optional[str]) -> BilibiliClient:
        """
        create bilibili client
        :param httpx_proxy: httpx proxy
        :return: bilibili client
        """
        utils.logger.info("[BilibiliCrawler.create_bilibili_client] Begin create bilibili API client ...")
        cookie_str, cookie_dict = await utils.convert_browser_context_cookies(
            self.browser_context,
            urls=self.cookie_urls,
        )
        bilibili_client_obj = BilibiliClient(
            proxy=httpx_proxy,
            headers={
                "User-Agent": self.user_agent,
                "Cookie": cookie_str,
                "Origin": "https://www.bilibili.com",
                "Referer": "https://www.bilibili.com",
                "Content-Type": "application/json;charset=UTF-8",
            },
            playwright_page=self.context_page,
            cookie_dict=cookie_dict,
            proxy_ip_pool=self.ip_proxy_pool,  # Pass proxy pool for automatic refresh
        )
        return bilibili_client_obj

    async def launch_browser(
        self,
        chromium: BrowserType,
        playwright_proxy: Optional[Dict],
        user_agent: Optional[str],
        headless: bool = True,
    ) -> BrowserContext:
        """
        launch browser and create browser context
        :param chromium: chromium browser
        :param playwright_proxy: playwright proxy
        :param user_agent: user agent
        :param headless: headless mode
        :return: browser context
        """
        utils.logger.info("[BilibiliCrawler.launch_browser] Begin create browser context ...")
        if config.SAVE_LOGIN_STATE:
            # feat issue #14
            # we will save login state to avoid login every time
            user_data_dir = os.path.join(os.getcwd(), "browser_data", config.USER_DATA_DIR % config.PLATFORM)  # type: ignore
            browser_context = await chromium.launch_persistent_context(
                user_data_dir=user_data_dir,
                accept_downloads=True,
                headless=headless,
                proxy=playwright_proxy,  # type: ignore
                viewport={
                    "width": 1920,
                    "height": 1080
                },
                user_agent=user_agent,
                channel="chrome",  # Use system's stable Chrome version
            )
            return browser_context
        else:
            # type: ignore
            browser = await chromium.launch(headless=headless, proxy=playwright_proxy, channel="chrome")
            browser_context = await browser.new_context(viewport={"width": 1920, "height": 1080}, user_agent=user_agent)
            return browser_context

    async def launch_browser_with_cdp(
        self,
        playwright: Playwright,
        playwright_proxy: Optional[Dict],
        user_agent: Optional[str],
        headless: bool = True,
    ) -> BrowserContext:
        """
        Launch browser using CDP mode
        """
        try:
            self.cdp_manager = CDPBrowserManager()
            browser_context = await self.cdp_manager.launch_and_connect(
                playwright=playwright,
                playwright_proxy=playwright_proxy,
                user_agent=user_agent,
                headless=headless,
            )

            # Display browser information
            browser_info = await self.cdp_manager.get_browser_info()
            utils.logger.info(f"[BilibiliCrawler] CDP browser info: {browser_info}")

            return browser_context

        except Exception as e:
            utils.logger.error(f"[BilibiliCrawler] CDP mode launch failed, fallback to standard mode: {e}")
            # Fallback to standard mode
            chromium = playwright.chromium
            return await self.launch_browser(chromium, playwright_proxy, user_agent, headless)

    async def close(self):
        """Close browser context"""
        try:
            # If using CDP mode, special handling is required
            if self.cdp_manager:
                await self.cdp_manager.cleanup()
                self.cdp_manager = None
            elif self.browser_context:
                await self.browser_context.close()
            utils.logger.info("[BilibiliCrawler.close] Browser context closed ...")
        except TargetClosedError:
            utils.logger.warning("[BilibiliCrawler.close] Browser context was already closed.")
        except Exception as e:
            utils.logger.error(f"[BilibiliCrawler.close] An error occurred during close: {e}")

    async def download_media(self, video_item: Dict, semaphore: asyncio.Semaphore) -> int:
        """下载 B 站视频与封面；返回实际保留的图片张数（大图模式判合格用）。

        大图模式下只取封面原图，不请求 playurl、不下视频。
        """
        if not config.ENABLE_GET_MEDIA:
            return 0

        # 大图模式：封面不下载（只保留动态大图与评论区大图）
        if getattr(config, "LARGE_IMAGE_MODE", False):
            return 0

        try:
            await self._download_media(video_item, semaphore)
        except Exception as exc:
            # 媒体下载是旁路能力：playurl 是额外的接口调用，网络抖动不能中断爬取主流程
            utils.logger.error(f"[BilibiliCrawler.download_media] 媒体下载异常: {exc}")
        return 0

    async def _download_media(self, video_item: Dict, semaphore: asyncio.Semaphore) -> None:
        video_item_view: Dict = video_item.get("View") or {}
        aid = video_item_view.get("aid")
        cid = video_item_view.get("cid")
        content_id = video_item_view.get("bvid") or (str(aid) if aid else "")
        if not content_id:
            utils.logger.warning("[BilibiliCrawler.download_media] 缺少 aid/bvid，跳过媒体下载")
            return

        downloader = self._get_media_downloader()

        cover_item = bili_media.build_cover_item(video_item_view, content_id)
        if cover_item is not None:
            await downloader.download(cover_item)

        if not aid or not cid:
            utils.logger.warning("[BilibiliCrawler.download_media] 缺少 aid/cid，无法获取播放地址")
            return

        # ffmpeg 是否可用在请求之前就是确定的（进程内缓存），据此一次性决定 fnval：
        # 没装 ffmpeg 却先按 DASH 请求一次，既多打一次风控最敏感的 playurl 接口，
        # 也拿不到可用的 durl
        dash_supported = is_ffmpeg_available()
        play_fnval = bili_media.DASH_FNVAL if dash_supported else bili_media.MP4_FNVAL
        play_info = await self.get_video_play_url_task(aid, cid, semaphore, fnval=play_fnval)
        await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
        if play_info is None:
            utils.logger.error("[BilibiliCrawler.download_media] 获取播放地址失败")
            return

        if dash_supported:
            # 逐档降级：未登录或权限不足时 B 站会返回高清晰度 URL，但实际取流被 CDN 403，
            # 此时退到更低的可用档位往往能成功，比直接放弃（或退回更低质的直链）更好
            quality: Optional[int] = getattr(config, "BILI_QN", 80)
            while quality is not None:
                dash_item = bili_media.build_dash_item(play_info, content_id, preferred_quality=quality)
                if dash_item is None:
                    break
                if await downloader.download(dash_item) is not None:
                    return
                lower_quality = bili_media.next_lower_quality(play_info, quality)
                if lower_quality is None:
                    break
                utils.logger.warning(
                    f"[BilibiliCrawler.download_media] 清晰度 {quality} 取流失败，降级到 {lower_quality}"
                )
                quality = lower_quality

            utils.logger.warning("[BilibiliCrawler.download_media] DASH 路径失败，降级为 mp4 直链")
        else:
            utils.logger.info("[BilibiliCrawler.download_media] 未检测到 ffmpeg，使用 mp4 直链下载（低清晰度）")

        durl_play_info = play_info
        durl_item = bili_media.build_durl_item(durl_play_info, content_id)
        if durl_item is None:
            # DASH 请求不会返回 durl，需要再按 mp4 格式请求一次
            durl_play_info = await self.get_video_play_url_task(
                aid, cid, semaphore, fnval=bili_media.MP4_FNVAL
            ) or {}
            await asyncio.sleep(config.CRAWLER_MAX_SLEEP_SEC)
            durl_item = bili_media.build_durl_item(durl_play_info, content_id)

        if durl_item is None:
            utils.logger.error(
                f"[BilibiliCrawler.download_media] 未能获取到视频直链 aid={aid} cid={cid}"
            )
            return

        segment_count = bili_media.count_durl_segments(durl_play_info)
        if segment_count > 1:
            utils.logger.warning(
                f"[BilibiliCrawler.download_media] 该视频直链被切成 {segment_count} 段，"
                f"当前仅下载体积最大的一段，文件可能不完整；"
                f"确认本机 ffmpeg 可用后走 DASH 路径可获取完整视频"
            )

        await downloader.download(durl_item)

    def _get_media_downloader(self) -> MediaDownloader:
        """惰性创建媒体下载器，并同步最新的代理与 Cookie（两者都会就地刷新）"""
        if self._media_downloader is None:
            self._media_downloader = MediaDownloader(
                platform="bili",
                proxy=getattr(self.bili_client, "proxy", None),
                extra_headers=self._media_headers(),
            )
        else:
            self._media_downloader.update_credentials(
                proxy=getattr(self.bili_client, "proxy", None),
                extra_headers=self._media_headers(),
            )
        return self._media_downloader

    def _media_headers(self) -> Dict:
        """媒体请求头：平台 Referer（防盗链）+ UA。

        B 站清晰度由 playurl 接口依据 Cookie 决定，返回的直链里已固化流版本，
        且带 deadline/upsig 签名，下载本身不需要 Cookie（已实测无 Cookie 可直接取流），
        因此不透传 Cookie，避免把账号凭证扩散到 CDN 域名。
        """
        headers = {"Referer": "https://www.bilibili.com/"}
        client_headers = getattr(self.bili_client, "headers", {}) or {}
        if client_headers.get("User-Agent"):
            headers["User-Agent"] = client_headers["User-Agent"]
        return headers

    async def get_all_creator_details(self, creator_url_list: List[str]):
        """
        creator_url_list: get details for creator from creator URL list
        """
        utils.logger.info(f"[BilibiliCrawler.get_all_creator_details] Crawling the details of creators")
        utils.logger.info(f"[BilibiliCrawler.get_all_creator_details] Parsing creator URLs...")

        creator_id_list = []
        for creator_url in creator_url_list:
            try:
                creator_info = parse_creator_info_from_url(creator_url)
                creator_id_list.append(int(creator_info.creator_id))
                utils.logger.info(f"[BilibiliCrawler.get_all_creator_details] Parsed creator ID: {creator_info.creator_id} from {creator_url}")
            except ValueError as e:
                utils.logger.error(f"[BilibiliCrawler.get_all_creator_details] Failed to parse creator URL: {e}")
                continue

        utils.logger.info(f"[BilibiliCrawler.get_all_creator_details] creator ids:{creator_id_list}")

        semaphore = asyncio.Semaphore(config.MAX_CONCURRENCY_NUM)
        task_list: List[Task] = []
        try:
            for creator_id in creator_id_list:
                task = asyncio.create_task(self.get_creator_details(creator_id, semaphore), name=str(creator_id))
                task_list.append(task)
        except Exception as e:
            utils.logger.warning(f"[BilibiliCrawler.get_all_creator_details] error in the task list. The creator will not be included. {e}")

        await asyncio.gather(*task_list)

    async def get_creator_details(self, creator_id: int, semaphore: asyncio.Semaphore):
        """
        get details for creator id
        :param creator_id:
        :param semaphore:
        :return:
        """
        async with semaphore:
            creator_unhandled_info: Dict = await self.bili_client.get_creator_info(creator_id)
            # 教学版：仅保留动态所需的最少字段(内存临时用)，不持久化创作者个人资料。
            creator_info: Dict = {
                "id": creator_id,
                "name": creator_unhandled_info.get("name"),
            }
        # 教学版：不再爬取粉丝/关注列表(其他用户的个人信息)，防骚扰。
        # await self.get_fans(creator_info, semaphore)
        # await self.get_followings(creator_info, semaphore)
        await self.get_dynamics(creator_info, semaphore)

    async def get_fans(self, creator_info: Dict, semaphore: asyncio.Semaphore):
        """
        get fans for creator id
        :param creator_info:
        :param semaphore:
        :return:
        """
        creator_id = creator_info["id"]
        async with semaphore:
            try:
                utils.logger.info(f"[BilibiliCrawler.get_fans] begin get creator_id: {creator_id} fans ...")
                await self.bili_client.get_creator_all_fans(
                    creator_info=creator_info,
                    crawl_interval=config.CRAWLER_MAX_SLEEP_SEC,
                    callback=bilibili_store.batch_update_bilibili_creator_fans,
                    max_count=config.CRAWLER_MAX_CONTACTS_COUNT_SINGLENOTES,
                )

            except DataFetchError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_fans] get creator_id: {creator_id} fans error: {ex}")
            except Exception as e:
                utils.logger.error(f"[BilibiliCrawler.get_fans] may be been blocked, err:{e}")

    async def get_followings(self, creator_info: Dict, semaphore: asyncio.Semaphore):
        """
        get followings for creator id
        :param creator_info:
        :param semaphore:
        :return:
        """
        creator_id = creator_info["id"]
        async with semaphore:
            try:
                utils.logger.info(f"[BilibiliCrawler.get_followings] begin get creator_id: {creator_id} followings ...")
                await self.bili_client.get_creator_all_followings(
                    creator_info=creator_info,
                    crawl_interval=config.CRAWLER_MAX_SLEEP_SEC,
                    callback=bilibili_store.batch_update_bilibili_creator_followings,
                    max_count=config.CRAWLER_MAX_CONTACTS_COUNT_SINGLENOTES,
                )

            except DataFetchError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_followings] get creator_id: {creator_id} followings error: {ex}")
            except Exception as e:
                utils.logger.error(f"[BilibiliCrawler.get_followings] may be been blocked, err:{e}")

    async def get_dynamics(self, creator_info: Dict, semaphore: asyncio.Semaphore):
        """
        get dynamics for creator id
        :param creator_info:
        :param semaphore:
        :return:
        """
        creator_id = creator_info["id"]
        async with semaphore:
            try:
                utils.logger.info(f"[BilibiliCrawler.get_dynamics] begin get creator_id: {creator_id} dynamics ...")
                await self.bili_client.get_creator_all_dynamics(
                    creator_info=creator_info,
                    crawl_interval=config.CRAWLER_MAX_SLEEP_SEC,
                    callback=bilibili_store.batch_update_bilibili_creator_dynamics,
                    max_count=config.CRAWLER_MAX_DYNAMICS_COUNT_SINGLENOTES,
                )

            except DataFetchError as ex:
                utils.logger.error(f"[BilibiliCrawler.get_dynamics] get creator_id: {creator_id} dynamics error: {ex}")
            except Exception as e:
                utils.logger.error(f"[BilibiliCrawler.get_dynamics] may be been blocked, err:{e}")
