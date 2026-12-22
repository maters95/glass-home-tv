@echo off
REM Glass Home TV - Shell Relay Server auto-start
REM To auto-start: Task Scheduler > Create Task > Trigger: At log on > Action: Start this bat
REM Or: shell:startup folder > shortcut to this bat
SET RELAY_DIR=%~dp0
cd /d "%RELAY_DIR%"

REM Check if already running on port 18080
netstat -ano | findstr ":18080 " | findstr "LISTENING" >nul
if %ERRORLEVEL%==0 (
    echo Shell relay already running
    exit /b 0
)

REM Start relay server (pythonw = no console window)
set "PYW=C:\Users\ZakMasters\AppData\Local\Programs\Python\Python313\pythonw.exe"
if exist "%PYW%" (
    start "Shell Relay" /min "%PYW%" shell_server.py
) else (
    start "Shell Relay" /min pythonw shell_server.py
)
echo Shell relay started on port 18080
