@echo off
cd /d %~dp0\..
if exist reminders-dev.log del /f /q reminders-dev.log
start "cutsoon-reminders-dev" /b cmd /c "npx supabase functions serve send-booking-reminders --no-verify-jwt > reminders-dev.log 2>&1"
