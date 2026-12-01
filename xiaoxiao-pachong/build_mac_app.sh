#!/bin/zsh
# 小小爬虫 · macOS 自包含打包脚本
#
# 把一个 Python 项目目录 + venv + node + 内置 Chromium 组装成可在
# Apple Silicon Mac 上双击运行的 .app（无需目标机安装 Python/Node/Chrome）。
#
# 前置：
#   1. 项目已用 uv 建好 .venv（Python 3.11）
#   2. .pw-browsers 里有 playwright 的 chromium（playwright install chromium）
#   3. 本机有 node（任意版本，仅需可执行文件）
#
# 用法：./build_mac_app.sh <项目目录> <输出app名> [python解释器目录]
# 例：  ./build_mac_app.sh ./src 小小爬虫.app /path/to/cpython-3.11

set -euo pipefail

PROJ="${1:?用法: build_mac_app.sh <项目目录> <输出app名> [python目录]}"
APPNAME="${2:-小小爬虫.app}"
PYDIR="${3:-$(python3 -c 'import sys,os;print(os.path.dirname(os.path.dirname(sys.executable)))')}"
NODE_BIN="$(command -v node || true)"

PROJ="$(cd "$PROJ" && pwd)"
STAGE="$(pwd)/build-stage"
APP="$STAGE/$APPNAME"
RES="$APP/Contents/Resources"

rm -rf "$STAGE"; mkdir -p "$RES/runtime" "$RES/app" "$APP/Contents/MacOS"

echo "[1/6] 复制项目（排除可重建/隐私/大依赖）"
rsync -a \
  --exclude='.venv' --exclude='.pw-browsers' --exclude='data' --exclude='browser_data' \
  --exclude='.git' --exclude='__pycache__' --exclude='*.pyc' --exclude='.pytest_cache' \
  --exclude='*.bak-*' --exclude='.!*' --exclude='*.log' --exclude='*.whl' \
  --exclude='node_modules' \
  "$PROJ/" "$RES/app/MediaCrawler/"
# .venv 和 .pw-browsers 是运行必需品，单独整目录带过来
cp -a "$PROJ/.venv" "$RES/app/MediaCrawler/.venv"
cp -a "$PROJ/.pw-browsers" "$RES/app/MediaCrawler/.pw-browsers"

echo "[2/6] 复制 Python 解释器整包（含 tkinter 的 tcl/tk）"
cp -a "$PYDIR" "$RES/runtime/python"

echo "[3/6] 复制 node 单二进制（execjs 签名知乎用）"
mkdir -p "$RES/runtime/node/bin"
if [ -n "$NODE_BIN" ]; then cp -a "$NODE_BIN" "$RES/runtime/node/bin/node"; else echo "警告：本机无 node，知乎签名将不可用"; fi

echo "[4/6] 修 venv：python 软链改实体副本（防止传输丢软链）+ 改 pyvenv.cfg"
VENV="$RES/app/MediaCrawler/.venv"
PYBIN="$RES/runtime/python/bin/python3.11"
[ -f "$PYBIN" ] || PYBIN="$RES/runtime/python/bin/python3"
rm -f "$VENV/bin/python" "$VENV/bin/python3" "$VENV/bin/python3.11"
cp "$PYBIN" "$VENV/bin/python"; cp "$PYBIN" "$VENV/bin/python3"; cp "$PYBIN" "$VENV/bin/python3.11"
printf 'home = %s\nimplementation = CPython\nversion_info = 3.11\ninclude-system-site-packages = false\nprompt = mediacrawler\n' \
  "$RES/runtime/python/bin" > "$VENV/pyvenv.cfg"

echo "[5/6] 写 launcher（全相对路径）"
cat > "$APP/Contents/MacOS/launcher" <<'LAUNCH'
#!/bin/zsh
CONTENTS="$(cd "$(dirname "$0")/.." && pwd)"
RES="$CONTENTS/Resources"
PROJ="$RES/app/MediaCrawler"
NODE_BIN="$RES/runtime/node/bin"
[ -x "$NODE_BIN/node" ] && export PATH="$NODE_BIN:$PATH"
mkdir -p "$PROJ/data" "$PROJ/browser_data" 2>/dev/null
cd "$PROJ" || exit 1
exec "$PROJ/.venv/bin/python" "$PROJ/gui_app.py"
LAUNCH
chmod +x "$APP/Contents/MacOS/launcher"

echo "[6/6] Info.plist + ad-hoc 深度签名"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>小小爬虫</string>
<key>CFBundleDisplayName</key><string>小小爬虫</string>
<key>CFBundleIdentifier</key><string>com.han.xiaoxiaopachong</string>
<key>CFBundleVersion</key><string>1.0.0</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>launcher</string>
<key>LSMinimumSystemVersion</key><string>10.15</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --deep --sign - "$APP"

echo ""
echo "完成：$APP"
echo "打包 zip：ditto -c -k --sequesterRsrc --keepParent \"$APP\" 小小爬虫.zip"
echo "提示：ad-hoc 签名≠公证，目标机首次打开需 右键→打开 或 xattr -dr com.apple.quarantine。"
