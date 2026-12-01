# 小小爬虫 · AI 调用接口

本地 HTTP 接口，供 AI / 脚本直接驱动采集，无需操作图形界面。

## 启动

界面上点右上角 **「AI 接口」** 即可开关；或命令行：

```bash
cd ~/WorkBuddy/2026-11-30-11-07-48/MediaCrawler
.venv/bin/python api_server.py --port 8770
```

默认地址：`http://127.0.0.1:8770`

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| GET | `/api/platforms` | 支持的平台代码 |
| POST | `/api/crawl` | 发起采集，返回 `task_id` |
| GET | `/api/task/<id>?tail=80` | 任务状态 + 最近 N 行日志 |
| GET | `/api/tasks` | 全部任务（不含日志） |
| POST | `/api/task/<id>/stop` | 停止任务 |
| GET | `/api/data` | 已采集数据（含图片张数） |
| POST | `/api/delete` | 删除数据目录 |
| POST | `/api/export` | 重新生成画廊 + Excel |

## 发起采集

```bash
curl -X POST http://127.0.0.1:8770/api/crawl \
  -H 'Content-Type: application/json' \
  -d '{
    "platform": "bili",
    "keywords": "摄影,cos",
    "notes": 3,
    "comments": 5,
    "mode": "large",
    "min_mb": 2
  }'
# → {"task_id": "cc0984086ae3"}
```

字段说明：

| 字段 | 取值 | 说明 |
|---|---|---|
| `platform` | `xhs` `dy` `bili` `wb` `zhihu` | 平台 |
| `keywords` | 字符串 | 多个用中/英文逗号分隔 |
| `notes` | 整数 | 帖子/视频条数 |
| `comments` | 整数 | 常规模式=评论条数；**大图模式=含合格大图评论条数** |
| `mode` | `normal` `large` | 采集模式 |
| `min_mb` | 数字 | 大图模式阈值（MB） |
| `images` / `videos` | 布尔 | 常规模式是否下图片/视频 |
| `login` | `qrcode` `cookie` | 登录方式 |
| `cookies` | 字符串 | `login=cookie` 时必填 |
| `auto_origin` | 布尔 | 小红书：采集完自动提取原图（不重编码），默认 false |

## 查询进度

```bash
curl "http://127.0.0.1:8770/api/task/cc0984086ae3?tail=20"
```

返回：

```json
{
  "id": "cc0984086ae3",
  "status": "running|done|failed|stopping",
  "returncode": 0,
  "output": {"gallery": "...html", "excel": "...xlsx", "stdout": "..."},
  "logs": ["...", "..."]
}
```

任务完成后会自动生成画廊 HTML 和 Excel，路径在 `output` 里。

## 查看 / 清理数据

```bash
curl http://127.0.0.1:8770/api/data

curl -X POST http://127.0.0.1:8770/api/delete \
  -H 'Content-Type: application/json' \
  -d '{"paths": ["data/xhs", "data/bili"]}'
```

## 说明

- 所有接口仅监听 `127.0.0.1`，不对局域网开放。
- 采集任务异步执行，用 `task_id` 轮询；日志最多保留 2000 行。
- 首次使用某平台需要扫码登录一次（登录态存在 `browser_data/`，后续复用）。
