@echo off
title TraceLane Graph
cd /d "%~dp0"
echo.
echo === 1/3  Loading and scoring demo data in Aura (a few minutes; reuses data already loaded) ===
call npm.cmd run load -- --reuse
if errorlevel 1 goto fail
echo.
echo === 2/3  Verifying Aura against the reference engine ===
call npm.cmd run verify
if errorlevel 1 goto fail
echo.
echo === 3/3  Starting TraceLane Graph on http://127.0.0.1:8600 ===
start "" http://127.0.0.1:8600
call npm.cmd start
goto end
:fail
echo.
echo Something failed. Copy everything above and send it back to Claude.
:end
pause
