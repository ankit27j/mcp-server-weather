@echo off
echo Starting Weather MCP App...
echo.
echo Step 1: Starting Express proxy server...
start "MCP Proxy" cmd /k "npm --prefix \"%~dp0frontend\" run proxy"
timeout /t 2 /nobreak >nul
echo Step 2: Starting React frontend...
cd /d "%~dp0frontend"
npm run dev
pause
