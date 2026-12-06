@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Restart tunnel: clean stale PaperPal / cloudflared processes, then start.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-tunnel.ps1" %*
echo.
pause
