#!/bin/zsh
# 小小爬虫 · 便携启动（macOS）
# 双击即可运行；不依赖电脑上装了没有 Chrome
cd "$(dirname "$0")" || exit 1
PROJ="$(pwd)"

if [ ! -x "$PROJ/.venv/bin/python" ]; then
  echo "还没初始化运行环境，先跑一遍安装脚本…"
  zsh "$PROJ/安装.command" || exit 1
fi

exec "$PROJ/.venv/bin/python" "$PROJ/gui_app.py"
