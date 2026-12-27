@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 동작구 -^> 용산구 3D 시뮬레이터 실행 중...

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:5173/' -UseBasicParsing -TimeoutSec 2; exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
    echo 이미 서버가 실행 중입니다. 브라우저를 엽니다.
    start "" "http://127.0.0.1:5173/"
    exit /b 0
)

start "" cmd /c "timeout /t 2 /nobreak >nul & start \"\" \"http://127.0.0.1:5173/\""
npm run dev
pause
