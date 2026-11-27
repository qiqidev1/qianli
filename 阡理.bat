@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Qianli - Paper Rewriter
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 18 or newer first.
  echo         https://nodejs.org/
  pause
  exit /b 1
)
node start.cjs
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to start. See data\server.log for details.
  pause
  exit /b 1
)
timeout /t 3 >nul
