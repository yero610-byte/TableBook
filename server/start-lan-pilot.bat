@echo off
rem TableBook LAN pilot - Windows startup
rem Usage: double-click, or run from cmd:  server\start-lan-pilot.bat [--port 8000]
chcp 65001 >nul
cd /d "%~dp0\.."
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3 is required: https://www.python.org/downloads/
  pause
  exit /b 1
)
python server\tablebook_server.py serve %*
pause
