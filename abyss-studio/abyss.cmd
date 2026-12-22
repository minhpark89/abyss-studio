@echo off
setlocal
node "%~dp0scripts\abyss-cli.mjs" %*
exit /b %ERRORLEVEL%
