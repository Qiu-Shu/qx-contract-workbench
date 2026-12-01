#!/bin/zsh
# 小小爬虫 · 一次性安装（macOS）
# 需要 Python 3.11（没装的话会提示去 python.org 下载）
cd "$(dirname "$0")" || exit 1
PROJ="$(pwd)"
cd "$PROJ" || exit 1

echo "────────────────────────────────────────"
echo " 小小爬虫 · 安装"
echo "────────────────────────────────────────"

PY=""
for c in python3.11 python3.12 python3.13 python3; do
  if command -v "$c" >/dev/null 2>&1; then
    v=$("$c" -c 'import sys;print("%d.%d"%sys.version_info[:2])' 2>/dev/null)
    case "$v" in
      3.1[1-9]) PY="$c"; break ;;
    esac
  fi
done

if [ -z "$PY" ]; then
  echo "✗ 没找到 Python 3.11+。请先安装：https://www.python.org/downloads/"
  echo "  装完再双击本脚本。"
  read -r "?按回车关闭…"
  exit 1
fi
echo "· Python: $($PY -V)"

if [ ! -x ".venv/bin/python" ]; then
  echo "· 创建虚拟环境 .venv"
  "$PY" -m venv .venv || { echo "✗ 创建失败"; read -r "?按回车关闭…"; exit 1; }
fi

echo "· 安装依赖（几分钟）"
./.venv/bin/python -m pip install -q --upgrade pip
./.venv/bin/python -m pip install -q -r requirements.txt || {
  echo "✗ 依赖安装失败，检查网络或换镜像："
  echo "  ./.venv/bin/python -m pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple"
  read -r "?按回车关闭…"; exit 1
}

echo "· 检查浏览器"
BROWSER_OK=$(./.venv/bin/python - <<'EOF'
from tools import browser_setup as bs
p = bs.resolve(auto_install=False)
print(p or "")
EOF
)
if [ -z "$BROWSER_OK" ]; then
  echo "  本机没有 Chrome/Edge，下载内置 Chromium（约 150MB，装进项目目录）…"
  # 官方 CDN 国内基本连不上，用镜像；装到项目内 .pw-browsers，整包拷走可离线用
  PLAYWRIGHT_BROWSERS_PATH="$PROJ/.pw-browsers" \
  PLAYWRIGHT_DOWNLOAD_HOST=https://registry.npmmirror.com/-/binary/playwright \
    ./.venv/bin/python -m playwright install chromium
  # 收尾时若报 __dirlock 删除失败，可忽略——浏览器已经落盘可用了
  if [ -d "$PROJ/.pw-browsers" ]; then
    echo "  内置浏览器已就位：$(du -sh "$PROJ/.pw-browsers" | cut -f1)"
  else
    echo "  ✗ 内置浏览器下载失败：请安装 Microsoft Edge 后重试（更省事）"
  fi
else
  echo "  已有可用浏览器：$BROWSER_OK"
fi

echo ""
echo "✓ 安装完成。以后双击「启动.command」即可运行。"
echo "  首次采集需要扫码登录，登录态会保存在 browser_data/ 里。"
read -r "?按回车关闭…"
