# -*- coding: utf-8 -*-
"""爬取收尾三件套：下载图片 + 生成画廊HTML + 生成Excel
用法: .venv/bin/python finish.py <平台代码> [日期YYYY-MM-DD]
"""
import sys, json, os, re, glob, html, shutil, urllib.request
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor, as_completed

try:
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter
except ImportError:
    import subprocess
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", "openpyxl>=3.1.0"])
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.utils import get_column_letter

PLATFORM = sys.argv[1] if len(sys.argv) > 1 else "xhs"
DATE = sys.argv[2] if len(sys.argv) > 2 else datetime.now().strftime("%Y-%m-%d")
NAMES = {"xhs": "小红书", "dy": "抖音", "ks": "快手", "bili": "B站", "wb": "微博", "tieba": "贴吧", "zhihu": "知乎"}
# 平台代号 -> 实际数据目录名（只有 dy 特殊：代号 dy，目录 douyin；其他代号即目录名）
DATA_DIRS = {"dy": "douyin", "ks": "kuaishou", "wb": "weibo"}
NAME = NAMES.get(PLATFORM, PLATFORM)

BASE = os.path.dirname(os.path.abspath(__file__))
_real_dir = DATA_DIRS.get(PLATFORM, PLATFORM)
DATA_DIR = f"{BASE}/data/{_real_dir}/jsonl"
CONTENT_FILE = f"{DATA_DIR}/search_contents_{DATE}.jsonl"
COMMENT_FILE = f"{DATA_DIR}/search_comments_{DATE}.jsonl"

REFERERS = {"xhs": "https://www.xiaohongshu.com/", "bili": "https://www.bilibili.com/", "dy": "https://www.douyin.com/"}
HEADERS = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36", "Referer": REFERERS.get(PLATFORM, "https://www.xiaohongshu.com/")}

def ms_to_dt(v):
    if not v:
        return None
    try:
        n = int(v)
        # 自动判断秒级/毫秒级时间戳（10位=秒，13位=毫秒）
        if n > 1e11:
            n = n / 1000
        return datetime.fromtimestamp(n)
    except (ValueError, TypeError, OSError, OverflowError):
        return None

def ms_to_str(v):
    d = ms_to_dt(v)
    return d.strftime("%Y-%m-%d %H:%M") if d else ""

def load_unique(path, idfield):
    if not os.path.exists(path):
        return []
    seen, out = set(), []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
            except json.JSONDecodeError:
                continue
            k = d.get(idfield)
            if not k or k in seen:
                continue
            seen.add(k)
            out.append(d)
    return out

def get_images(d):
    for k in ("image_list", "images", "pics", "pictures", "image_urls", "cover", "cover_url", "video_cover_url"):
        v = d.get(k)
        if not v:
            continue
        if isinstance(v, list):
            urls = [x for x in v if isinstance(x, str) and x.startswith("http")]
        elif isinstance(v, dict):
            urls = [x for x in v.values() if isinstance(x, str) and x.startswith("http")]
        else:
            urls = [x for x in str(v).split(",") if x.startswith("http")]
        if urls:
            return urls
    return []

def to_int(v):
    """把 "1.2万"、"10万+"、"1,234" 之类的字符串转成整数，失败返回 0"""
    if v is None:
        return 0
    if isinstance(v, (int, float)):
        return int(v)
    t = str(v).strip().replace(",", "").replace("+", "")
    if not t:
        return 0
    mult = 1
    if t.endswith("万") or t.endswith("w") or t.endswith("W"):
        mult, t = 10000, t[:-1]
    elif t.endswith("亿"):
        mult, t = 100000000, t[:-1]
    try:
        return int(float(t) * mult)
    except (TypeError, ValueError):
        return 0


def pick(d, *keys):
    """按顺序取第一个非空字段"""
    for k in keys:
        if d.get(k):
            return d.get(k)
    return ""

def gid(d):
    """内容唯一 ID（兼容各平台）"""
    return pick(d, "note_id", "aweme_id", "video_id", "id", "cid", "work_id")

def nid_of(d):
    """所属内容 ID（评论用）"""
    return pick(d, "note_id", "aweme_id", "video_id", "id")

# 用通用 ID 字段去重（兼容各平台的 id 字段名）
def load_by_gid(path, keyfn=None):
    if not os.path.exists(path):
        return []
    seen, out = set(), []
    for line in open(path, encoding="utf-8"):
        line = line.strip()
        if not line:
            continue
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        k = keyfn(d) if keyfn else gid(d)
        if k and k not in seen:
            seen.add(k)
            out.append(d)
    return out

def comment_key(d):
    """评论去重必须用评论 ID；以前用 note_id，同一篇的评论会被压成一条"""
    return pick(d, "comment_id", "cid", "comment_cid") or (
        nid_of(d), d.get("content", ""), d.get("nickname", ""))

notes = load_by_gid(CONTENT_FILE)
comments = load_by_gid(COMMENT_FILE, comment_key)

# 原图提取（--type detail）写的是 detail_*.jsonl，成品也要带上，否则提取完桌面还是空的
def _merge_by_id(base, extra, keyfn=None):
    seen = {str((keyfn(x) if keyfn else gid(x))) for x in base}
    for row in extra:
        k = str((keyfn(row) if keyfn else gid(row)))
        if k and k not in seen:
            seen.add(k)
            base.append(row)
    return base

_merge_by_id(notes, load_by_gid(f"{DATA_DIR}/detail_contents_{DATE}.jsonl"))
_merge_by_id(comments, load_by_gid(f"{DATA_DIR}/detail_comments_{DATE}.jsonl", comment_key),
             comment_key)
if not notes and not comments:
    print(f"未找到 {DATE} 的数据文件，跳过收尾。")
    sys.exit(0)

# B站：动态图片不在 jsonl 里（只落盘 media/dyn<动态ID>），补成伪条目，
# 这样画廊/Excel/图片拷贝都能带上它们。
_ORPHAN_IMAGES = []
_ORPHAN_IMAGES = []
if PLATFORM == "bili":
    _mroots = [f"{BASE}/data/{_real_dir}/media", f"{BASE}/data/{PLATFORM}/media"]
    _seen = set()
    for _r in _mroots:
        for _d in sorted(glob.glob(os.path.join(_r, "dyn*"))):
            _id = os.path.basename(_d)
            if os.path.isdir(_d) and _id not in _seen:
                _seen.add(_id)
                notes.append({
                    "note_id": _id,
                    "title": "UP主动态 · %s" % _id[3:],
                    "nickname": "",
                    "note_url": "https://t.bilibili.com/%s" % _id[3:],
                })
    # 评论图目录里没被任何笔记认领的（历史数据未落库的动态评论），单独收一条
    _mapped = {str(c.get("rpid") or c.get("comment_id") or "") for c in comments}
    _orphan = []
    for _r in _mroots:
        for _d in sorted(glob.glob(os.path.join(_r, "c*"))):
            if os.path.basename(_d)[1:] not in _mapped:
                _orphan += [os.path.join(_d, f) for f in sorted(os.listdir(_d))
                            if os.path.splitext(f)[1].lower() in (".jpg", ".jpeg", ".png",
                                                                  ".webp", ".gif", ".bmp")]
    if _orphan:
        notes.append({"note_id": "c_orphan", "title": "动态评论区图片 · 未归类",
                      "nickname": "", "note_url": ""})
        _ORPHAN_IMAGES = _orphan

# ---------- 命名：关键词开头，如「花兮-小红书」 ----------
def _safe(s):
    """文件名里不能出现的字符一律替换掉"""
    s = re.sub(r'[\\/:*?"<>|\n\r\t]', "_", str(s)).strip().strip(".")
    return s[:40] or "未命名"

def pick_keyword(rows):
    # 第 4 个参数是关键词，但要跳过 --images-only 这类开关
    _pos = [a for a in sys.argv[3:] if not a.startswith("--")]
    kw = (_pos[0] if _pos else "").strip()
    marker = os.path.join(DATA_DIR, f"_last_keyword_{DATE}.txt")
    if kw:
        # 记下来：以后手动重导同一天的数据，仍然用同一个名字，不再生成第二套产物
        try:
            with open(marker, "w", encoding="utf-8") as fh:
                fh.write(kw)
        except OSError:
            pass
    else:
        try:
            with open(marker, encoding="utf-8") as fh:
                kw = fh.read().strip()
        except OSError:
            kw = ""
        if kw.startswith("--"):      # 老版本把开关写进去过，读出来要忽略
            kw = ""
        if kw.startswith("--"):      # 老版本把开关写进去过，读出来要忽略
            kw = ""
    if not kw:
        order, cnt = [], {}
        for d in rows:
            k = (d.get("source_keyword") or "").strip()
            if not k:
                continue
            if k not in cnt:
                order.append(k)
                cnt[k] = 0
            cnt[k] += 1
        # 同一天混了多个关键词时，按出现次数排，和「数据管理」里的分类保持一致
        # 注意：list.sort() 排序期间列表会临时变空，不能用 order.index() 当 key
        pos = {k: i for i, k in enumerate(order)}
        order.sort(key=lambda k: (-cnt[k], pos[k]))
        if len(order) == 1:
            kw = order[0]
        elif order:
            kw = "+".join(order[:2]) + ("等%d词" % len(order) if len(order) > 2 else "")
    # 没有关键词（例如直接从分享链接提取单篇）时，用「原图提取」比「全部」更像人话
    kw = (kw or "原图提取").replace("，", "+").replace(",", "+").replace("、", "+")
    kw = re.sub(r"\s*\+\s*", "+", kw)
    kw = re.sub(r"\++", "+", kw).strip("+ ")
    return _safe(kw)

KEYWORD = pick_keyword(notes)
STEM = f"{KEYWORD}-{NAME}"
# 桌面上只留一个文件夹：图片、画廊、表格都收进去，免得散一地
PKG_DIRNAME = f"{STEM}-{DATE}"
PKG_ROOT = os.path.join(os.path.expanduser("~"), "Desktop", PKG_DIRNAME)
IMG_DIRNAME = "图片"                      # 画廊里引用的相对路径
# --images-only：大图模式/原图提取只要图，不要画廊和表格，图片直接放文件夹里
IMAGES_ONLY = "--images-only" in sys.argv
IMG_ROOT = PKG_ROOT if IMAGES_ONLY else os.path.join(PKG_ROOT, IMG_DIRNAME)
if IMAGES_ONLY:
    # 之前按带画廊的模式生成过的话，把多余的 html/xlsx/图片子目录清掉
    for _pat in ("*画廊-*.html", "*爬取结果-*.xlsx", "*画廊_*.html", "*爬取结果_*.xlsx"):
        for _f in glob.glob(os.path.join(PKG_ROOT, _pat)):
            try:
                os.remove(_f)
            except OSError:
                pass
    _old_img = os.path.join(PKG_ROOT, IMG_DIRNAME)
    if os.path.isdir(_old_img):
        shutil.rmtree(_old_img, ignore_errors=True)
GALLERY = os.path.join(PKG_ROOT, f"{STEM}画廊-{DATE}.html")
EXCEL = os.path.join(PKG_ROOT, f"{STEM}爬取结果-{DATE}.xlsx")
os.makedirs(IMG_ROOT, exist_ok=True)

# ---------- 1. 收集图片 ----------
tasks = []
manifest = {}
IMG_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".avif"}
# 媒体目录可能落在「数据目录名」也可能落在「平台代号」下（如 微博 jsonl 在 data/weibo，
# 图片却写在 data/wb/media），两个都找。
MEDIA_ROOTS = [p for p in dict.fromkeys(
    [f"{BASE}/data/{_real_dir}/media", f"{BASE}/data/{PLATFORM}/media"])
    if os.path.isdir(p)]

def img_ext(url):
    low = url.lower()
    if "webp" in low:
        return ".webp"
    if ".png" in low or "png" in low.split("/")[-1]:
        return ".png"
    return ".jpg"

def local_images(nid):
    """优先用已落盘的原图（爬虫下载或原图提取器产出），避免成品被压缩图顶替。
    兼容 media/<nid>/、media/笔记/<nid>/、media/视频/<nid>/ 等布局。"""
    for root in MEDIA_ROOTS:
        cands = [os.path.join(root, nid)]
        cands += sorted(glob.glob(os.path.join(root, "*", nid)))
        for d in cands:
            if not os.path.isdir(d):
                continue
            files = [f for f in sorted(os.listdir(d))
                     if not f.startswith(".")
                     and os.path.splitext(f)[1].lower() in IMG_EXTS]
            if files:
                return [os.path.join(d, f) for f in files]
    return []


# B站评论图片落盘在 media/c<评论ID>/，需要按「评论属于哪个视频」聚合回来
_CMT_BY_NOTE = {}
if PLATFORM == "bili":
    for _c in comments:
        _nid = str(nid_of(_c) or "")          # B站评论用 video_id 归属
        _rp = str(_c.get("rpid") or _c.get("comment_id") or "")
        if _nid and _rp:
            _CMT_BY_NOTE.setdefault(_nid, []).append(_rp)


def bili_comment_images(nid):
    """把某视频下所有评论的图片收集起来"""
    if PLATFORM != "bili":
        return []
    out = []
    for rp in _CMT_BY_NOTE.get(str(nid), []):
        for root in MEDIA_ROOTS:
            d = os.path.join(root, "c%s" % rp)
            if not os.path.isdir(d):
                continue
            out += [os.path.join(d, f) for f in sorted(os.listdir(d))
                    if not f.startswith(".")
                    and os.path.splitext(f)[1].lower() in IMG_EXTS]
            break
    return out

_uniq_ids = {gid(x) for x in notes}
_FLAT = len(_uniq_ids) <= 1


# images-only 且多条时，用「序号-标题」当子目录名，比一串笔记 ID 好认
_NOTE_DIRS = {}
if IMAGES_ONLY and not _FLAT:
    _used = set()
    for _i, _n in enumerate(notes, 1):
        _t = (pick(_n, "title", "desc", "content") or "").strip()
        _t = re.sub(r'[\\/:*?"<>|\n\r\t]', "_", _t)[:24].strip(" .") or gid(_n)
        _name = "%02d-%s" % (_i, _t)
        while _name in _used:
            _name += "_"
        _used.add(_name)
        _NOTE_DIRS[gid(_n)] = _name


def _sub(nid):
    """子目录：images-only 单条笔记直接平铺，多条按「序号-标题」分；常规模式固定 笔记/<id>"""
    if IMAGES_ONLY:
        return "" if _FLAT else _NOTE_DIRS.get(nid, nid)
    return f"笔记/{nid}"


copies = []
for d in notes:
    nid = gid(d)
    manifest[nid] = []
    locals_ = local_images(nid)
    if nid == "c_orphan":
        locals_ = list(_ORPHAN_IMAGES)
    elif PLATFORM == "bili":
        _extra = bili_comment_images(nid)      # 视频评论 / 动态评论里的图一起算
        if _extra:
            locals_ = list(dict.fromkeys(locals_ + _extra))
        if not locals_:
            # 大图模式口径：B站只要评论图/动态图，视频封面不算，所以不回落去下封面
            continue
    if locals_:
        # 目录里旧版压缩图会被清掉，避免 01.webp 和 001.png 混在一起
        dst_dir = os.path.join(IMG_ROOT, _sub(nid)) if _sub(nid) else IMG_ROOT
        if os.path.isdir(dst_dir):
            for f in os.listdir(dst_dir):
                fp = os.path.join(dst_dir, f)
                if os.path.isfile(fp) and os.path.splitext(f)[1].lower() in IMG_EXTS:
                    try:
                        os.remove(fp)
                    except OSError:
                        pass
        for src in locals_:
            rel = (_sub(nid) + "/" if _sub(nid) else "") + os.path.basename(src)
            manifest[nid].append(rel)
            copies.append((src, rel))
        continue
    for i, u in enumerate(get_images(d), 1):
        rel = (_sub(nid) + "/" if _sub(nid) else "") + f"{i:02d}{img_ext(u)}"
        manifest[nid].append(rel)
        tasks.append((u, rel))
if not IMAGES_ONLY:          # 评论图只对画廊有意义
    for d in comments:
        cid = d.get("comment_id")
        urls = get_images(d)
        for i, u in enumerate(urls, 1):
            rel = f"评论/{cid}_{i:02d}{img_ext(u)}"
            tasks.append((u, rel))

os.makedirs(IMG_ROOT, exist_ok=True)
def dl(item):
    url, rel = item
    path = os.path.join(IMG_ROOT, rel)
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        return True
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read()
        if len(data) < 1000:
            return False
        with open(path, "wb") as f:
            f.write(data)
        return True
    except Exception:
        return False

def cp(item):
    src, rel = item
    path = os.path.join(IMG_ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        shutil.copy2(src, path)
        return True
    except Exception:
        return False

ok = 0
if tasks or copies:
    with ThreadPoolExecutor(max_workers=8) as ex:
        futures = [ex.submit(cp, t) for t in copies] + [ex.submit(dl, t) for t in tasks]
        for r in as_completed(futures):
            if r.result():
                ok += 1
if not IMAGES_ONLY:
    with open(os.path.join(IMG_ROOT, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

# 成品目录里已不在本次数据中的笔记文件夹（比如按日期剪掉的旧帖）一并清掉，
# 免得旧图和这次的结果混在一起。
_d = os.path.join(IMG_ROOT, "笔记")
if not IMAGES_ONLY and os.path.isdir(_d):
    for _name in os.listdir(_d):
        _p = os.path.join(_d, _name)
        if os.path.isdir(_p) and _name not in manifest:
            shutil.rmtree(_p, ignore_errors=True)

if IMAGES_ONLY:
    # 清掉上一轮用笔记 ID 命名、这轮已不存在的子目录
    if not _FLAT and os.path.isdir(IMG_ROOT):
        _keep = set(_NOTE_DIRS.values())
        for _name in os.listdir(IMG_ROOT):
            _p = os.path.join(IMG_ROOT, _name)
            if os.path.isdir(_p) and _name not in _keep:
                shutil.rmtree(_p, ignore_errors=True)
    print(f"[1/1] 图片: {ok}/{len(tasks) + len(copies)} 张 -> {IMG_ROOT}")
    print("DONE")
    sys.exit(0)

print(f"[1/3] 图片: {ok}/{len(tasks) + len(copies)} 张 -> {IMG_ROOT}"
      f"（原图直取 {len(copies)} 张，链接下载 {len(tasks)} 张）")

# ---------- 2. 生成画廊 ----------
comments_by_note = {}
for c in comments:
    comments_by_note.setdefault(nid_of(c), []).append(c)
items = []
for d in notes:
    nid = gid(d)
    imgs = [os.path.join(IMG_DIRNAME, r) for r in manifest.get(nid, [])]
    # 微博等平台没有 title/desc，正文在 content 里
    text = (pick(d, "title", "desc", "content") or "").strip()
    items.append({
        "title": ((text[:40] + "…") if len(text) > 40 else text) or "(无标题)",
        "author": pick(d, "nickname", "author"),
        "time": ms_to_str(pick(d, "time", "create_time")),
        "desc": d.get("desc") or d.get("content") or "",
        "liked": str(pick(d, "liked_count", "like_count") or "0"),
        "url": pick(d, "note_url", "aweme_url", "video_url"),
        "images": imgs,
        "comments": [{"author": c.get("nickname", ""), "content": c.get("content", ""), "liked": str(c.get("like_count", "0"))} for c in comments_by_note.get(nid, [])],
    })
data_json = json.dumps(items, ensure_ascii=False).replace("</", "<\\/")

gallery_html = """<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>__TITLE__</title>
<style>
:root{--bg:#faf9f7;--card:#fff;--ink:#1f2329;--sub:#8a8f98;--line:#e8e6e2;--accent:#c0392b;--accent-soft:#fdeceb}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--ink);height:100vh;display:flex;flex-direction:column}
header{padding:16px 24px;border-bottom:1px solid var(--line);background:var(--card);display:flex;align-items:baseline;gap:14px}
header h1{font-size:19px;font-weight:700}header .meta{font-size:13px;color:var(--sub)}
.wrap{display:flex;flex:1;min-height:0}
.list{width:330px;min-width:330px;border-right:1px solid var(--line);overflow-y:auto;background:var(--card)}
.list .search{padding:14px;position:sticky;top:0;background:var(--card);border-bottom:1px solid var(--line);z-index:2}
.list input{width:100%;padding:9px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;outline:none}
.item{padding:14px 16px;border-bottom:1px solid var(--line);cursor:pointer}
.item:hover{background:#f7f5f2}.item.active{background:var(--accent-soft);border-left:3px solid var(--accent)}
.item .t{font-size:14px;font-weight:600;line-height:1.45;margin-bottom:6px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.item .m{font-size:12px;color:var(--sub);display:flex;gap:12px}
.item .thumb{float:left;width:50px;height:50px;object-fit:cover;border-radius:6px;margin:0 10px 6px 0;background:#eee}
.detail{flex:1;overflow-y:auto;padding:28px 36px}
.empty{color:var(--sub);text-align:center;margin-top:30vh;font-size:15px}
.dtitle{font-size:22px;font-weight:700;line-height:1.4;margin-bottom:10px}
.dmeta{font-size:13px;color:var(--sub);margin-bottom:20px;display:flex;gap:18px;flex-wrap:wrap}
.dmeta a{color:var(--accent);text-decoration:none}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;margin-bottom:26px}
.gallery img{width:100%;border-radius:10px;cursor:zoom-in;border:1px solid var(--line)}
.sec{font-size:15px;font-weight:700;margin:22px 0 12px;padding-left:10px;border-left:3px solid var(--accent)}
.desc{font-size:14px;line-height:1.8;white-space:pre-wrap;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px}
.comment{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:8px}
.comment .ch{font-size:12px;color:var(--sub);margin-bottom:5px;display:flex;justify-content:space-between}
.comment .cc{font-size:14px;line-height:1.65}
.lightbox{position:fixed;inset:0;background:rgba(15,15,15,.92);display:none;align-items:center;justify-content:center;z-index:99;cursor:zoom-out}
.lightbox img{max-width:92vw;max-height:92vh;object-fit:contain;border-radius:6px}
.lightbox .close{position:absolute;top:20px;right:28px;color:#fff;font-size:32px;cursor:pointer}
.lightbox .nav{position:absolute;top:50%;transform:translateY(-50%);color:#fff;font-size:44px;cursor:pointer;padding:0 18px;user-select:none}
.lightbox .prev{left:0}.lightbox .next{right:0}.lightbox .cnt{position:absolute;bottom:22px;color:#ccc;font-size:14px}
</style></head><body>
<header><h1>__TITLE__</h1><span class="meta" id="topmeta"></span></header>
<div class="wrap"><div class="list"><div class="search"><input id="q" placeholder="搜索标题、作者、正文…"></div><div id="items"></div></div>
<div class="detail" id="detail"><div class="empty">← 从左侧选一条，查看图片和正文</div></div></div>
<div class="lightbox" id="lb"><span class="close" onclick="closeLb()">&times;</span><span class="nav prev" onclick="step(-1)">&#10094;</span><img id="lbimg" src=""><span class="nav next" onclick="step(1)">&#10095;</span><span class="cnt" id="lbcnt"></span></div>
<script>
const DATA=__DATA__;let cur=-1,lbIdx=0,lbImgs=[];
const itemsEl=document.getElementById('items'),detailEl=document.getElementById('detail');
document.getElementById('topmeta').textContent=`共 ${DATA.length} 条 · ${DATA.reduce((s,x)=>s+x.images.length,0)} 张图 · ${DATA.reduce((s,x)=>s+x.comments.length,0)} 条评论`;
function esc(s){const d=document.createElement('div');d.textContent=s||'';return d.innerHTML;}
function renderList(f){itemsEl.innerHTML='';const kw=(f||'').trim().toLowerCase();DATA.forEach((it,i)=>{if(kw&&!(it.title+it.author+it.desc).toLowerCase().includes(kw))return;const div=document.createElement('div');div.className='item'+(i===cur?' active':'');const th=it.images[0]?`<img class="thumb" src="${esc(it.images[0])}" onerror="this.style.display='none'">`:'';div.innerHTML=th+`<div class="t">${esc(it.title||'(无标题)')}</div><div class="m"><span>❤ ${esc(it.liked)}</span><span>💬 ${it.comments.length}</span><span>🖼 ${it.images.length}</span><span>${esc(it.author)}</span></div>`;div.onclick=()=>select(i);itemsEl.appendChild(div);});}
function select(i){cur=i;const it=DATA[i];renderList(document.getElementById('q').value);let h=`<div class="dtitle">${esc(it.title||'(无标题)')}</div><div class="dmeta"><span>作者:${esc(it.author)}</span><span>时间:${esc(it.time)}</span><span>❤${esc(it.liked)}</span>${it.url?`<a href="${esc(it.url)}" target="_blank">原帖↗</a>`:''}</div>`;if(it.images.length)h+=`<div class="gallery">`+it.images.map((s,j)=>`<img src="${esc(s)}" onclick="openLb(${j})">`).join('')+`</div>`;h+=`<div class="sec">正文</div><div class="desc">${esc(it.desc)}</div><div class="sec">评论(${it.comments.length})</div>`;h+=it.comments.length?it.comments.map(c=>`<div class="comment"><div class="ch"><span>${esc(c.author)}</span><span>❤${esc(c.liked)}</span></div><div class="cc">${esc(c.content)}</div></div>`).join(''):'<div style="color:var(--sub);font-size:13px">无评论</div>';detailEl.innerHTML=h;detailEl.scrollTop=0;lbImgs=it.images;}
function openLb(i){lbIdx=i;showLb();document.getElementById('lb').style.display='flex';}
function showLb(){document.getElementById('lbimg').src=lbImgs[lbIdx];document.getElementById('lbcnt').textContent=(lbIdx+1)+'/'+lbImgs.length;}
function closeLb(){document.getElementById('lb').style.display='none';}
function step(d){if(!lbImgs.length)return;lbIdx=(lbIdx+d+lbImgs.length)%lbImgs.length;showLb();}
document.getElementById('q').oninput=e=>renderList(e.target.value);
document.onkeydown=e=>{if(document.getElementById('lb').style.display==='flex'){if(e.key==='Escape')closeLb();if(e.key==='ArrowLeft')step(-1);if(e.key==='ArrowRight')step(1);}};
renderList('');
</script></body></html>"""
gallery_html = gallery_html.replace("__TITLE__", html.escape(f"{NAME}爬取结果 · {DATE}")).replace("__DATA__", data_json)
with open(GALLERY, "w", encoding="utf-8") as f:
    f.write(gallery_html)
print(f"[2/3] 画廊: {GALLERY}")

# ---------- 3. 生成 Excel ----------
def xl_color(c):
    v = c.removeprefix("#").upper()
    return "FF" + v
thin = Side(style="thin", color=xl_color("#D9D9D9"))
border = Border(left=thin, right=thin, top=thin, bottom=thin)
hfont = Font(name="微软雅黑", size=11, bold=True, color=xl_color("#1A1A1A"))
hfill = PatternFill("solid", fgColor=xl_color("#F2F2F2"))
cfont = Font(name="微软雅黑", size=10)
def style(ws, widths, wrap, dates, nums):
    for c in ws[1]:
        c.font, c.fill, c.border = hfont, hfill, border
        c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[1].height = 28
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for r in range(2, ws.max_row + 1):
        for c in range(1, len(widths) + 1):
            cell = ws.cell(row=r, column=c)
            cell.font, cell.border = cfont, border
            cell.alignment = Alignment(vertical="top", wrap_text=True) if c in wrap else Alignment(vertical="center")
            if c in dates and isinstance(cell.value, datetime):
                cell.number_format = "yyyy-mm-dd hh:mm"
            if c in nums:
                cell.number_format = "#,##0"
    ws.freeze_panes = "A2"
    if ws.max_row >= 2:
        ws.auto_filter.ref = f"A1:{get_column_letter(len(widths))}{ws.max_row}"

wb = openpyxl.Workbook()
ws1 = wb.active
ws1.title = "笔记"
ws1.append(["序号", "标题", "作者", "发布时间", "点赞", "图片数", "正文", "笔记链接"])
for i, d in enumerate(notes, 1):
    _nid = gid(d)
    _text = (pick(d, "title", "desc", "content") or "").strip() or "(无标题)"
    ws1.append([i, _text, pick(d, "nickname", "author"),
                ms_to_dt(pick(d, "time", "create_time")),
                to_int(pick(d, "liked_count", "like_count")),
                len(manifest.get(_nid, [])) or len(get_images(d)),
                d.get("desc") or d.get("content") or "",
                pick(d, "note_url", "aweme_url", "video_url")])
style(ws1, [6, 34, 14, 18, 9, 9, 60, 40], {2, 7, 8}, {4}, {1, 5, 6})
ws2 = wb.create_sheet("评论")
ws2.append(["序号", "笔记ID", "评论内容", "昵称", "点赞", "时间"])
for i, d in enumerate(comments, 1):
    ws2.append([i, nid_of(d), d.get("content", ""), d.get("nickname", ""), int(d.get("like_count") or 0), ms_to_dt(d.get("create_time"))])
style(ws2, [6, 26, 60, 14, 9, 18], {3}, {6}, {1, 5})
wb.properties.title = f"{STEM}爬取结果-{DATE}"
wb.save(EXCEL)
print(f"[3/3] Excel: {EXCEL}")
print("DONE")
