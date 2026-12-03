@echo off
rem ───────────────────────────────────────────────────────────────
rem  PixelAir 一鍵啟動（Windows）：雙擊這個檔案就好，不用開終端機打指令。
rem
rem  做的事：用 Git Bash 執行 start.sh --open
rem    → 開生成服務與互動伺服器 → 就緒後自動打開大螢幕與主辦端（本機免密鑰）
rem  關掉這個黑色視窗 = 關掉整個系統。
rem
rem  第一次在一台電腦上使用前，請技術人員先照 docs/主持人操作手冊.md 的「事前準備」做一次。
rem ───────────────────────────────────────────────────────────────
chcp 65001 >nul
cd /d "%~dp0"
title PixelAir - 關閉這個視窗就會關掉系統

set "GITBASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%GITBASH%" set "GITBASH=%ProgramFiles(x86)%\Git\bin\bash.exe"
if not exist "%GITBASH%" set "GITBASH=%LocalAppData%\Programs\Git\bin\bash.exe"
if not exist "%GITBASH%" (
  echo.
  echo  找不到 Git Bash。請請技術人員安裝 Git for Windows：https://git-scm.com/download/win
  echo.
  pause
  exit /b 1
)

"%GITBASH%" start.sh --open

echo.
echo  PixelAir 已經停止。要再開一次，請重新雙擊「啟動 PixelAir」。
pause
