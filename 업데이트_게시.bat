@echo off
chcp 65001 > nul
cd /d "%~dp0"
echo 최신 자료로 공개 사이트를 갱신합니다...
node build.mjs || goto :fail
git add -A || goto :fail
git commit -m "데이터 갱신" || goto :fail
git push || goto :fail
echo 완료. 1~2분 뒤 공개 주소에 반영됩니다.
pause
exit /b 0
:fail
echo 실패했습니다. 위 메시지를 확인하세요.
pause
exit /b 1
