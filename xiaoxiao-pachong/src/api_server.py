#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小小爬虫 · AI 调用接口（本地 HTTP API）

让 AI / 脚本直接驱动本应用，无需操作图形界面。

启动：
    .venv/bin/python api_server.py --port 8765

接口一览（全部 JSON，UTF-8）：
    GET  /health                      健康检查
    GET  /api/platforms               支持的平台
    POST /api/crawl                   发起采集，返回 task_id
    GET  /api/task/<id>               查询任务状态与日志
    GET  /api/tasks                   全部任务
    POST /api/task/<id>/stop          停止任务
    GET  /api/data                    已采集数据列表
    POST /api/delete                  删除数据（body: {"paths": ["data/xhs"]}）
    POST /api/export                  生成画廊 + Excel（body: {"platform":"xhs","date":"2026-11-30"}）

POST /api/crawl 请求体示例：
{
  "platform": "xhs",              // xhs|dy|bili|wb|zhihu
  "keywords": "律师,离婚",         // 中英文逗号都行
  "notes": 15,                    // 帖子/视频条数
  "comments": 10,                 // 评论条数；大图模式下=含大图评论条数
  "mode": "normal",               // normal | large
  "min_mb": 2,                    // 大图模式阈值（MB）
  "images": true,                 // 常规模式是否下图片
  "videos": false,                // 常规模式是否下视频
  "login": "qrcode",              // qrcode | cookie
  "cookies": ""                   // login=cookie 时必填
}
"""
import argparse
from collections import deque
import json
import os
import sys
import shutil
import subprocess
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs


# 知乎签名依赖 node；打包版 node 在 app 包内，源码版回退到 WorkBuddy 的 node。
def _ensure_node_on_path():
    if shutil.which("node"):
        return
    here = Path(__file__).resolve()
    candidates = [here.parent.parent.parent / "runtime" / "node" / "bin"]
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
UV = sys.executable
VENV_PY = sys.executable

PLATFORMS = {"xhs": "小红书", "dy": "抖音", "bili": "B站", "wb": "微博", "zhihu": "知乎"}
DIR_NAMES = {"xhs": "小红书", "douyin": "抖音", "bili": "B站", "weibo": "微博",
             "zhihu": "知乎", "kuaishou": "快手", "tieba": "贴吧"}
NO_MEDIA = {"tieba", "zhihu"}

TASKS: dict = {}
LOCK = threading.Lock()


def _now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _build_cmd(body: dict) -> list:
    platform = (body.get("platform") or "xhs").strip()
    if platform not in PLATFORMS:
        raise ValueError("platform 必须是 " + "/".join(PLATFORMS))

    keywords = (body.get("keywords") or "").strip()
    if not keywords:
        raise ValueError("keywords 不能为空")

    notes = int(body.get("notes") or 15)
    comments = int(body.get("comments") or 0)
    mode = (body.get("mode") or "normal").strip()

    cmd = [UV, "main.py", "--platform", platform,
           "--type", "search", "--keywords", keywords,
           "--crawler_max_notes_count", str(notes),
           "--max_comments_count_singlenotes", str(comments)]

    login = (body.get("login") or "qrcode").strip()
    if login == "cookie":
        cookies = (body.get("cookies") or "").strip()
        if not cookies:
            raise ValueError("login=cookie 时必须提供 cookies")
        cmd += ["--lt", "cookie", "--cookies", cookies]
    else:
        cmd += ["--lt", "qrcode"]

    if mode == "large":
        min_mb = float(body.get("min_mb") or 2)
        cmd += ["--get_media", "true", "--large_image_mode", "true",
                "--min_image_mb", str(min_mb)]
    else:
        images = bool(body.get("images", True))
        videos = bool(body.get("videos", False))
        if (images or videos) and platform not in NO_MEDIA:
            cmd += ["--get_media", "true",
                    "--get_images", "true" if images else "false",
                    "--get_videos", "true" if videos else "false"]
    return cmd


def _run_task(task_id: str, cmd: list, platform: str):
    task = TASKS[task_id]
    try:
        env = dict(os.environ, PYTHONUNBUFFERED="1")
        proc = subprocess.Popen(cmd, cwd=str(BASE), stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True,
                                bufsize=1, env=env)
        task["pid"] = proc.pid
        task["status"] = "running"
        for line in proc.stdout:
            with LOCK:
                task["logs"].append(line.rstrip("\n"))
                if len(task["logs"]) > 2000:
                    del task["logs"][:500]
        proc.wait()
        task["returncode"] = proc.returncode
        task["status"] = "done" if proc.returncode == 0 else "failed"
        task["finished_at"] = _now()
        if proc.returncode == 0:
            if task.get("auto_origin") and platform == "xhs":
                today = time.strftime("%Y-%m-%d")
                with LOCK:
                    task["logs"].append("正在自动提取小红书原图…")
                try:
                    subprocess.run([VENV_PY, str(BASE / "xhs_origin.py"),
                                    "--data", "--date", today],
                                   cwd=str(BASE), capture_output=True, text=True,
                                   timeout=3600)
                except Exception as exc:
                    with LOCK:
                        task["logs"].append(f"原图提取失败: {exc}")
            task["output"] = _export(platform, time.strftime("%Y-%m-%d"))
    except Exception as exc:
        task["status"] = "failed"
        task["error"] = str(exc)
        task["finished_at"] = _now()


def _export(platform: str, date: str) -> dict:
    """调用 finish.py 生成画廊和 Excel"""
    try:
        r = subprocess.run([VENV_PY, str(BASE / "finish.py"), platform, date],
                           cwd=str(BASE), capture_output=True, text=True, timeout=600)
        out = (r.stdout or "").strip()
        # 产物名以关键词开头（花兮-小红书图片-2026-11-30），路径直接取 finish.py 的输出
        gallery = excel = ""
        for line in out.splitlines():
            for key, slot in (("画廊: ", "g"), ("Excel: ", "x")):
                if key in line:
                    val = line.split(key, 1)[1].strip()
                    if slot == "g":
                        gallery = val
                    else:
                        excel = val
        return {
            "gallery": gallery if gallery and Path(gallery).exists() else "",
            "excel": excel if excel and Path(excel).exists() else "",
            "stdout": out[:1500],
        }
    except Exception as exc:
        return {"error": str(exc)}


def _desktop_artifacts(platform_path: Path) -> list:
    """该平台在桌面的导出产物（图片文件夹 / 画廊 / Excel）"""
    name = DIR_NAMES.get(platform_path.name, platform_path.name)
    dates = set()
    jl = platform_path / "jsonl"
    if jl.is_dir():
        for f in jl.glob("search_contents_*.jsonl"):
            dates.add(f.stem.replace("search_contents_", ""))
    desktop = Path.home() / "Desktop"
    out = []
    for d in dates:
        for pat in (f"*{name}-{d}",                      # 新：整个成品文件夹
                    f"*{name}图片-{d}", f"*{name}图片_{d}",
                    f"*{name}画廊-{d}.html", f"*{name}画廊_{d}.html",
                    f"*{name}爬取结果-{d}.xlsx", f"*{name}爬取结果_{d}.xlsx"):
            for cand in sorted(desktop.glob(pat)):
                if cand not in out:
                    out.append(cand)
    return out


CALLS = deque(maxlen=80)


def _record(method: str, path: str, ip: str = ""):
    """留一份调用记录，界面/文档页能看到接口到底有没有被用"""
    CALLS.appendleft({"time": _now(), "method": method, "path": path, "ip": ip})


def _docs_html(port: int) -> str:
    return """<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>小小爬虫 · AI 接口</title><style>
body{font-family:-apple-system,"PingFang SC",sans-serif;background:#faf9f7;color:#1f2329;
margin:0;padding:32px 28px;line-height:1.7}
h1{font-size:22px;margin:0 0 4px}.sub{color:#8a8f98;font-size:13px;margin-bottom:22px}
.card{background:#fff;border:1px solid #e8e6e2;border-radius:12px;padding:18px 20px;margin-bottom:16px}
h2{font-size:15px;margin:0 0 10px}
code{background:#f3f2ef;padding:2px 6px;border-radius:5px;font-size:12.5px}
pre{background:#2b2b2b;color:#e8e8e8;padding:12px 14px;border-radius:8px;overflow:auto;font-size:12.5px}
input,select{padding:7px 9px;border:1px solid #e0ded9;border-radius:8px;font-size:13px;margin:0 6px 8px 0}
button{background:#c0392b;color:#fff;border:0;padding:8px 16px;border-radius:8px;font-size:13px;cursor:pointer}
table{border-collapse:collapse;width:100%;font-size:12.5px}
td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #f0eeea}
</style></head><body>
<h1>小小爬虫 · AI 接口</h1>
<div class="sub">本机 HTTP 服务 · <code>http://127.0.0.1:__PORT__</code> · 给 AI 或脚本直接驱动</div>

<div class="card"><h2>试一下（会真的开始采集）</h2>
<select id="pf"><option value="xhs">小红书</option><option value="wb">微博</option>
<option value="bili">B站</option><option value="dy">抖音</option></select>
<input id="kw" placeholder="关键词，逗号分隔" size="22">
<input id="nt" type="number" value="5" min="1" max="200" style="width:80px">
<select id="md"><option value="normal">常规</option><option value="large">大图模式</option></select>
<button onclick="go()">发起采集</button>
<pre id="out">—</pre></div>

<div class="card"><h2>端点</h2>
<table>
<tr><th>方法</th><th>路径</th><th>说明</th></tr>
<tr><td>GET</td><td><code>/health</code></td><td>健康检查</td></tr>
<tr><td>GET</td><td><code>/api/platforms</code></td><td>支持的平台</td></tr>
<tr><td>POST</td><td><code>/api/crawl</code></td><td>发起采集，返回 task_id</td></tr>
<tr><td>GET</td><td><code>/api/task/&lt;id&gt;</code></td><td>任务状态与日志</td></tr>
<tr><td>GET</td><td><code>/api/tasks</code></td><td>全部任务</td></tr>
<tr><td>POST</td><td><code>/api/task/&lt;id&gt;/stop</code></td><td>停止任务</td></tr>
<tr><td>GET</td><td><code>/api/data</code></td><td>已采集数据</td></tr>
<tr><td>POST</td><td><code>/api/export</code></td><td>生成画廊 + Excel</td></tr>
<tr><td>POST</td><td><code>/api/delete</code></td><td>删除数据</td></tr>
</table></div>

<div class="card"><h2>最近调用</h2><pre id="calls">加载中…</pre></div>

<script>
async function go(){
  const out=document.getElementById('out');
  out.textContent='提交中…';
  const body={platform:pf.value,keywords:kw.value,notes:+nt.value,
              comments:0,mode:md.value,min_mb:2,images:true,login:'qrcode'};
  const r=await fetch('/api/crawl',{method:'POST',headers:{'Content-Type':'application/json'},
                                   body:JSON.stringify(body)});
  const j=await r.json(); out.textContent=JSON.stringify(j,null,2);
  if(j.task_id){ poll(j.task_id); }
}
async function poll(id){
  const out=document.getElementById('out');
  for(let i=0;i<120;i++){
    await new Promise(r=>setTimeout(r,2000));
    const j=await (await fetch('/api/task/'+id+'?tail=6')).json();
    out.textContent='['+j.status+']\n'+(j.logs||[]).join('\n')+
      (j.output&&j.output.gallery?'\n\n画廊: '+j.output.gallery:'');
    if(j.status==='done'||j.status==='failed'||j.status==='stopped') break;
  }
  loadCalls();
}
async function loadCalls(){
  const j=await (await fetch('/api/calls')).json();
  document.getElementById('calls').textContent=(j.calls||[]).map(c=>
    c.time+'  '+c.method+' '+c.path).join('\n')||'还没有调用';
}
loadCalls(); setInterval(loadCalls,5000);
</script></body></html>""".replace("__PORT__", str(port))


def _list_data() -> list:
    out = []
    root = BASE / "data"
    if not root.exists():
        return out
    for d in sorted(root.iterdir()):
        jl = d / "jsonl"
        if not jl.exists():
            continue
        for f in sorted(jl.glob("search_contents_*.jsonl")):
            date = f.stem.replace("search_contents_", "")
            notes = sum(1 for _ in open(f, encoding="utf-8"))
            cf = jl / f"search_comments_{date}.jsonl"
            comments = sum(1 for _ in open(cf, encoding="utf-8")) if cf.exists() else 0
            media_dir = d / "media"
            images = 0
            if media_dir.is_dir():
                images = sum(1 for p in media_dir.rglob("*")
                             if p.is_file() and p.suffix.lower()
                             in (".jpg", ".jpeg", ".png", ".webp"))
            out.append({
                "platform": DIR_NAMES.get(d.name, d.name),
                "code": d.name,
                "date": date,
                "notes": notes,
                "comments": comments,
                "images": images,
                "path": str(d.relative_to(BASE)),
            })
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "XiaoXiaoPachong/1.0"

    def log_message(self, fmt, *args):
        pass  # 静默，避免刷屏

    # ---------- 工具 ----------
    def _send(self, code: int, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {}

    # ---------- 路由 ----------
    def do_GET(self):
        u = urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        try:
            _record("GET", self.path)
            if path == "/health":
                return self._send(200, {"ok": True, "time": _now()})
            if path in ("/", "/docs"):
                self.send_response(200)
                body = _docs_html(self.server.server_address[1]).encode("utf-8")
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/api/calls":
                return self._send(200, {"calls": list(CALLS)})
            if path == "/api/platforms":
                return self._send(200, {"platforms": PLATFORMS})
            if path == "/api/data":
                return self._send(200, {"data": _list_data()})
            if path == "/api/tasks":
                with LOCK:
                    return self._send(200, {"tasks": [
                        {k: v for k, v in t.items() if k != "logs"}
                        for t in TASKS.values()]})
            if path.startswith("/api/task/"):
                tid = path.split("/")[-1]
                t = TASKS.get(tid)
                if not t:
                    return self._send(404, {"error": "task not found"})
                tail = int((parse_qs(u.query).get("tail") or ["80"])[0])
                data = {k: v for k, v in t.items() if k != "logs"}
                data["logs"] = t["logs"][-tail:]
                return self._send(200, data)
            return self._send(404, {"error": "unknown path", "path": path})
        except Exception as exc:
            return self._send(500, {"error": str(exc)})

    def do_POST(self):
        path = urlparse(self.path).path.rstrip("/")
        try:
            _record("POST", self.path)
            if path == "/api/crawl":
                body = self._body()
                cmd = _build_cmd(body)
                task_id = uuid.uuid4().hex[:12]
                with LOCK:
                    TASKS[task_id] = {
                        "id": task_id, "status": "pending",
                        "platform": body.get("platform"), "mode": body.get("mode", "normal"),
                        "keywords": body.get("keywords"),
                        "created_at": _now(), "logs": [],
                        "cmd": " ".join(cmd),
                        "auto_origin": bool(body.get("auto_origin", body.get("platform") == "xhs")),
                    }
                threading.Thread(target=_run_task,
                                 args=(task_id, cmd, cmd[4]), daemon=True).start()
                return self._send(200, {"task_id": task_id})

            if path.startswith("/api/task/") and path.endswith("/stop"):
                tid = path.split("/")[-2]
                t = TASKS.get(tid)
                if not t:
                    return self._send(404, {"error": "task not found"})
                pid = t.get("pid")
                if pid:
                    subprocess.run(["kill", "-TERM", str(pid)], capture_output=True)
                    t["status"] = "stopping"
                return self._send(200, {"ok": True})

            if path == "/api/delete":
                body = self._body()
                paths = body.get("paths") or []
                keep_desktop = bool(body.get("keep_desktop", False))
                removed, errors = [], []
                for rel in paths:
                    p = (BASE / rel).resolve()
                    if not str(p).startswith(str(BASE)) or not p.exists():
                        errors.append(f"{rel}: 不存在或越界")
                        continue
                    try:
                        targets = [p]
                        if not keep_desktop:
                            targets += _desktop_artifacts(p)
                        for t in targets:
                            subprocess.run(
                                ["osascript", "-e",
                                 f'tell application "Finder" to delete POSIX file "{t}"'],
                                capture_output=True, text=True)
                            if t.exists():
                                import shutil
                                if t.is_dir():
                                    shutil.rmtree(t, ignore_errors=True)
                                else:
                                    t.unlink(missing_ok=True)
                        removed.append(rel)
                    except Exception as exc:
                        errors.append(f"{rel}: {exc}")
                return self._send(200, {"removed": removed, "errors": errors})

            if path == "/api/export":
                body = self._body()
                platform = body.get("platform") or "xhs"
                date = body.get("date") or time.strftime("%Y-%m-%d")
                return self._send(200, _export(platform, date))

            return self._send(404, {"error": "unknown path", "path": path})
        except ValueError as exc:
            return self._send(400, {"error": str(exc)})
        except Exception as exc:
            return self._send(500, {"error": str(exc)})


def main():
    ap = argparse.ArgumentParser(description="小小爬虫 AI 接口")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"小小爬虫 API 已启动: http://{args.host}:{args.port}")
    print("健康检查: curl http://%s:%d/health" % (args.host, args.port))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")


if __name__ == "__main__":
    main()
