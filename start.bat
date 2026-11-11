@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

rem Ports are allocated centrally in C:\Claude\PORTS.md (MusicAutomation: API 4312, UI 5181).
rem Vite runs with --strictPort, so a port clash fails loudly instead of sliding to another port.
set "API_PORT=4312"
set "WEB_PORT=5181"
set "SONGYUE_PORT=4311"

echo Checking for an existing Music Automation server on ports %API_PORT%/%WEB_PORT%...

for %%R in (%API_PORT% %WEB_PORT%) do (
    for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":%%R " ^| findstr "LISTENING"') do (
        echo Found existing process on port %%R ^(PID %%P^) - stopping it...
        taskkill /F /PID %%P >nul 2>&1
    )
)

rem concurrently re-parents the two npm children, so they can outlive the cmd window they were
rem started from; match them by the window title this app's start.bat gives them.
taskkill /F /IM node.exe /FI "WINDOWTITLE eq Music Automation*" >nul 2>&1

rem SongYUE2's own port is never killed here - this app only talks to it over HTTP, so a running
rem generation server must be reused rather than restarted.
set "SONGYUE_RUNNING="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":%SONGYUE_PORT% " ^| findstr "LISTENING"') do set "SONGYUE_RUNNING=1"
if defined SONGYUE_RUNNING (
    echo SongYUE2 API already running on port %SONGYUE_PORT% - reusing it.
) else (
    echo SongYUE2 API is not running on port %SONGYUE_PORT%. Start SongYUE2 with its own Start-SongYUE2.cmd first.
)

if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
)

echo Starting Music Automation ^(API :%API_PORT%, UI :%WEB_PORT%)...
start "Music Automation" cmd /c "npm run dev"
echo Done. Open http://127.0.0.1:%WEB_PORT%
start "" /min C:\Claude\open-url.bat http://127.0.0.1:%WEB_PORT%
