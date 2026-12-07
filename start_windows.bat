@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  start "QJOS Local Server" /min py -m http.server 8765 --bind 127.0.0.1
) else (
  where python >nul 2>nul
  if errorlevel 1 (
    echo Python 3 was not found. Install Python 3 and try again.
    pause
    exit /b 1
  )
  start "QJOS Local Server" /min python -m http.server 8765 --bind 127.0.0.1
)
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:8765/
endlocal
