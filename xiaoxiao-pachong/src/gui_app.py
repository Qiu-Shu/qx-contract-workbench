#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小小爬虫 · 自媒体数据采集工具

视觉风格对齐「立丰脱敏」：暖白底、深红品牌色、细边框圆角控件。
"""
import json
import os
import sys
import re
import urllib.request
import webbrowser
import shutil
import subprocess
import threading
import queue
import time
import tkinter as tk
import tkinter.font as tkfont
from tkinter import ttk, messagebox
from pathlib import Path
from datetime import datetime

# 双击 .app 或终端 PATH 不干净时，execjs 找不到 node 会退化到 Nashorn(Java)，
# 知乎签名直接崩。必须在任何 import execjs 之前把 node 补进 PATH（execjs 在
# import 时就缓存运行时探测结果）。子进程继承本进程环境，一处补齐全线生效。
# 打包版：node 在 app 包内 Resources/runtime/node/bin；源码版：回退到 WorkBuddy 的 node。
def _ensure_node_on_path():
    if shutil.which("node"):
        return
    here = Path(__file__).resolve()
    candidates = [
        here.parent.parent.parent / "runtime" / "node" / "bin",   # 包内（Resources/app/MediaCrawler → Resources）
    ]
    import glob
    candidates += [Path(p) for p in glob.glob(
        str(Path.home() / ".workbuddy" / "binaries" / "node" / "versions" / "*" / "bin"))]
    for bindir in candidates:
        node = bindir / "node"
        if node.is_file() and os.access(node, os.X_OK):
            os.environ["PATH"] = str(bindir) + os.pathsep + os.environ.get("PATH", "")
            return


_ensure_node_on_path()

BASE = Path(__file__).resolve().parent
# 直接用当前 venv 的 python 启动子进程，不依赖外部 uv（打包后机器没有 uv）
UV = sys.executable
VENV_PY = sys.executable
DESKTOP = Path.home() / "Desktop"
APP_NAME = "小小爬虫"
SETTINGS_FILE = BASE / "data" / "_settings.json"

PLATFORMS = {
    "小红书": "xhs", "抖音": "dy", "B站": "bili",
    "微博": "wb", "知乎": "zhihu",
}
DATA_DIRS = {"dy": "douyin", "ks": "kuaishou", "wb": "weibo"}
NO_MEDIA = {"tieba", "zhihu"}
DIR_NAMES = {
    "xhs": "小红书", "douyin": "抖音", "bili": "B站",
    "weibo": "微博", "zhihu": "知乎", "kuaishou": "快手", "tieba": "贴吧",
}

# WorkBuddy 风格：左侧浅灰侧栏 + 右侧白内容区，克制的灰阶 + 极少量品牌色
C = {
    "bg": "#FFFFFF",             # 内容区纯白
    "panel": "#FFFFFF",
    "border": "#E8E8E6",
    "text": "#1A1A1A",
    "muted": "#6B6B68",
    "brand": "#B21A22",          # 保留品牌红用于主按钮/强调
    "brand_hover": "#96151C",
    "brand_soft": "#FDF2F2",
    "ok": "#2E7D5B",
    "ink": "#1A1A1A",
    "subtle": "#9A9A95",
    "surface": "#F7F7F5",        # 侧栏 / 次级面板底色
    "shadow": "#EFEFED",
    "accent": "#8B7CF6",         # 侧栏当前项高亮（淡紫，仿 WorkBuddy）
    "accent_soft": "#F0EEFC",
    "nav_off": "#5F5F5B",
    "sidebar": "#F7F7F5",
    "sidebar_border": "#EBEBE8",
    "hover": "#F0F0ED",
}

# 字体体系：全应用只用 Helvetica Neue（中文自动回退苹方），5 级字号统一
#   F_HERO  20  页头大标题
#   F_TITLE 15  Logo / 主按钮
#   F_BODY  13  正文 / 导航 / 输入框内容
#   F_BTN   12  控件通用（按钮 / 输入框 / 字段标签）
#   F_SUB   11  辅助信息（说明 / 状态 / 计数）
#   F_MONO  11  日志等宽
# 任何地方都只引用常量，不再散落硬编码字号。
F_HERO = ("Helvetica Neue", 20)
F_TITLE = ("Helvetica Neue", 15)
F_BODY = ("Helvetica Neue", 13)
F_BTN = ("Helvetica Neue", 12)
F_SUB = ("Helvetica Neue", 11)
F_MONO = ("Menlo", 11)

# 全部胶囊化：按钮 / 输入框 / 数字框 / 标签一律取高度的一半做圆角（见 pill()）；
# 卡片这类大容器没法真做成胶囊（那会变成半个椭圆），统一用一个柔和的曲度。
RADIUS = 30


def pill(h):
    """控件胶囊圆角：高度的一半（留 1px 描边余量）"""
    return max(1.0, (h - 2) / 2.0)


_DATE_PAT = re.compile(r"(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})")


def normalize_date(raw):
    """把用户随手输入的日期统一成 YYYY-MM-DD。

    支持 2026-11-11 / 2026/11/11 / 2026.11.11 / 2026年11月11日 / 20261111，
    也容忍多打一位（如 22026年11月11日 → 2026-11-11）。无法识别返回 None。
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

# 首次启动的默认值；之后一律以 data/_settings.json 为准
DEFAULTS = {
    "platform": "小红书",
    "mode": "常规采集",
    "keyword": "律师，离婚",
    "notes": "15",
    "comments": "10",
    "start_date": "",
    "min_mb": "2.0",
    "dl_images": True,
    "dl_videos": False,
    "login_mode": "扫码登录",
    "cookie": "",
}


def _px(val, default=200):
    try:
        return int(float(str(val).rstrip("cp")))
    except (ValueError, TypeError):
        return default


def round_pts(x1, y1, x2, y2, r):
    # 半径上限自适应，避免小尺寸控件（如 26px 高的按钮）画出畸形圆角
    r = max(0, min(r, (x2 - x1) / 2, (y2 - y1) / 2))
    return [
        x1 + r, y1, x2 - r, y1, x2, y1, x2, y1 + r,
        x2, y2 - r, x2, y2, x2 - r, y2, x1 + r, y2,
        x1, y2, x1, y2 - r, x1, y1 + r, x1, y1,
    ]


class RButton(tk.Canvas):
    """胶囊按钮（圆角=高度的一半）"""

    def __init__(self, parent, text, command=None, width=90, height=34,
                 radius=None, fill=C["panel"], fg=C["text"], border=C["border"],
                 hover_fill=None, hover_fg=None, hover_border=None,
                 font=F_BTN, bold=False, bg=None):
        super().__init__(parent, width=width, height=height, bd=0,
                         highlightthickness=0, bg=bg or parent["bg"])
        self.command = command
        self.fill, self.fg, self.border = fill, fg, border
        self.hover_fill = hover_fill if hover_fill is not None else fill
        self.hover_fg = hover_fg if hover_fg is not None else C["brand"]
        self.hover_border = hover_border if hover_border is not None else C["brand"]
        self.radius = radius
        self.txt = text
        self.font = (font[0], font[1], "bold") if bold else font
        self.enabled = True
        self._paint(self.fill, self.fg, self.border)
        self.bind("<Enter>", self._on_enter)
        self.bind("<Leave>", self._on_leave)
        self.bind("<Button-1>", self._on_click)
        try:
            self.configure(cursor="pointinghand")
        except tk.TclError:
            pass

    def _paint(self, fill, fg, border):
        self.delete("all")
        w, h = _px(self["width"], 90), _px(self["height"], 34)
        pts = round_pts(1, 1, w - 1, h - 1,
                        pill(h) if self.radius is None else self.radius)
        self.create_polygon(pts, smooth=True, fill=fill, outline=border, width=1)
        self.create_text(w / 2, h / 2 + 0.5, text=self.txt, fill=fg, font=self.font)

    def _on_enter(self, _):
        if self.enabled:
            self._paint(self.hover_fill, self.hover_fg, self.hover_border)

    def _on_leave(self, _):
        if self.enabled:
            self._paint(self.fill, self.fg, self.border)

    def _on_click(self, _):
        if self.enabled and self.command:
            self.command()

    def set_text(self, t):
        self.txt = t
        self._paint(self.fill, self.fg, self.border)

    def set_enabled(self, on, fill=None, fg=None, border=None):
        self.enabled = on
        if fill:
            self.fill = fill
        if fg:
            self.fg = fg
        if border:
            self.border = border
        self._paint(self.fill, self.fg, self.border)


class PrimaryButton(RButton):
    def __init__(self, parent, text, command=None, width=110, height=36, font=F_BTN):
        super().__init__(parent, text, command=command, width=width, height=height,
                         radius=None, fill=C["brand"], fg="#FFFFFF", border=C["brand"],
                         hover_fill=C["brand_hover"], hover_fg="#FFFFFF",
                         hover_border=C["brand_hover"], font=font, bold=True)


class Card(tk.Canvas):
    """白底细边框胶囊卡片 + 柔和投影（大容器用柔和曲度 RADIUS）"""

    def __init__(self, parent, height=330, radius=RADIUS, pad=(18, 16),
                 width=600, accent=None, shadow=False):
        super().__init__(parent, width=width, height=height, bd=0,
                         highlightthickness=0, bg=parent["bg"])
        self.radius = radius
        self.padx, self.pady = pad
        self.accent = accent
        self.shadow = shadow
        self.inner = tk.Frame(self, bg=C["panel"])
        self.bind("<Configure>", self._redraw)
        self._redraw()

    def _redraw(self, e=None):
        # 没有事件时优先用实际像素宽度；注意 Canvas 的 width 选项默认是 "10c"，
        # 直接按选项解析会得到 10，把整张卡片压成一根竖线。
        w = e.width if e else self.winfo_width()
        h = e.height if e else self.winfo_height()
        if w < 20 or h < 20:
            w, h = _px(self["width"], 600), _px(self["height"], 300)
        if w < 20 or h < 20:
            return
        self.delete("cbg")
        # 投影：两层错位的淡色圆角，模拟柔和浮起感
        if self.shadow:
            # 只向下偏移：Canvas 右侧会被 pack 区域裁切，横向投影会被切掉
            for off, col in ((3, "#F1ECE8"), (2, "#F4F0EC")):
                pts = round_pts(2, 1 + off, w - 2, h - 1 + off, self.radius)
                self.create_polygon(pts, smooth=True, fill=col, outline="", tags="cbg")
        # 卡片主体
        pts = round_pts(1, 1, w - 1, h - 1, self.radius)
        self.create_polygon(pts, smooth=True, fill=C["panel"],
                            outline=C["border"], width=1, tags="cbg")
        self.tag_lower("cbg")
        self.inner.place(x=self.padx, y=self.pady,
                         width=w - self.padx * 2, height=h - self.pady * 2)


def fit_card(card, root):
    """按内容实测高度回写卡片高度，避免文字/按钮被卡片边框裁切"""
    try:
        root.update_idletasks()
        need = card.inner.winfo_reqheight() + card.pady * 2 + 6
        if need > 10:
            card.configure(height=need)
    except Exception:
        pass
    card._redraw()


class REntry(tk.Canvas):
    """胶囊输入框"""

    def __init__(self, parent, textvariable=None, height=36, radius=None,
                 bg=C["panel"]):
        super().__init__(parent, height=height, bd=0, highlightthickness=0, bg=bg)
        self.radius = radius
        self._border = C["border"]
        self.entry = tk.Entry(self, textvariable=textvariable, bd=0, relief="flat",
                              bg=C["bg"], fg=C["text"], insertbackground=C["brand"],
                              font=F_BODY, highlightthickness=0)
        self._win = self.create_window(14, height / 2, window=self.entry,
                                       anchor="w", height=height - 8)
        self.bind("<Configure>", self._resize)
        self.entry.bind("<FocusIn>", lambda e: self._draw(C["brand"]))
        self.entry.bind("<FocusOut>", lambda e: self._draw(C["border"]))
        self._draw(C["border"])

    def _draw(self, border):
        self._border = border
        w, h = self.winfo_width(), self.winfo_height()
        if w < 10:
            w, h = _px(self["width"], 300), _px(self["height"], 36)
        self.delete("fld")
        pts = round_pts(1, 1, w - 1, h - 1,
                        pill(h) if self.radius is None else self.radius)
        self.create_polygon(pts, smooth=True, fill=C["bg"],
                            outline=border, width=1, tags="fld")
        self.tag_lower("fld")

    def _resize(self, e):
        self._draw(self._border)
        self.itemconfigure(self._win, width=max(e.width - 28, 30))


class NumInput(tk.Canvas):
    """胶囊数字输入框：直接敲数字，↑↓ / 滚轮微调，回车或失焦自动规范"""

    def __init__(self, parent, var, lo, hi, width=78, height=32, bg=C["panel"],
                 step=1, is_float=False):
        super().__init__(parent, width=width, height=height, bd=0,
                         highlightthickness=0, bg=bg)
        self.var, self.lo, self.hi, self.step = var, lo, hi, step
        self.is_float = is_float
        self._border = C["border"]
        self._cw, self._ch = width, height
        self.value = self._clamp(self._parse(var.get(), lo))
        self.entry = tk.Entry(self, textvariable=var, bd=0, justify="center",
                              bg=C["bg"], fg=C["text"], font=F_BTN,
                              insertbackground=C["brand"], highlightthickness=0,
                              relief="flat")
        self._win = self.create_window(width // 2, height / 2, window=self.entry,
                                       width=width - 22, height=height - 12)
        self.bind("<Configure>", self._resize)
        # 点框内任意位置都能直接输入
        self.bind("<Button-1>", self._focus)
        self.entry.bind("<FocusIn>", self._on_focus)
        self.entry.bind("<FocusOut>", self._commit)
        self.entry.bind("<Return>", self._commit)
        self.entry.bind("<KP_Enter>", self._commit)
        self.entry.bind("<Up>", lambda e: self._bump(self.step))
        self.entry.bind("<Down>", lambda e: self._bump(-self.step))
        self.bind("<MouseWheel>", lambda e: self._bump(self.step if e.delta > 0 else -self.step))
        self._draw()

    # ---------- 绘制 ----------
    def _draw(self):
        self.delete("bg")
        w, h = self._cw, self._ch
        pts = round_pts(1, 1, w - 1, h - 1, pill(h))
        self.create_polygon(pts, smooth=True, fill=C["bg"],
                            outline=self._border, width=1, tags="bg")
        self.tag_lower("bg")

    def _resize(self, e):
        self._cw, self._ch = e.width, e.height
        self._draw()
        self.itemconfigure(self._win, width=max(e.width - 22, 20),
                           height=max(e.height - 12, 16))

    # ---------- 数值 ----------
    @staticmethod
    def _parse(raw, default):
        try:
            return float(str(raw).strip())
        except (ValueError, TypeError):
            m = re.search(r"-?\d+(?:\.\d+)?", str(raw))
            return float(m.group()) if m else float(default)

    def _clamp(self, v):
        return max(float(self.lo), min(float(self.hi), float(v)))

    def _fmt(self, v):
        return ("%.1f" % v) if self.is_float else str(int(round(v)))

    def _apply(self, v):
        self.value = self._clamp(v)
        self.var.set(self._fmt(self.value))

    def _focus(self, _=None):
        self.entry.focus_set()
        self.entry.select_range(0, "end")
        self.entry.icursor("end")

    def _on_focus(self, _=None):
        self._border = C["brand"]
        self._draw()
        self.entry.select_range(0, "end")

    def _commit(self, _=None):
        """失焦 / 回车：把输入框内容规范成合法数字并夹到区间内"""
        self._apply(self._parse(self.var.get(), self.value))
        self._border = C["border"] if self.focus_get() is not self.entry else C["brand"]
        self._draw()
        return "break"

    def _bump(self, delta):
        self._apply(self.value + delta)
        return "break"


class Chip(tk.Canvas):
    """胶囊标签"""

    def __init__(self, parent, text, command=None, on=False, width=None,
                 height=30, font=F_BTN, bg=None):
        self.chip_on = on
        self._text = text
        self._font = font
        self._cmd = command
        try:
            f = tkfont.Font(font=font)
            tw = f.measure(text)
        except Exception:
            tw = len(text) * 13
        w = width or (tw + 32)
        super().__init__(parent, width=w, height=height, bd=0,
                         highlightthickness=0, bg=bg or parent["bg"])
        self.bind("<Button-1>", lambda e: self._cmd and self._cmd())
        self.bind("<Enter>", lambda e: self._paint(hover=True))
        self.bind("<Leave>", lambda e: self._paint(hover=False))
        try:
            self.configure(cursor="pointinghand")
        except tk.TclError:
            pass
        self._paint()

    def _paint(self, hover=False):
        self.delete("all")
        w, h = _px(self["width"], 80), _px(self["height"], 30)
        pts = round_pts(1, 1, w - 1, h - 1, pill(h))
        if self.chip_on or hover:
            fill, border, fg = C["brand_soft"], C["brand"], C["brand"]
        else:
            fill, border, fg = C["bg"], C["border"], C["muted"]
        self.create_polygon(pts, smooth=True, fill=fill, outline=border, width=1)
        self.create_text(w / 2, h / 2 + 0.5, text=self._text, fill=fg,
                         font=(self._font[0], self._font[1],
                               "bold" if self.chip_on else "normal"))

    def set_on(self, on):
        self.chip_on = on
        self._paint()


class ToggleChip(Chip):
    """胶囊开关：替代方框勾选框，绑定 BooleanVar"""

    def __init__(self, parent, text, var, height=28, bg=None):
        self.var = var
        super().__init__(parent, text, command=self._toggle,
                         on=bool(var.get()), height=height, bg=bg)
        var.trace_add("write", lambda *_: self.set_on(bool(self.var.get())))

    def _toggle(self):
        self.var.set(not bool(self.var.get()))


class App:
    def __init__(self, root):
        self.root = root
        self.proc = None
        self.log_queue = queue.Queue()
        # 子线程不能直接动 Tk（macOS 上 root.after 在非主线程会被静默丢弃），
        # 统一走队列，由主线程的 _poll 消费
        self.ui_queue = queue.Queue()
        self.running = False
        self.cfg = self._load_settings()
        self.save_job = None
        p0 = self.cfg.get("platform")
        self.platform_var = tk.StringVar(value=p0 if p0 in PLATFORMS else "小红书")
        self.chips = {}
        self.all_selected = False
        self.api_proc = None
        self.api_port = 8770
        self._log_empty = True
        # 运行日志落盘，便于事后排查
        self.log_dir = BASE / "data" / "_logs"
        try:
            self.log_dir.mkdir(parents=True, exist_ok=True)
            self.log_file = self.log_dir / ("run_%s.log" % time.strftime("%Y%m%d_%H%M%S"))
        except Exception:
            self.log_file = None
        self._build()
        self._poll()

    # ---------- 设置持久化 ----------
    @staticmethod
    def _load_settings():
        cfg = dict(DEFAULTS)
        try:
            raw = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                cfg.update({k: v for k, v in raw.items() if k in DEFAULTS})
        except Exception:
            pass
        return cfg

    def _collect_settings(self):
        return {
            "platform": self.platform_var.get(),
            "mode": self.mode_var.get(),
            "keyword": self.keyword_var.get(),
            "notes": self.notes_var.get(),
            "comments": self.comments_var.get(),
            "start_date": self.start_date_var.get(),
            "min_mb": self.min_mb_var.get(),
            "dl_images": bool(self.dl_images_var.get()),
            "dl_videos": bool(self.dl_videos_var.get()),
            "login_mode": self.login_mode.get(),
            "cookie": self.cookie_var.get(),
        }

    def _schedule_save(self, *_):
        """输入时不逐字写盘，静默 0.6 秒后统一保存"""
        if self.save_job:
            try:
                self.root.after_cancel(self.save_job)
            except Exception:
                pass
        try:
            self.save_job = self.root.after(600, self._write_settings)
        except Exception:
            self.save_job = None

    def _write_settings(self):
        self.save_job = None
        try:
            SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
            SETTINGS_FILE.write_text(
                json.dumps(self._collect_settings(), ensure_ascii=False, indent=2),
                encoding="utf-8")
        except Exception:
            pass

    def _bind_autosave(self):
        for v in (self.platform_var, self.mode_var, self.keyword_var, self.notes_var,
                  self.comments_var, self.start_date_var, self.min_mb_var,
                  self.dl_images_var, self.dl_videos_var, self.login_mode,
                  self.cookie_var):
            v.trace_add("write", self._schedule_save)

    def _build(self):
        self.root.title(APP_NAME)
        self.root.geometry("1080x820")
        self.root.minsize(920, 700)
        self.root.configure(bg=C["bg"])
        self._style_ttk()

        # 左侧栏（固定 218px）+ 右侧内容区
        shell = tk.Frame(self.root, bg=C["bg"])
        shell.pack(fill="both", expand=True)
        self._sidebar(shell)

        self.container = tk.Frame(shell, bg=C["bg"])
        self.container.pack(side="right", fill="both", expand=True)

        self.crawl_page = tk.Frame(self.container, bg=C["bg"])
        self.data_page = tk.Frame(self.container, bg=C["bg"])
        self.origin_page = tk.Frame(self.container, bg=C["bg"])
        self.crawl_page.place(x=0, y=0, relwidth=1, relheight=1)

        self._build_crawl(self.crawl_page)
        self._build_data(self.data_page)
        self._build_origin(self.origin_page)
        self._bind_autosave()
        self.root.after(120, lambda: self._switch(0))  # 初始化侧栏选中态

    def _style_ttk(self):
        st = ttk.Style()
        try:
            st.theme_use("clam")
        except tk.TclError:
            pass
        st.configure("Data.Treeview", background=C["panel"], fieldbackground=C["panel"],
                     foreground=C["text"], borderwidth=0, rowheight=34, font=F_BODY)
        st.configure("Data.Treeview.Heading", background=C["panel"],
                     foreground=C["muted"], borderwidth=0, relief="flat", font=F_BTN)
        st.map("Data.Treeview", background=[("selected", C["brand_soft"])],
               foreground=[("selected", C["text"])])
        st.map("Data.Treeview.Heading", background=[("active", C["panel"])])
        st.layout("Data.Treeview", [("Data.Treeview.treearea", {"sticky": "nswe"})])
        # 细滚动条：跟圆润的卡片配，不要系统那种方块
        for orient in ("Vertical", "Horizontal"):
            name = "Thin.%s.TScrollbar" % orient
            st.configure(name, gripcount=0, background="#DCD6D1", darkcolor=C["bg"],
                         lightcolor=C["bg"], troughcolor=C["bg"], bordercolor=C["bg"],
                         arrowcolor=C["bg"], relief="flat", borderwidth=0,
                         arrowsize=1, width=9)
            st.map(name, background=[("active", "#C6BFB9")])
        # WorkBuddy 风格进度条：低饱和灰紫填充 + 极浅槽，扁平无边框
        st.configure("Brand.Horizontal.TProgressbar", troughcolor="#EFEFED",
                     background=C["accent"], bordercolor=C["panel"],
                     lightcolor=C["accent"], darkcolor=C["accent"],
                     relief="flat", borderwidth=0, thickness=6)

    def _sidebar(self, parent):
        """WorkBuddy 风格左侧栏：Logo / 导航 / 底部状态与 AI 接口"""
        sb = tk.Frame(parent, bg=C["sidebar"], width=218)
        sb.pack(side="left", fill="y")
        sb.pack_propagate(False)
        tk.Frame(sb, bg=C["sidebar_border"], width=1).pack(side="right", fill="y")

        # --- 顶部 Logo ---
        top = tk.Frame(sb, bg=C["sidebar"])
        top.pack(fill="x", padx=18, pady=(20, 24))
        try:
            from PIL import Image, ImageTk, ImageDraw
            img = Image.open(BASE / "assets" / "appicon.png").convert("RGBA")
            img = img.resize((26, 26), Image.LANCZOS)
            mask = Image.new("L", (26, 26), 0)
            ImageDraw.Draw(mask).rounded_rectangle((0, 0, 25, 25), radius=7, fill=255)
            img.putalpha(mask)
            self._icon = ImageTk.PhotoImage(img)
            tk.Label(top, image=self._icon, bg=C["sidebar"], bd=0).pack(
                side="left", padx=(0, 9))
        except Exception:
            pass
        namebox = tk.Frame(top, bg=C["sidebar"])
        namebox.pack(side="left")
        tk.Label(namebox, text=APP_NAME, bg=C["sidebar"], fg=C["ink"],
                 font=F_TITLE).pack(anchor="w")
        tk.Label(namebox, text="v1.2 · 自媒体采集", bg=C["sidebar"], fg=C["subtle"],
                 font=F_SUB).pack(anchor="w")

        # --- 导航菜单 ---
        navsec = tk.Frame(sb, bg=C["sidebar"])
        navsec.pack(fill="x", padx=12)
        tk.Label(navsec, text="工作区", bg=C["sidebar"], fg=C["subtle"],
                 font=F_SUB).pack(anchor="w", padx=8, pady=(0, 8))
        self.nav_buttons = []
        for label, tab in (("采集", 0), ("原图提取", 2), ("数据管理", 1)):
            btn = tk.Frame(navsec, bg=C["sidebar"], cursor="hand2")
            btn.pack(fill="x", pady=1)
            tx = tk.Label(btn, text=label, bg=C["sidebar"], fg=C["nav_off"],
                          font=F_BODY, anchor="w")
            tx.pack(fill="x", padx=14, pady=8)
            for w in (btn, tx):
                w.bind("<Button-1>", lambda _e, t=tab: self._switch(t))
            self.nav_buttons.append((btn, tx, tab))

        # --- 底部：AI 接口 + 状态 ---
        bottom = tk.Frame(sb, bg=C["sidebar"])
        bottom.pack(side="bottom", fill="x", padx=14, pady=(0, 16))
        tk.Frame(bottom, bg=C["sidebar_border"], height=1).pack(fill="x", pady=(0, 12))
        self.api_chip = Chip(bottom, "AI 接口", command=self.toggle_api,
                             on=False, height=30, bg=C["sidebar"])
        self.api_chip.pack(fill="x")
        self.api_hint = tk.Label(bottom, text="", bg=C["sidebar"], fg=C["subtle"],
                                 font=F_SUB)
        self.api_hint.bind("<Button-1>", lambda _e: self.open_api_docs())
        self.api_hint.pack(anchor="w", pady=(4, 10))
        self.status_dot = tk.Canvas(bottom, width=8, height=8, bg=C["sidebar"],
                                    highlightthickness=0)
        self._status_oval = self.status_dot.create_oval(1, 1, 7, 7,
                                                        fill=C["ok"], outline="")
        self.status_dot.pack(side="left", padx=(2, 6))
        self.status = tk.Label(bottom, text="就绪", bg=C["sidebar"], fg=C["muted"],
                               font=F_SUB)
        self.status.pack(side="left")

    def _switch(self, idx):
        for pg in (self.crawl_page, self.data_page, self.origin_page):
            pg.place_forget()
        {0: self.crawl_page, 1: self.data_page, 2: self.origin_page}[idx].place(
            x=0, y=0, relwidth=1, relheight=1)
        if idx == 1:
            self.refresh_data()
        # 侧栏当前项：淡灰底 + 深色文字（无图标、无竖条）
        for btn, tx, tab in self.nav_buttons:
            on = (tab == idx)
            bg = "#EDEDEA" if on else C["sidebar"]
            btn.config(bg=bg)
            tx.config(bg=bg, fg=C["ink"] if on else C["nav_off"])

    def _set_status(self, text, color):
        """侧栏状态：文字 + 小圆点同步变色"""
        self.status.config(text=text, fg=color)
        try:
            self.status_dot.itemconfig(self._status_oval, fill=color)
        except Exception:
            pass

    def _field_label(self, parent, text):
        tk.Label(parent, text=text, bg=C["panel"], fg=C["muted"],
                 font=F_BTN).pack(anchor="w", pady=(0, 5))

    def _page_header(self, page, title, desc):
        """内容区页头：WorkBuddy 风格的左对齐标题 + 灰字说明"""
        hd = tk.Frame(page, bg=C["bg"])
        hd.pack(fill="x", padx=26, pady=(22, 16))
        tk.Label(hd, text=title, bg=C["bg"], fg=C["ink"],
                 font=F_HERO).pack(anchor="w")
        tk.Label(hd, text=desc, bg=C["bg"], fg=C["muted"],
                 font=F_SUB).pack(anchor="w", pady=(5, 0))

    def _build_crawl(self, page):
        self._page_header(page, "采集", "配置平台与关键词，爬取_posts / 评论 / 原图，一键生成画廊与表格")
        card = Card(page, height=340, pad=(24, 18))
        card.pack(fill="x", padx=20)
        self.card = card
        i = card.inner

        def row(gap=9):
            f = tk.Frame(i, bg=C["panel"])
            f.pack(fill="x", pady=(0, gap))
            return f

        def tag(parent, text, gap=8):
            tk.Label(parent, text=text, bg=C["panel"], fg=C["muted"],
                     font=F_BTN).pack(side="left", padx=(0, gap))

        def section(text):
            """分区小标题：淡灰小字"""
            f = tk.Frame(i, bg=C["panel"])
            f.pack(fill="x", pady=(2, 6))
            tk.Label(f, text=text, bg=C["panel"], fg=C["muted"],
                     font=F_BTN).pack(side="left")
            return f

        section("采集目标")
        # ---- 采集模式 ----
        r1 = row()
        tag(r1, "采集模式", 10)
        self.mode_var = tk.StringVar(
            value=self.cfg["mode"] if self.cfg["mode"] in ("常规采集", "大图模式") else "常规采集")
        self.mode_chips = {}
        for nm in ("常规采集", "大图模式"):
            c = Chip(r1, nm, command=lambda n=nm: self._pick_mode(n),
                     on=(nm == self.mode_var.get()))
            c.pack(side="left", padx=(0, 6))
            self.mode_chips[nm] = c
        self.mode_hint = tk.Label(r1, text="", bg=C["panel"], fg=C["muted"], font=F_SUB)
        self.mode_hint.pack(side="right")

        # ---- 平台 ----
        r2 = row()
        tag(r2, "平台", 10)
        for name in PLATFORMS:
            c = Chip(r2, name, command=lambda n=name: self._pick(n),
                     on=(name == self.platform_var.get()))
            c.pack(side="left", padx=(0, 6))
            self.chips[name] = c

        # ---- 关键词 ----
        r3 = row(gap=5)
        tag(r3, "搜索关键词", 10)
        self.keyword_var = tk.StringVar(value=self.cfg["keyword"])
        REntry(r3, textvariable=self.keyword_var).pack(side="left", fill="x",
                                                       expand=True)
        tk.Label(i, text="多个关键词用逗号分隔，中文逗号「，」也可以",
                 bg=C["panel"], fg=C["muted"], font=F_SUB).pack(anchor="w", pady=(0, 10))

        # ---- 采集数量 ----
        r4 = row()
        tag(r4, "采集数量", 12)
        tk.Label(r4, text="帖子 / 视频", bg=C["panel"], fg=C["text"],
                 font=F_BODY).pack(side="left", padx=(0, 7))

        self.notes_var = tk.StringVar(value=str(self.cfg["notes"]))
        NumInput(r4, self.notes_var, 1, 500, width=78).pack(side="left", padx=(0, 5))
        self.notes_unit = tk.Label(r4, text="条", bg=C["panel"], fg=C["muted"],
                                   font=F_BODY)
        self.notes_unit.pack(side="left")
        tk.Label(r4, text="每条评论", bg=C["panel"], fg=C["text"],
                 font=F_BODY).pack(side="left", padx=(18, 7))
        self.comments_var = tk.StringVar(value=str(self.cfg["comments"]))
        NumInput(r4, self.comments_var, 0, 500, width=78).pack(side="left", padx=(0, 5))
        self.comment_unit = tk.Label(r4, text="条（0 = 不抓）", bg=C["panel"],
                                     fg=C["muted"], font=F_BODY)
        self.comment_unit.pack(side="left")

        # 起始日期单独一行：内容区变窄后和采集数量挤在一起，拆开更清爽
        r4b = row(gap=9)
        tag(r4b, "起始日期", 12)
        self.start_date_var = tk.StringVar(value=str(self.cfg["start_date"]))
        de = REntry(r4b, textvariable=self.start_date_var, height=32)
        de.configure(width=150)
        de.pack(side="left")
        tk.Label(r4b, text="只保留此日期之后的内容，留空 = 不限", bg=C["panel"],
                 fg=C["muted"], font=F_SUB).pack(side="left", padx=(10, 0))

        # ---- 媒体 / 阈值 + 登录（同一行）----
        section("下载与登录")
        opts = row(gap=0)

        self.media_frame = tk.Frame(opts, bg=C["panel"])
        tag(self.media_frame, "下载媒体", 10)
        self.dl_images_var = tk.BooleanVar(value=bool(self.cfg["dl_images"]))
        self.dl_videos_var = tk.BooleanVar(value=bool(self.cfg["dl_videos"]))
        self.dl_images_var.trace_add("write", lambda *_: self._refresh_hint())
        for txt, var in (("图片", self.dl_images_var), ("视频", self.dl_videos_var)):
            ToggleChip(self.media_frame, txt, var).pack(side="left", padx=(0, 6))
        self.media_frame.pack(side="left")

        self.large_frame = tk.Frame(opts, bg=C["panel"])
        tag(self.large_frame, "最小体积", 10)
        self.min_mb_var = tk.StringVar(value=str(self.cfg["min_mb"]))
        self.min_mb_var.trace_add("write", lambda *_: self._refresh_hint())
        NumInput(self.large_frame, self.min_mb_var, 0.5, 20, width=82, step=0.5,
                 is_float=True).pack(side="left")
        tk.Label(self.large_frame, text="MB 以上", bg=C["panel"], fg=C["text"],
                 font=F_BODY).pack(side="left", padx=(8, 0))

        self.login_sep = tk.Frame(opts, bg=C["border"], width=1)
        self.login_sep.pack(side="left", fill="y", padx=16, pady=3)

        self.login_frame = tk.Frame(opts, bg=C["panel"])
        tag(self.login_frame, "登录", 10)
        self.login_mode = tk.StringVar(
            value=self.cfg["login_mode"]
            if self.cfg["login_mode"] in ("扫码登录", "Cookie 登录") else "扫码登录")
        self.login_chips = {}
        for nm in ("扫码登录", "Cookie 登录"):
            c = Chip(self.login_frame, nm, command=lambda n=nm: self._pick_login(n),
                     on=(nm == self.login_mode.get()), height=28)
            c.pack(side="left", padx=(0, 6))
            self.login_chips[nm] = c
        self.login_frame.pack(side="left")

        # ---- Cookie（按需显示）----
        self.cookie_row = tk.Frame(i, bg=C["panel"])
        cr = tk.Frame(self.cookie_row, bg=C["panel"])
        cr.pack(fill="x")
        tag(cr, "Cookie", 10)
        self.cookie_var = tk.StringVar(value=str(self.cfg["cookie"]))
        REntry(cr, textvariable=self.cookie_var).pack(side="left", fill="x", expand=True)
        tk.Label(self.cookie_row,
                 text="贴吧易被百度安全验证拦截，粘贴浏览器 Cookie 可绕过登录页",
                 bg=C["panel"], fg=C["muted"], font=F_SUB).pack(anchor="w", pady=(4, 0))

        # 按上次保存的设置恢复模式 / 登录方式对应的版面
        self._pick_mode(self.mode_var.get())
        self._pick_login(self.login_mode.get())
        fit_card(card, self.root)  # 加了起始日期行后按内容实测高度，防止被裁

        act = tk.Frame(page, bg=C["bg"])
        act.pack(fill="x", padx=20, pady=(16, 12))
        self.start_btn = PrimaryButton(act, "开始采集", command=self.start,
                                       width=132, height=40,
                                       font=F_TITLE)
        self.start_btn.pack(side="left")
        self.stop_btn = RButton(act, "停止", command=self.stop, width=84, height=40)
        self.stop_btn.pack(side="left", padx=9)
        tk.Label(act, text="爬完自动生成画廊和 Excel", bg=C["bg"], fg=C["subtle"],
                 font=F_SUB).pack(side="right")
        self.stop_btn.set_enabled(False, C["bg"], "#C9C4C0", C["border"])

        hd = tk.Frame(page, bg=C["bg"])
        hd.pack(fill="x", padx=20, pady=(4, 0))
        tk.Label(hd, text="运行日志", bg=C["bg"], fg=C["ink"],
                 font=F_BTN).pack(side="left")
        RButton(hd, "清空", command=lambda: self._clear_log(),
                width=56, height=26, fg=C["muted"],
                font=F_SUB, bg=C["bg"]).pack(side="right")

        lc = Card(page, height=200, pad=(14, 12), shadow=True)
        lc.pack(fill="both", expand=True, padx=20, pady=(7, 18))
        sb = ttk.Scrollbar(lc.inner, orient="vertical", style="Thin.Vertical.TScrollbar")
        sb.pack(side="right", fill="y")
        self.log = tk.Text(lc.inner, bg=C["panel"], fg=C["text"],
                           insertbackground=C["brand"], bd=0, highlightthickness=0,
                           wrap="word", font=F_MONO, padx=6, pady=4,
                           yscrollcommand=sb.set)
        self.log.pack(side="left", fill="both", expand=True)
        sb.config(command=self.log.yview)
        self.log.tag_configure("err", foreground=C["brand"])
        self.log.tag_configure("ok", foreground=C["ok"])
        self.log.tag_configure("dim", foreground=C["muted"])
        self._log_placeholder()

    def toggle_api(self):
        """启动 / 停止本地 AI 调用接口"""
        if self.api_proc and self.api_proc.poll() is None:
            try:
                self.api_proc.terminate()
            except Exception:
                pass
            self.api_proc = None
            self.api_chip.set_on(False)
            self.api_hint.config(text="", fg=C["subtle"], cursor="")
            self._set_status("AI 接口已关闭", C["muted"])
            return
        try:
            self.api_proc = subprocess.Popen(
                [VENV_PY, str(BASE / "api_server.py"), "--port", str(self.api_port)],
                cwd=str(BASE), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(1.2)
            if self.api_proc.poll() is not None:
                raise RuntimeError("接口启动失败（端口可能被占用）")
            self.api_chip.set_on(True)
            self.api_hint.config(text="127.0.0.1:%d · 点这里打开接口文档" % self.api_port,
                                 fg=C["brand"], cursor="hand2")
            self._set_status("AI 接口已开启", C["ok"])
        except Exception as exc:
            self.api_proc = None
            messagebox.showerror("AI 接口", "启动失败：%s" % exc, parent=self.root)

    def _ensure_browser(self) -> bool:
        """只用内置 Chromium；没有就问要不要现装"""
        try:
            from tools import browser_setup
        except Exception as exc:
            self._log("浏览器检测模块加载失败：%s\n" % exc, "err")
            return True                      # 不拦着，让爬虫自己报错

        path = browser_setup.resolve(auto_install=False)
        if not path:
            if not messagebox.askyesno(
                    "没有找到内置浏览器",
                    "这台电脑上没检测到内置 Chromium。\n\n"
                    "可以现在下载一个（约 150MB，只需一次），"
                    "之后就能正常采集。要继续吗？", parent=self.root):
                self._log("已取消：没有可用浏览器，采集无法开始\n", "err")
                return False
            self._log("正在下载内置 Chromium（约 150MB）…\n")
            path = browser_setup.resolve(auto_install=True,
                                         log=lambda m: self._log("  " + m + "\n"))
            if not path:
                self._log("内置 Chromium 下载失败，请检查网络后重试\n", "err")
                return False

        self._log("浏览器：%s\n" % browser_setup.describe(path))
        return True

    def open_api_docs(self):
        """打开接口文档页（带试用表单 + 最近调用记录）"""
        url = "http://127.0.0.1:%d/" % self.api_port
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status != 200:
                    raise RuntimeError(r.status)
        except Exception:
            messagebox.showinfo("AI 接口",
                                "接口还没开。先点左侧「AI 接口」打开，再点这行字。",
                                parent=self.root)
            return
        webbrowser.open(url)

    def _pick(self, name):
        self.platform_var.set(name)
        for n, c in self.chips.items():
            c.set_on(n == name)
        self._refresh_hint()

    def _refresh_hint(self):
        """右上角提示：说清这一轮图片到底从哪儿来"""
        if self.mode_var.get() == "大图模式":
            mb = self._num(self.min_mb_var.get(), 2.0)
            if mb >= 8:
                txt = ("阈值 %gMB 偏高：小红书原图多在 2~6MB，会翻很多页也筛不出来" % mb)
            else:
                txt = "只存原图，不下载视频；帖子和评论只算含达标大图的"
        elif self.platform_var.get() == "小红书" and self.dl_images_var.get():
            txt = "小红书只存链接，图片由「原图提取」自动补齐（原始文件，不重编码）"
        elif self.platform_var.get() == "小红书":
            txt = "未勾「图片」：只存链接和数据，不出图片"
        else:
            txt = ""
        self.mode_hint.config(text=txt)

    def _pick_mode(self, name):
        self.mode_var.set(name)
        for n, c in self.mode_chips.items():
            c.set_on(n == name)
        if name == "大图模式":
            self.media_frame.pack_forget()
            self.large_frame.pack(side="left", before=self.login_sep)
        else:
            self.large_frame.pack_forget()
            self.media_frame.pack(side="left", before=self.login_sep)
        self._refresh_hint()
        self._fit_card()

    def _pick_login(self, name):
        self.login_mode.set(name)
        for n, c in self.login_chips.items():
            c.set_on(n == name)
        if name == "Cookie 登录":
            self.cookie_row.pack(fill="x", pady=(12, 0))
        else:
            self.cookie_row.pack_forget()
        self._fit_card()

    def _fit_card(self):
        """卡片高度跟随内容实测，避免组合切换时文字被裁切"""
        fit_card(self.card, self.root)

    # ---------- 原图提取页 ----------
    def _build_origin(self, page):
        self._page_header(page, "原图提取", "从已采集链接或粘贴的地址，拉取小红书原始文件（不重编码、无水印）")
        card = Card(page, height=360, pad=(22, 18))
        card.pack(fill="x", padx=20)
        i = card.inner

        tk.Label(i, text="粘贴笔记链接或图片链接（每行一个，可留空）", bg=C["panel"],
                 fg=C["muted"], font=F_BTN).pack(anchor="w", pady=(0, 5))
        box = Card(i, height=120, pad=(14, 12))
        box.pack(fill="x")
        self.origin_text = tk.Text(box.inner, height=4, bg=C["panel"], fg=C["text"],
                                   insertbackground=C["brand"], bd=0, relief="flat",
                                   highlightthickness=0, font=F_BTN,
                                   wrap="word", padx=2, pady=2)
        self.origin_text.pack(fill="both", expand=True)

        bar = tk.Frame(i, bg=C["panel"])
        bar.pack(fill="x", pady=(10, 0))
        PrimaryButton(bar, "下载粘贴的链接", command=self.run_origin_links,
                      width=132, height=34,
                      font=F_BTN).pack(side="left")
        RButton(bar, "从已采集数据补下原图", command=self.run_origin_from_data,
                width=172, height=34, fg=C["brand"]).pack(side="left", padx=8)
        self.origin_status = tk.Label(bar, text="", bg=C["panel"], fg=C["muted"],
                                      font=F_SUB)
        self.origin_status.pack(side="left", padx=(10, 0))

        # 进度条：细条 + 百分比文字 + 阶段标签（WorkBuddy 风格）
        progbar = tk.Frame(i, bg=C["panel"])
        progbar.pack(fill="x", pady=(12, 0))
        self.origin_stage = tk.Label(progbar, text="待命", bg=C["panel"], fg=C["muted"],
                                     font=F_BTN, width=10, anchor="w")
        self.origin_stage.pack(side="left")
        self.origin_progress = ttk.Progressbar(progbar, orient="horizontal",
                                               mode="determinate", maximum=100, value=0,
                                               style="Brand.Horizontal.TProgressbar")
        self.origin_progress.pack(side="left", fill="x", expand=True, padx=10)
        self.origin_pct = tk.Label(progbar, text="0%", bg=C["panel"], fg=C["muted"],
                                   font=F_MONO, width=5, anchor="e")
        self.origin_pct.pack(side="right")
        # 细节行：当前第几步 / 第几张，进度条只给百分比，这一行给"到底在干嘛"
        self.origin_detail = tk.Label(i, text="等待开始", bg=C["panel"], fg=C["muted"],
                                      font=F_SUB, anchor="w")
        self.origin_detail.pack(fill="x", pady=(7, 0))
        fit_card(card, self.root)


    def _origin_worker(self, cmd, label):
        """跑提取器：0-100 分段进度 + 一行细节（第几步、第几张）"""
        is_detail = any("main.py" in str(x) for x in cmd)
        try:
            self.origin_progress.stop()
        except Exception:
            pass
        self.origin_progress.configure(mode="determinate", value=0)
        self.origin_status.config(text=label + "…", fg=C["brand"])
        self.origin_stage.config(text="准备")
        self.origin_pct.config(text="0%")
        self.origin_detail.config(text="解析输入，准备启动…")

        def ui(text, color=C["brand"]):
            self.ui_queue.put(("stat", (text, color)))

        def step(stage, pct, detail=None):
            # 交给主线程渲染：子线程直接调 root.after 在 macOS 上会被丢掉
            self.ui_queue.put(("stage", (stage, max(0, min(100, pct)), detail)))

        step("准备", 3, "已收到任务，准备启动浏览器" if is_detail else "准备连接图片服务器")

        def run():
            try:
                env = os.environ.copy()
                env["PYTHONUNBUFFERED"] = "1"
                proc = subprocess.Popen(cmd, cwd=str(BASE), stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT, text=True,
                                        bufsize=1, universal_newlines=True, env=env)
                stall = {"done": False}
                if is_detail:
                    def watchdog():
                        for _ in range(30):
                            if stall["done"] or proc.poll() is not None:
                                return
                            time.sleep(2)
                        if not stall["done"]:
                            self.log_queue.put(("log",
                                "  ⚠ 已等待 60 秒仍在启动浏览器：请确认内置 Chromium 能正常打开；"
                                "必要时关闭其它浏览器窗口后重试。", "err"))
                            ui(label + "… 启动较慢，详见运行日志")
                    threading.Thread(target=watchdog, daemon=True).start()

                tail = ""
                errors = []
                got = 0
                for line in proc.stdout:
                    line = line.rstrip()
                    if not line:
                        continue
                    tail = line
                    if ("ERROR" in line or "error" in line or "Failed" in line
                            or "失败" in line or "打不开" in line or "限流" in line
                            or "Traceback" in line or "Exception" in line):
                        clean = re.sub(r"^\d{4}-\d\d-\d\d [\d:]+ ", "", line)
                        if clean not in errors and len(errors) < 6:
                            errors.append(clean[:120])

                    m = re.match(r"PROGRESS\s+(\d+)/(\d+)", line)
                    if m:                                   # 图片直链：精确百分比
                        d, t = int(m.group(1)), int(m.group(2))
                        ui("%s… %s/%s 张" % (label, d, t))
                        pct = 5 + (85.0 * d / t if t else 0)
                        step("下载原图", pct, "第 %d/%d 张" % (d, t))
                        continue
                    if not is_detail:
                        continue

                    clean = re.sub(r"^\d{4}-\d\d-\d\d [\d:]+ ", "", line)
                    if any(k in line for k in ("Launching browser", "Waiting for browser",
                                               "CDP port", "Login state", "get note detail",
                                               "下载完成", "Failed", "打不开", "限流",
                                               "ERROR", "finished")):
                        self.log_queue.put(("log", "   " + clean))

                    if "Launching browser" in line:
                        step("启动浏览器", 8, "正在启动内置 Chromium")
                        ui(label + "… 正在启动浏览器")
                    elif "Waiting for browser" in line:
                        step("启动浏览器", 12, "等待调试端口就绪")
                    elif "CDP port" in line or "Successfully connected" in line:
                        step("连接浏览器", 16, "已连上浏览器，准备复用登录态")
                    elif "Login state" in line:
                        step("检查登录", 24, "正在校验登录状态")
                        ui(label + "… 正在检查登录态")
                    elif "Begin get note detail" in line.lower():
                        step("抓取详情", 32, "正在打开笔记，取原图地址")
                        ui(label + "… 正在抓取笔记详情")
                    elif "Sleeping for" in line and "after fetching note" in line:
                        step("抓取详情", 40, "笔记信息已拿到")
                    elif "下载完成" in line:
                        got += 1
                        pct = 40 + min(45, got * 6)
                        step("下载原图", pct, "已下载 %d 张 · %s"
                             % (got, tail.split("/")[-1][:28]))
                        ui(label + "… 已下载 %d 张" % got)
                    elif "Crawler finished" in line or "finished ..." in line:
                        step("收尾", 87, "下载结束，正在关闭浏览器")

                rc = proc.wait(timeout=1800)
                stall["done"] = True
                if rc != 0:
                    step("失败", 0, "进程异常退出（码 %d）" % rc)
                    reason = errors[0] if errors else (tail[-80:] or "未知错误")
                    ui("失败：%s" % reason[:100])
                    return

                if got == 0:
                    reason = errors[0] if errors else "接口没有返回任何图片"
                    step("没有结果", 0, "一张都没下到")
                    ui("没下到图片：%s" % reason[:70])
                    if "限流" in reason or "频繁" in reason:
                        tip = ("  ✗ 小红书限流了（访问频率过高），图片没下来。"
                               "等 3~5 分钟再点一次即可，别连续猛点。")
                    else:
                        tip = ("  ✗ 没有下载到任何图片（%s）。常见原因：笔记已删除/仅自己可见、"
                               "链接缺 xsec_token（请用 App 分享的完整链接）、或纯文字笔记。"
                               % reason[:60])
                    self.log_queue.put(("log", tip, "err"))
                    return

                step("整理到桌面", 90, "已下 %d 张，正在归拢到文件夹" % got)
                ui("提取完成，正在整理到桌面…")
                today = datetime.now().strftime("%Y-%m-%d")
                # 原图提取只要图，不出画廊和表格
                r = subprocess.run([VENV_PY, str(BASE / "finish.py"), "xhs", today,
                                    "--images-only"],
                                   cwd=str(BASE), capture_output=True, text=True,
                                   timeout=600)
                out_lines = (r.stdout or "").splitlines()
                if r.returncode != 0:
                    err = (r.stderr or "").strip().splitlines()
                    step("失败", 90, "整理失败")
                    ui("整理失败：" + (err[-1] if err else "见输出")[-60:])
                    return
                dest = ""
                for ln in out_lines:
                    if " -> " in ln:
                        dest = ln.split(" -> ", 1)[1].strip()
                if dest and Path(dest).is_dir():
                    subprocess.run(["open", dest])
                folder = Path(dest).name if dest else ""
                step("完成", 100, "%d 张原图%s" % (got, " · " + folder if folder else ""))
                ui("完成" + ("，已存桌面：" + folder if folder else ""), C["ok"])
            except Exception as exc:
                stall["done"] = True
                step("失败", 0, str(exc)[:60])
                ui("失败：%s" % exc)
        threading.Thread(target=run, daemon=True).start()

    def run_origin_from_data(self):
        if not self._ensure_browser():
            return
        self._origin_worker([VENV_PY, str(BASE / "xhs_origin.py"), "--data"],
                            "正在从已采集数据提取原图")

    SHORT_HOSTS = ("xhslink.com", "xhslink.cn", "xhs.cn")

    @classmethod
    def _resolve_share_link(cls, u):
        """把 App 分享出来的短链还原成带 xsec_token 的完整笔记链接

        App 分享出来的是 xhslink.cn/com 短链，直接扔给爬虫解析不出笔记。
        注意只取 302 的 Location，不要跟到底：跟到底会落到风控的 404 页面。
        """
        if not any(h in u for h in cls.SHORT_HOSTS):
            return u
        ua = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
              "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148")
        try:
            import httpx
            r = httpx.get(u, follow_redirects=False, timeout=10,
                          headers={"User-Agent": ua})
            loc = r.headers.get("location") or ""
            if loc.startswith("http"):
                return loc
        except Exception:
            pass
        try:
            req = urllib.request.Request(u, headers={"User-Agent": ua})
            with urllib.request.urlopen(req, timeout=12) as resp:
                return resp.geturl() or u
        except Exception:
            return u

    def run_origin_links(self):
        raw = self.origin_text.get("1.0", "end").strip()
        if not raw:
            messagebox.showinfo("提示", "请先粘贴链接，或点「从已采集数据补下原图」",
                                parent=self.root)
            return
        # App 分享出来的是「一大段文案 + 短链」，先把里面的 URL 抠出来，别整段当链接
        links = []
        for line in raw.replace("，", "\n").splitlines():
            line = line.strip()
            if not line:
                continue
            urls = re.findall(r"https?://[^\s\u4e00-\u9fa5，。；、）】\"']+", line)
            if not urls:
                # 有人复制时会丢掉 http:// 前缀，短链域名单独再捞一次
                urls = ["https://" + m for m in
                        re.findall(r"(?:xhslink\.(?:com|cn)|xhs\.cn)/[^\s\u4e00-\u9fa5，。；、）】\"']+", line)]
            if urls:
                links.extend(urls)
            elif re.search(r"[0-9a-zA-Z]{20,}", line):
                links.append(line)          # 只有裸 ID / 裸短链
        links = [self._resolve_share_link(u) for u in links]
        if links:
            self.log_queue.put(("log", "  识别到 %d 条链接：%s"
                                % (len(links), "；".join(u[:60] for u in links))))

        image_urls = [u for u in links if "xhscdn" in u]
        # 关键：小红书笔记详情必须带 xsec_token，裸 note_id 会被 API 拒绝（表现为"下不动"）。
        # 所以能拿到完整 URL 就原样保留 query，不要自己拼一个没 token 的 explore 链接。
        note_urls = []
        for u in links:
            if u in image_urls:
                continue
            if re.search(r"xiaohongshu\.com/[^?#]*(?:explore|item)/[0-9a-zA-Z]+", u):
                note_urls.append(u)
            else:
                m = (re.search(r"(?:explore|item)/([0-9a-zA-Z]{20,})", u)
                     or re.search(r"\b([0-9a-f]{24})\b", u))
                if m:
                    note_urls.append("https://www.xiaohongshu.com/explore/" + m.group(1))
        note_urls = list(dict.fromkeys(note_urls))

        if image_urls and not note_urls:
            cmd = [VENV_PY, str(BASE / "xhs_origin.py")]
            for u in image_urls:
                cmd += ["--url", u]
            self._origin_worker(cmd, "正在下载图片链接的原图")
            return

        if note_urls:
            # --specified_id 对 xhs 就是完整 URL 列表（arg.py 塞进 XHS_SPECIFIED_NOTE_URL_LIST）
            # 直接用 venv 里的 python：`uv run` 会把子进程输出缓冲住，
            # 界面就一直停在"正在登录并抓取笔记"，看起来像卡死（这才是"下不动"的观感来源）
            cmd = [VENV_PY, str(BASE / "main.py"), "--platform", "xhs",
                   "--type", "detail",
                   "--specified_id", ",".join(note_urls), "--get_media", "true"]
            ck = self.cookie_var.get().strip()
            if self.login_mode.get() == "Cookie 登录" and ck:
                cmd += ["--lt", "cookie", "--cookies", ck]
            else:
                cmd += ["--lt", "qrcode"]
            if not self._ensure_browser():
                return
            self._origin_worker(cmd, "正在下载笔记原图")
            return

        messagebox.showinfo("提示", "没识别出有效链接。支持笔记链接、xhslink 短链、图片直链",
                            parent=self.root)

    def _build_data(self, page):
        self._page_header(page, "数据管理", "按关键词-平台与日期浏览已采集数据，可打开、导出或删除")
        bar = tk.Frame(page, bg=C["bg"])
        bar.pack(fill="x", padx=20, pady=(0, 10))
        self.btn_all = RButton(bar, "全选", command=self.toggle_all, width=74, height=32)
        self.btn_all.pack(side="left")
        RButton(bar, "打开", command=self.open_selected, width=70, height=32).pack(
            side="left", padx=7)
        self.btn_del = RButton(bar, "删除", command=self.delete_selected, width=70,
                               height=32, fg=C["brand"], border=C["border"],
                               hover_fill=C["brand_soft"])
        self.btn_del.pack(side="left")
        RButton(bar, "导出画廊/表格", command=self.export_selected, width=126,
                height=32, fg=C["brand"]).pack(side="left", padx=7)
        self.sel_info = tk.Label(bar, text="", bg=C["bg"], fg=C["muted"], font=F_SUB)
        self.sel_info.pack(side="right")

        card = Card(page, height=420, pad=(12, 12))
        card.pack(fill="both", expand=True, padx=20)
        wrap = card.inner

        cols = ("group", "date", "notes", "comments", "size", "path")
        self.tree = ttk.Treeview(wrap, columns=cols, show="headings",
                                 style="Data.Treeview", selectmode="extended")
        heads = {"group": ("关键词-平台", 176), "date": ("日期", 118),
                 "notes": ("帖子", 76), "comments": ("评论", 76),
                 "size": ("大小", 86), "path": ("数据目录", 240)}
        for c in cols:
            align = "center" if c in ("date", "notes", "comments", "size") else "w"
            self.tree.heading(c, text=heads[c][0], anchor=align)
            self.tree.column(c, width=heads[c][1], anchor=align,
                             stretch=(c in ("path", "group")))
        sb = ttk.Scrollbar(wrap, orient="vertical", command=self.tree.yview,
                           style="Thin.Vertical.TScrollbar")
        self.tree.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.tree.pack(fill="both", expand=True, padx=4, pady=4)
        self.tree.bind("<Double-1>", lambda e: self.open_selected())
        self.tree.bind("<<TreeviewSelect>>", lambda e: self._update_sel())

        self.size_label = tk.Label(page, text="", bg=C["bg"], fg=C["muted"], font=F_SUB)
        self.size_label.pack(anchor="w", padx=22, pady=(8, 14))

    def _update_sel(self):
        n = len(self.tree.selection())
        total = len(self.tree.get_children())
        self.btn_del.set_text("删除 %d" % n if n else "删除")
        self.sel_info.config(text="已选 %d / %d" % (n, total) if n else "")
        if total and n == total:
            self.all_selected = True
            self.btn_all.set_text("取消全选")
        else:
            self.all_selected = False
            self.btn_all.set_text("全选")

    def toggle_all(self):
        items = self.tree.get_children()
        if not items:
            return
        if self.all_selected:
            self.tree.selection_remove(*items)
        else:
            self.tree.selection_set(items)
        self._update_sel()

    # ---------- 取值 ----------
    @staticmethod
    def _num(value, default=0.0, lo=None, hi=None):
        """从输入框文本里取出数字；非法内容回落默认值"""
        v = NumInput._parse(value, default)
        if lo is not None:
            v = max(lo, v)
        if hi is not None:
            v = min(hi, v)
        return v

    def start(self):
        if self.running:
            return
        name = self.platform_var.get()
        code = PLATFORMS[name]
        kw = self.keyword_var.get().strip()
        if not kw:
            messagebox.showwarning("提示", "请填写搜索关键词", parent=self.root)
            return
        notes = int(round(self._num(self.notes_var.get(), 15, 1, 500)))
        comments = int(round(self._num(self.comments_var.get(), 0, 0, 500)))
        self.notes_var.set(str(notes))
        self.comments_var.set(str(comments))

        cmd = [UV, "main.py", "--platform", code,
               "--type", "search", "--keywords", kw,
               "--crawler_max_notes_count", str(notes),
               "--max_comments_count_singlenotes", str(comments)]

        if self.login_mode.get() == "Cookie 登录":
            ck = self.cookie_var.get().strip()
            if not ck:
                messagebox.showwarning("提示", "选了 Cookie 登录，请先粘贴 Cookie",
                                       parent=self.root)
                return
            cmd += ["--lt", "cookie", "--cookies", ck]
        else:
            cmd += ["--lt", "qrcode"]

        raw_date = self.start_date_var.get().strip()
        start_date = ""
        if raw_date:
            nd = normalize_date(raw_date)
            if not nd:
                messagebox.showwarning(
                    "起始日期看不懂",
                    "「%s」不是有效日期。\n可写 2026-11-11、2026/11/11 或 2026年11月11日。" % raw_date,
                    parent=self.root)
                return
            start_date = nd
            self.start_date_var.set(nd)
        # 空字符串也显式传下去：改了日期立刻生效，清空就是「不限」，
        # 不会被 .env 或配置里的旧值顶回来。
        cmd += ["--start_date", start_date]

        if self.mode_var.get() == "大图模式":
            self.auto_origin = (code == "xhs")
            min_mb = self._num(self.min_mb_var.get(), 2.0, 0.1, 50)
            self.min_mb_var.set("%.1f" % min_mb)
            cmd += ["--get_media", "true",
                    "--large_image_mode", "true",
                    "--min_image_mb", str(min_mb)]
        else:
            want_img = self.dl_images_var.get()
            want_vid = self.dl_videos_var.get()
            # 小红书：爬完自动交给原图提取器（常规模式只存链接，大图模式保留爬取期下载用于筛选）
            self.auto_origin = (code == "xhs" and want_img)
            if want_vid and code not in NO_MEDIA:
                cmd += ["--get_media", "true",
                        "--get_images", "false", "--get_videos", "true"]
            elif want_img and code not in NO_MEDIA and code != "xhs":
                cmd += ["--get_media", "true",
                        "--get_images", "true", "--get_videos", "false"]

        self.running = True
        self.stopped_by_user = False
        self.start_btn.set_enabled(False, C["brand_soft"], C["muted"], C["brand_soft"])
        self.start_btn.set_text("采集中…")
        self.stop_btn.set_enabled(True, C["panel"], C["text"], C["border"])
        self._set_status("正在采集", C["brand"])
        self._log("\n" + "─" * 56 + "\n", "dim")
        mode_txt = ""
        if self.mode_var.get() == "大图模式":
            mode_txt = " · 大图模式(≥%gMB)" % self._num(self.min_mb_var.get(), 2.0)
        _d = self.start_date_var.get().strip()
        # 留空也要说清楚，否则"没写日期"和"写了但没显示"看起来一模一样
        date_txt = (" · 起始 %s" % _d) if _d else " · 不限日期"
        self._log("%s · 关键词：%s · 帖子 %d 条 · 评论 %d 条/帖%s%s\n"
                  % (name, kw, notes, comments, mode_txt, date_txt))
        self._log("─" * 56 + "\n", "dim")
        if getattr(self, "auto_origin", False):
            self._log("图片由「原图提取」在采集完成后自动补齐（原始文件，不重编码）\n")
        if not self._ensure_browser():
            self.running = False
            self.start_btn.set_enabled(True, C["brand"], "#FFFFFF", C["brand_dark"])
            self.stop_btn.set_enabled(False, C["panel"], C["muted"], C["border"])
            self._set_status("就绪", C["muted"])
            return
        threading.Thread(target=self._run, args=(cmd, code, name), daemon=True).start()

    def _run(self, cmd, code, name):
        env = dict(os.environ, PYTHONUNBUFFERED="1")
        try:
            self.proc = subprocess.Popen(cmd, cwd=str(BASE), stdout=subprocess.PIPE,
                                         stderr=subprocess.STDOUT, text=True,
                                         bufsize=1, env=env)
            for line in self.proc.stdout:
                self.log_queue.put(("log", line.rstrip("\n")))
            self.proc.wait()
            rc = self.proc.returncode
        except Exception as e:
            self.log_queue.put(("log", "[启动失败] %s" % e))
            rc = -1
        # 手动停止也照样出成品：否则掐断就什么都没有，白爬一场
        if rc != 0 and getattr(self, "stopped_by_user", False):
            self.log_queue.put(("log",
                "已停止采集，先用已经采到的数据生成成品…"))
            self.log_queue.put(("gen", (code, name)))
        else:
            self.log_queue.put(("gen", (code, name)) if rc == 0 else ("fail", rc))

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.stopped_by_user = True
            try:
                self.proc.terminate()
                self.log_queue.put(("log", "已请求停止…"))
            except Exception as e:
                self.log_queue.put(("log", "停止失败：%s" % e))

    def _generate(self, code, name):
        today = datetime.now().strftime("%Y-%m-%d")
        # 一个都没采到就不要假装成功，明确告知
        real_dir = DATA_DIRS.get(code, code)
        jl = BASE / "data" / real_dir / "jsonl" / ("search_contents_%s.jsonl" % today)
        saved = 0
        if jl.exists():
            try:
                _ids = set()
                for _line in open(jl, encoding="utf-8"):
                    _line = _line.strip()
                    if not _line:
                        continue
                    try:
                        _d = json.loads(_line)
                    except Exception:
                        continue
                    _ids.add(str(_d.get("note_id") or _d.get("aweme_id")
                                 or _d.get("video_id") or _d.get("id") or ""))
                saved = len(_ids)     # 按笔记 ID 去重，重复写入不算两条
            except Exception:
                saved = 0
        if saved <= 0:
            self.log_queue.put(("log",
                "本次没有采集到符合条件的内容（可能被日期/大图阈值筛掉，或扫码未完成），"
                "所以没有生成画廊和 Excel。\n"))
            self.log_queue.put(("log",
                "建议：调低「最小体积」、放宽起始日期，或先用常规采集确认能抓到数据。\n"))
            self.log_queue.put(("reset", None))
            return
        # 小红书：自动把采集到的链接交给原图提取器（不用手动点）
        if getattr(self, "auto_origin", False):
            self.log_queue.put(("log", "正在自动提取小红书原图（原始文件，不重编码）…"))
            try:
                cmd_o = [VENV_PY, str(BASE / "xhs_origin.py"), "--data", "--date", today]
                if self.mode_var.get() == "大图模式":
                    cmd_o += ["--min-mb",
                              str(self._num(self.min_mb_var.get(), 2.0, 0.1, 50)),
                              "--sweep"]
                r = subprocess.run(cmd_o, cwd=str(BASE), capture_output=True,
                                   text=True, timeout=3600)
                for ln in (r.stdout or "").strip().splitlines()[-3:]:
                    self.log_queue.put(("log", "   " + ln))
            except Exception as exc:
                self.log_queue.put(("log", "   原图提取失败：%s" % exc))
            self.auto_origin = False

        target = int(round(self._num(self.notes_var.get(), 15, 1, 500)))
        if saved < target:
            self.log_queue.put(("log",
                "  目标 %d 条，实际 %d 条：差额是被「起始日期/最小体积」筛掉的，"
                "不是丢了数据。想多要就放宽日期或调低体积。\n" % (target, saved)))
        images_only = self.mode_var.get() == "大图模式"
        if images_only:
            self.log_queue.put(("log", "采集完成（%d 条），正在整理图片到桌面…" % saved))
        else:
            self.log_queue.put(("log", "采集完成（%d 条），正在生成画廊和 Excel…" % saved))
        try:
            _finish_cmd = [VENV_PY, str(BASE / "finish.py"), code, today,
                           self.keyword_var.get().strip()]
            if images_only:          # 大图模式只要图，不生成画廊/表格
                _finish_cmd.append("--images-only")
            r = subprocess.run(_finish_cmd,
                               cwd=str(BASE), capture_output=True, text=True,
                               timeout=600)
            out_lines = (r.stdout or "").splitlines()
            for ln in out_lines:
                self.log_queue.put(("log", "   " + ln))
            # 失败必须说清楚：以前只记 stdout，脚本崩在 stderr 上会被当成成功
            if r.returncode != 0:
                err = (r.stderr or "").strip().splitlines()
                for ln in err[-8:]:
                    self.log_queue.put(("log", "   " + ln, "err"))
                self.log_queue.put(("log",
                    "生成失败（退出码 %d），桌面不会有成品。详情见上方报错。"
                    % r.returncode, "err"))
                self.log_queue.put(("reset", None))
                return
            if images_only:
                # 只出图：输出形如 "[1/1] 图片: 32/32 张 -> /Users/.../文件夹"
                dest = ""
                for ln in out_lines:
                    if " -> " in ln:
                        dest = ln.split(" -> ", 1)[1].strip()
                if dest and Path(dest).is_dir():
                    subprocess.run(["open", dest])
                    self.log_queue.put(("log", "完成，图片已在桌面：%s" % Path(dest).name))
                else:
                    self.log_queue.put(("log",
                        "没有生成图片文件夹（finish.py 未报路径），请看上面的输出。", "err"))
            else:
                # 直接从 finish.py 的输出里取产物路径，命名规则变了也不用改这里
                made = []
                for ln in out_lines:
                    for key in ("画廊: ", "Excel: "):
                        if key in ln:
                            p = ln.split(key, 1)[1].strip()
                            if p not in made:
                                made.append(p)
                for p in made:
                    if Path(p).exists():
                        subprocess.run(["open", p])
                if made:
                    self.log_queue.put(("log", "完成，已打开画廊和 Excel"))
                else:
                    self.log_queue.put(("log",
                        "没有生成任何产物（finish.py 未报路径），请检查上面的输出。", "err"))
        except Exception as e:
            self.log_queue.put(("log", "[生成失败] %s" % e, "err"))
        self.log_queue.put(("reset", None))

    def _poll(self):
        try:
            while True:
                item = self.log_queue.get_nowait()
                kind, data = item[0], item[1]
                forced = item[2] if len(item) > 2 else None
                if kind == "log":
                    low = data.lower()
                    if forced:
                        tag = forced
                    elif "error" in low or "失败" in data or "traceback" in low:
                        tag = "err"
                    elif "完成" in data or "finished" in low:
                        tag = "ok"
                    else:
                        tag = None
                    self._log(data + "\n", tag)
                elif kind == "gen":
                    threading.Thread(target=self._generate, args=data,
                                     daemon=True).start()
                elif kind == "fail":
                    self._log("采集失败（退出码 %s），请查看上方日志\n" % data, "err")
                    self._set_status("采集失败", C["brand"])
                    self._reset()
                elif kind == "reset":
                    self._reset()
        except queue.Empty:
            pass
        # 子线程投递的界面更新（进度条 / 状态文字）
        try:
            while True:
                kind, data = self.ui_queue.get_nowait()
                if kind == "stage":
                    stage, pct, detail = data
                    self.origin_stage.config(text=stage)
                    self.origin_progress.configure(value=max(0, min(100, pct)))
                    self.origin_pct.config(text="%d%%" % int(max(0, min(100, pct))))
                    if detail is not None:
                        self.origin_detail.config(text=detail)
                elif kind == "stat":
                    text, color = data
                    self.origin_status.config(text=text, fg=color or C["brand"])
        except queue.Empty:
            pass
        self.root.after(120, self._poll)

    def _log_placeholder(self):
        """空日志时显示居中提示，写入第一行时自动清除"""
        self.log.configure(state="normal")
        self.log.delete("1.0", "end")
        self.log.insert("end", "\n\n     还没有运行记录\n"
                        "     点击「开始采集」后，这里的日志会实时滚动", "dim")
        self.log.configure(state="disabled")

    def _clear_log(self):
        self.log.configure(state="normal")
        self.log.delete("1.0", "end")
        self.log.configure(state="disabled")
        self._log_placeholder()

    def _log(self, s, tag=None):
        if getattr(self, "_log_empty", True):
            self.log.configure(state="normal")
            self.log.delete("1.0", "end")
            self._log_empty = False
        self.log.configure(state="normal")
        self.log.insert("end", s, tag or ())
        self.log.see("end")
        self.log.configure(state="disabled")
        if self.log_file:
            try:
                with open(self.log_file, "a", encoding="utf-8") as fh:
                    fh.write(s)
            except Exception:
                pass

    def _reset(self):
        self.running = False
        self.start_btn.set_enabled(True, C["brand"], "#FFFFFF", C["brand"])
        self.start_btn.set_text("开始采集")
        self.stop_btn.set_enabled(False, C["bg"], "#C9C4C0", C["border"])
        self._set_status("就绪", C["muted"])
        self.refresh_data()

    def refresh_data(self):
        for i in self.tree.get_children():
            self.tree.delete(i)
        root = BASE / "data"
        self.all_selected = False
        self.btn_all.set_text("全选")
        if not root.exists():
            self.size_label.config(text="暂无数据")
            return
        rows = []
        for d in sorted(root.iterdir()):
            jl = d / "jsonl"
            if not jl.exists():
                continue
            pname = DIR_NAMES.get(d.name, d.name)
            for f in sorted(jl.glob("search_contents_*.jsonl")):
                date = f.stem.replace("search_contents_", "")
                kws, ids = self._scan_jsonl(f)
                n = len(dict.fromkeys(ids))  # 去重：同一条被多次写入只算一条
                cf = jl / ("search_comments_%s.jsonl" % date)
                cnum = self._count_comments(cf) if cf.exists() else 0
                size = self._media_size(d, ids)
                rows.append(("%s-%s" % (self._kw_label(kws), pname), date,
                             n, cnum, size, "data/%s" % d.name))
        # 按「关键词-平台」分类，同组内日期倒序（先按日期排，再稳定地按分类排）
        rows.sort(key=lambda r: r[1], reverse=True)
        rows.sort(key=lambda r: r[0])
        total = 0
        for group, date, n, cnum, size, rel in rows:
            total += size
            self.tree.insert("", "end", values=(
                group, date, n, cnum, self._human(size) if size else "—", rel))
        self.size_label.config(text="共占用 %s" % self._human(total))
        self._update_sel()

    @staticmethod
    def _kw_label(kws):
        """关键词展示：与桌面产物命名一致，多词用 + 连"""
        if not kws:
            return "全部"
        if len(kws) <= 2:
            return "+".join(kws)
        return "%s+%s等%d词" % (kws[0], kws[1], len(kws))

    @staticmethod
    def _scan_jsonl(p):
        """返回 (该文件里出现的关键词[按出现次数排], 笔记/内容 ID 列表)"""
        order, cnt, ids = [], {}, []
        id_keys = ("note_id", "id", "aweme_id", "video_id", "mblog_id", "article_id")
        try:
            with open(p, encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        d = json.loads(line)
                    except Exception:
                        continue
                    k = (d.get("source_keyword") or d.get("keyword") or "").strip()
                    if k:
                        if k not in cnt:
                            order.append(k)
                            cnt[k] = 0
                        cnt[k] += 1
                    for key in id_keys:
                        v = d.get(key)
                        if v:
                            ids.append(str(v))
                            break
        except Exception:
            pass
        kws = sorted(order, key=lambda k: (-cnt[k], order.index(k)))
        return kws, ids

    def _media_size(self, platform_dir, ids):
        """按当天的笔记 ID 累加 media 目录占用（媒体按笔记分目录存放）

        媒体目录可能落在数据目录名（data/weibo）也可能落在平台代号（data/wb）下，两边都算。
        """
        if not ids:
            return 0
        name = DIR_NAMES.get(platform_dir.name, platform_dir.name)
        code = PLATFORMS.get(name)
        media_dirs = []
        for cand in [platform_dir / "media",
                     (BASE / "data" / code / "media") if code else None]:
            if cand and cand.is_dir() and cand not in media_dirs:
                media_dirs.append(cand)
        total = 0
        for nid in set(ids):
            hit = None
            for media in media_dirs:
                for cand in [media / nid] + list(media.glob("*/" + nid)):
                    if cand.is_dir():
                        hit = cand
                        break
                if hit:
                    break
            if hit:
                total += self._size(hit)
        return total

    def _count(self, p):
        try:
            with open(p, encoding="utf-8") as fh:
                return sum(1 for _ in fh)
        except Exception:
            return 0

    def _count_comments(self, p):
        """评论数按评论 ID 去重（同一篇笔记的评论不能只算一条）"""
        seen = set()
        try:
            with open(p, encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        d = json.loads(line)
                    except Exception:
                        continue
                    k = d.get("comment_id") or d.get("cid")
                    if not k:
                        k = (d.get("note_id"), d.get("content"), d.get("nickname"))
                    seen.add(str(k))
        except Exception:
            return 0
        return len(seen)

    def _size(self, p):
        t = 0
        for r, _, fs in os.walk(p):
            for x in fs:
                try:
                    t += os.path.getsize(os.path.join(r, x))
                except OSError:
                    pass
        return t

    def _human(self, n):
        for u in ("B", "KB", "MB", "GB"):
            if n < 1024:
                return "%d%s" % (n, u) if u == "B" else "%.1f%s" % (n, u)
            n /= 1024
        return "%.1fTB" % n

    @staticmethod
    def _trash(path):
        """移入废纸篓（Finder 优先，失败则直接移到 ~/.Trash）"""
        if not path.exists():
            return True
        r = subprocess.run(
            ["osascript", "-e",
             'tell application "Finder" to delete POSIX file "%s"' % path],
            capture_output=True, text=True)
        if r.returncode == 0 and not path.exists():
            return True
        try:
            dest = Path.home() / ".Trash" / ("%s_%d" % (path.name,
                                                        int(datetime.now().timestamp())))
            shutil.move(str(path), str(dest))
            return True
        except Exception:
            return False

    @staticmethod
    def _desktop_artifacts(platform_dir_name, dates):
        """列出该平台在桌面的导出产物（图片文件夹 / 画廊 / Excel）

        产物名以关键词开头（如「花兮-小红书图片-2026-11-30」），关键词未知，
        因此按「*平台名+类型+日期」匹配，同时兼容旧的「平台图片_日期」命名。
        """
        name = DIR_NAMES.get(platform_dir_name, platform_dir_name)
        out = []
        for d in dates:
            for pat in ("*%s-%s" % (name, d),            # 新：整个成品文件夹
                        "*%s图片-%s" % (name, d), "*%s图片_%s" % (name, d),
                        "*%s画廊-%s.html" % (name, d), "*%s画廊_%s.html" % (name, d),
                        "*%s爬取结果-%s.xlsx" % (name, d),
                        "*%s爬取结果_%s.xlsx" % (name, d)):
                for p in sorted(DESKTOP.glob(pat)):
                    if p not in out:
                        out.append(p)
        return out

    def _selected_paths(self):
        out = []
        for item in self.tree.selection():
            v = self.tree.item(item, "values")
            if len(v) > 5:
                p = BASE / v[5]
                if p not in out:
                    out.append(p)
        return out

    def open_selected(self):
        paths = self._selected_paths()
        if not paths:
            messagebox.showinfo("提示", "请先选中数据", parent=self.root)
            return
        for p in paths[:5]:
            if p.exists():
                subprocess.run(["open", str(p)])

    def export_selected(self):
        """对选中平台手动生成画廊与 Excel（采集中断也能补导出）"""
        paths = self._selected_paths()
        if not paths:
            messagebox.showinfo("提示", "请先选中要导出的数据", parent=self.root)
            return
        done, fail = [], []
        for p in paths:
            code = p.name
            jl = p / "jsonl"
            dates = sorted({f.stem.replace("search_contents_", "")
                            for f in jl.glob("search_contents_*.jsonl")}) if jl.is_dir() else []
            if not dates:
                fail.append("%s（没有数据文件）" % DIR_NAMES.get(code, code))
                continue
            for d in dates:
                try:
                    r = subprocess.run([VENV_PY, str(BASE / "finish.py"), code, d],
                                       cwd=str(BASE), capture_output=True, text=True,
                                       timeout=600)
                    if r.returncode == 0:
                        done.append("%s %s" % (DIR_NAMES.get(code, code), d))
                    else:
                        fail.append("%s %s: %s" % (DIR_NAMES.get(code, code), d,
                                                   (r.stderr or "").strip()[:120]))
                except Exception as exc:
                    fail.append("%s %s: %s" % (DIR_NAMES.get(code, code), d, exc))
        if done:
            subprocess.run(["open", str(DESKTOP)])
        msg = ""
        if done:
            msg += "已生成：\n" + "\n".join(done)
        if fail:
            msg += ("\n\n失败：\n" + "\n".join(fail[:5])) if msg else ("失败：\n" + "\n".join(fail[:5]))
        (messagebox.showinfo if done else messagebox.showwarning)("导出结果", msg,
                                                                  parent=self.root)

    def delete_selected(self):
        paths = self._selected_paths()
        if not paths:
            messagebox.showinfo("提示", "请先选中要删除的数据", parent=self.root)
            return

        plan = []
        for p in paths:
            dates, kws = set(), []
            jl = p / "jsonl"
            if jl.is_dir():
                for f in jl.glob("search_contents_*.jsonl"):
                    dates.add(f.stem.replace("search_contents_", ""))
                    for k in self._scan_jsonl(f)[0]:
                        if k not in kws:
                            kws.append(k)
            plan.append((p, self._desktop_artifacts(p.name, sorted(dates)),
                         kws, sorted(dates)))

        art_count = sum(len(a) for _, a, _, _ in plan)
        detail = []
        for p, _, kws, dates in plan:
            label = DIR_NAMES.get(p.name, p.name)
            detail.append("· %s（关键词 %s，%d 天数据）"
                          % (label, "、".join(kws) or "未知", len(dates)))
        tip = ("将删除下列 %d 个平台的全部数据（同一平台下所有关键词、所有日期一并删除）：\n\n"
               "%s\n\n同时会清理桌面导出的图片、画廊和 Excel（共 %d 项）。\n"
               "全部移入废纸篓，可恢复。" % (len(plan), "\n".join(detail), art_count))
        if not messagebox.askyesno("确认删除", tip, parent=self.root):
            return

        ok, fail = 0, []
        for p, arts, _, _ in plan:
            label = DIR_NAMES.get(p.name, p.name)
            if not self._trash(p):
                fail.append("%s（数据目录）" % label)
                continue
            # 微博/抖音等媒体可能写在平台代号目录下（data/wb），一并清掉，别留孤儿文件
            code = PLATFORMS.get(label)
            if code and code != p.name:
                extra = BASE / "data" / code
                if extra.is_dir():
                    self._trash(extra)
            for a in arts:
                if not self._trash(a):
                    fail.append("%s（%s）" % (label, a.name))
            ok += 1

        if fail:
            messagebox.showwarning(
                "部分失败",
                "完成 %d 个平台，以下项目未能删除：\n\n%s" % (ok, "\n".join(fail[:8])),
                parent=self.root)
        else:
            messagebox.showinfo(
                "已删除",
                "已删除 %d 个平台的数据（含桌面导出的 %d 项产物），均在废纸篓。"
                % (ok, art_count), parent=self.root)
        self.refresh_data()


def main():
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
