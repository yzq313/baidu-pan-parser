@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   百度网盘解析站 - 启动中
echo   ----------------------------------------
echo   地址: http://localhost:3000
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo   [错误] 未检测到 Node.js，请先安装 Node.js 18+
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo   首次运行，正在安装依赖...
  call npm install
)
start "" http://localhost:3000
call npm start
pause
