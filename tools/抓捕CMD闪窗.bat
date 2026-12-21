@echo off
chcp 65001 >nul
setlocal

rem ====================================================================
rem CMD 闪窗抓捕工具（监听 WinSta0\Default 主桌面所有控制台闪窗）
rem 抓到后会立刻把精确时间戳 + PID + 父进程链 + 命令行写入 logs\cmd-flash.log
rem ====================================================================

set "TOOLS_DIR=%~dp0"
if "%TOOLS_DIR:~-1%"=="\" set "TOOLS_DIR=%TOOLS_DIR:~0,-1%"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TOOLS_DIR%\catch-cmd-flash.ps1" %*
pause
