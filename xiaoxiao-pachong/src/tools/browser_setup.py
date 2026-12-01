# -*- coding: utf-8 -*-
"""浏览器来源解析：只用 playwright 内置 Chromium

行为统一、便于整包移植：不扫描系统 Chrome/Edge，不认自定义路径。
1. playwright 自带的 Chromium（`playwright install chromium` 下载，约 150MB）
2. 都没有 → 自动下载内置 Chromium 并返回其路径
"""
import os
import subprocess
import sys
from pathlib import Path
from typing import Optional

# playwright 的浏览器缓存目录（跨平台）
_BASE = Path(__file__).resolve().parent.parent
_CACHE_DIRS = [
    os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or "",
    str(_BASE / ".pw-browsers"),        # 项目自带的浏览器（整包拷走就能离线用）
    os.path.expanduser("~/Library/Caches/ms-playwright"),      # macOS
    os.path.expanduser("~/.cache/ms-playwright"),              # Linux
    os.path.join(os.environ.get("LOCALAPPDATA", ""), "ms-playwright"),  # Windows
]


def playwright_chromium() -> str:
    """playwright 自带的 Chromium（未安装返回空串）"""
    # 先看下载目录里有没有
    names = ["chrome-mac/Chromium.app/Contents/MacOS/Chromium",
             "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
             "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/"
             "Google Chrome for Testing",
             "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/"
             "Google Chrome for Testing",
             "chrome-linux/chrome",
             "chrome-win/chrome.exe"]
    for base in _CACHE_DIRS:
        if not base or not os.path.isdir(base):
            continue
        for sub in sorted(os.listdir(base)):
            if not sub.startswith("chromium-"):
                continue
            for rel in names:
                p = os.path.join(base, sub, rel)
                if os.path.isfile(p):
                    return p
    # 兜底：问 playwright 要
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            p = pw.chromium.executable_path
            if p and os.path.isfile(p):
                return p
    except Exception:
        pass
    return ""


def install_chromium(log=print) -> bool:
    """下载 playwright 内置 Chromium（一次性，约 150MB）

    装到项目内的 .pw-browsers，整包拷走即可离线用；官方 CDN 国内基本不通，走镜像。
    """
    log("正在下载内置浏览器（约 150MB，只需一次）…")
    env = dict(os.environ)
    env["PLAYWRIGHT_BROWSERS_PATH"] = str(_BASE / ".pw-browsers")
    env.setdefault("PLAYWRIGHT_DOWNLOAD_HOST",
                   "https://registry.npmmirror.com/-/binary/playwright")
    try:
        r = subprocess.run([sys.executable, "-m", "playwright", "install", "chromium"],
                           capture_output=True, text=True, timeout=1800, env=env)
        tail = (r.stdout or r.stderr or "").strip().splitlines()
        if tail:
            log(tail[-1][:120])
        return r.returncode == 0
    except Exception as exc:
        log("下载失败：%s" % exc)
        return False


def resolve(auto_install: bool = False, log=print) -> Optional[str]:
    """返回内置 Chromium 的路径；未安装且 auto_install=True 时才下载。

    只用内置 Chromium——不扫描系统 Chrome/Edge，不认自定义路径，
    保证任何一台电脑上行为一致。
    """
    builtin = playwright_chromium()
    if builtin:
        return builtin

    if not auto_install:
        return None
    if install_chromium(log):
        return playwright_chromium()
    return None


def describe(path: Optional[str]) -> str:
    if not path:
        return "未检测到内置 Chromium"
    return "内置 Chromium"
