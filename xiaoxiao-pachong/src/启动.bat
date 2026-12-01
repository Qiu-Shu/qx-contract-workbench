@echo off
chcp 65001 >nul
rem 小小爬虫 · 便携启动（Windows）
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo 还没初始化运行环境，先跑一遍安装脚本…
  call "安装.bat"
  if errorlevel 1 exit /b 1
)
".venv\Scripts\python.exe" gui_app.py
