@echo off
REM Tiny Taps: start the local dev server (127.0.0.1 only) and open the game in the browser.
REM   run.bat          serves http://127.0.0.1:8792/
REM   run.bat 8800     uses another port
REM Close this window, or press Ctrl+C, to stop the server.
REM Set TINYTAPS_NO_BROWSER=1 to start the server without opening a browser.
setlocal
cd /d "%~dp0"
set "PORT=%~1"
if "%PORT%"=="" set "PORT=8792"
where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found on PATH. Install Python 3.10 or newer from https://www.python.org/
  pause
  exit /b 1
)
if not defined TINYTAPS_NO_BROWSER (
  REM opens the page about two seconds from now, once the server below is listening
  start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start "" http://127.0.0.1:%PORT%/"
)
python serve.py --port %PORT%
if errorlevel 1 pause
endlocal
