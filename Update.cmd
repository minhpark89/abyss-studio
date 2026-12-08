@echo off
setlocal
python -X utf8 "%~dp0update_app.py"
set "result=%errorlevel%"
pause
exit /b %result%
