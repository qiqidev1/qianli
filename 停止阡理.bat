@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Qianli - Stop
node start.cjs --stop
if errorlevel 1 (
  echo [ERROR] Stop failed.
  pause
  exit /b 1
)
timeout /t 2 >nul
