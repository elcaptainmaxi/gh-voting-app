@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js no esta instalado. Descargalo desde https://nodejs.org ^(version LTS^) y volve a intentar.
  pause
  exit /b 1
)
node scripts\tiktok-counter-local.mjs --open
pause
