@echo off
rem Double-click this file to put Clock1t online for free, from this computer.
rem Cloudflare gives it a public https:// link - no account, money or card needed.
rem The site works while this window is open and the computer stays awake.
title Clock1t - public link
cd /d "%~dp0"

where node >nul 2>nul || (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing dependencies - this takes a minute the first time...
  call npm install || (
    echo.
    echo npm install failed. Make sure this folder is not inside C:\Users\yourname or OneDrive.
    pause
    exit /b 1
  )
)

call :find_cloudflared
if not defined CF (
  echo Installing Cloudflare's free tunnel tool, cloudflared. Click Yes if Windows asks...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  call :find_cloudflared
)
if not defined CF (
  echo.
  echo Could not install cloudflared automatically. Download "cloudflared-windows-amd64.exe" from
  echo https://github.com/cloudflare/cloudflared/releases/latest , rename it to cloudflared.exe,
  echo put it in this folder and double-click this file again.
  pause
  exit /b 1
)

rem Only this computer can reach the server directly. Everyone else comes in through Cloudflare,
rem which tells the server each visitor's real address (for bans) and country (for the flags).
set PORT=3000
set HOST=127.0.0.1
set CLIENT_IP_HEADER=cf-connecting-ip
start "Clock1t server" cmd /k npm start

echo.
echo Creating your public link. In a few seconds a line like
echo     https://some-random-words.trycloudflare.com
echo appears below: that is your site's address. Share it with anyone.
echo Keep this window AND the "Clock1t server" window open - closing them takes the site offline.
echo The address changes every time you run this file.
echo.
"%CF%" tunnel --url http://127.0.0.1:3000
pause
exit /b 0

:find_cloudflared
set "CF="
if exist "%~dp0cloudflared.exe" set "CF=%~dp0cloudflared.exe"
if not defined CF if exist "%ProgramFiles(x86)%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not defined CF if exist "%ProgramFiles%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles%\cloudflared\cloudflared.exe"
if not defined CF if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe" set "CF=%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe"
if not defined CF for /f "delims=" %%I in ('where cloudflared 2^>nul') do if not defined CF set "CF=%%I"
exit /b 0
