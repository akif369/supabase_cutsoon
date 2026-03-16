@echo off
cd /d %~dp0\..
if exist api-dev.log del /f /q api-dev.log
start "cutsoon-api-dev" /b cmd /c "npx supabase functions serve api --no-verify-jwt > api-dev.log 2>&1"
