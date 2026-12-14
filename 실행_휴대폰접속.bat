@echo off
chcp 65001 > nul
cd /d "%~dp0"
start "" /min cmd /c "timeout /t 2 > nul & start http://localhost:5180"
node server.mjs --phone
pause
