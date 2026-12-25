@echo off
rem TableBook LAN pilot - LOCAL DEMO MODE (this computer only, separate demo data)
rem Any 1-12 character passwords for every role. Never use for real service.
chcp 65001 >nul
cd /d "%~dp0\.."
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3 is required: https://www.python.org/downloads/
  pause
  exit /b 1
)
python server\tablebook_server.py --demo-mode serve --port 8100 %*
pause
