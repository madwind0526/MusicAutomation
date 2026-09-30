@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

rem Ports this app owns (see C:\Claude\PORTS.md). SongYUE2's own port 4311 is deliberately left
rem alone - stopping this app must never shut down a running music generation server.
echo Stopping Music Automation...

for %%R in (4312 5181) do (
    for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":%%R " ^| findstr "LISTENING"') do (
        echo Stopping process on port %%R ^(PID %%P^)...
        taskkill /F /PID %%P >nul 2>&1
    )
)

rem concurrently re-parents the two npm children, so they can outlive the cmd window they were
rem started from; match them by the window title this app's start.bat gives them.
taskkill /F /IM node.exe /FI "WINDOWTITLE eq Music Automation*" >nul 2>&1

echo Done.
