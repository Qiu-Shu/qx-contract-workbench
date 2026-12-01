@echo off
chcp 65001 >nul
rem 小小爬虫 · 一次性安装（Windows）
cd /d "%~dp0"

echo ────────────────────────────────────────
echo  小小爬虫 · 安装
echo ────────────────────────────────────────

where py >nul 2>nul
if errorlevel 1 (
  echo ✗ 没找到 Python。请先安装 3.11+：https://www.python.org/downloads/
  echo   安装时记得勾选 "Add python.exe to PATH"
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo · 创建虚拟环境 .venv
  py -3.11 -m venv .venv 2>nul || py -3 -m venv .venv
  if errorlevel 1 (
    echo ✗ 创建失败，请确认已安装 Python 3.11+
    pause
    exit /b 1
  )
)

echo · 安装依赖（几分钟）
".venv\Scripts\python.exe" -m pip install -q --upgrade pip
".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
if errorlevel 1 (
  echo ✗ 依赖安装失败，可换国内镜像重试：
  echo   .venv\Scripts\python.exe -m pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
  pause
  exit /b 1
)

echo · 检查浏览器
".venv\Scripts\python.exe" -c "from tools import browser_setup as bs; print(bs.resolve(auto_install=False) or '')" > "%TEMP%\mc_br.txt"
set /p BROWSER_OK=<"%TEMP%\mc_br.txt"
if "%BROWSER_OK%"=="" (
  echo   本机没有 Chrome/Edge，下载内置 Chromium（约 150MB，装进项目目录）…
  set PLAYWRIGHT_BROWSERS_PATH=%~dp0.pw-browsers
  set PLAYWRIGHT_DOWNLOAD_HOST=https://registry.npmmirror.com/-/binary/playwright
  ".venv\Scripts\python.exe" -m playwright install chromium
  set PLAYWRIGHT_DOWNLOAD_HOST=
  set PLAYWRIGHT_BROWSERS_PATH=
  if not exist ".pw-browsers" (
    echo   ✗ 内置浏览器下载失败：请安装 Microsoft Edge 后重试（更省事）
  )
) else (
  echo   已有可用浏览器：%BROWSER_OK%
)

echo.
echo ✓ 安装完成。以后双击「启动.bat」即可运行。
echo   首次采集需要扫码登录，登录态保存在 browser_data 目录里。
pause
