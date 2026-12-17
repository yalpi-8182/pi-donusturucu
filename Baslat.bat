@echo off
chcp 65001 >nul
title Pi Donusturucu PRO STUDYO 2.0 - Video ve Ses Kurgu Merkezi
cd /d "%~dp0"
echo.
echo  ==============================================================
echo    Pi Donusturucu PRO STUDYO 2.0 Baslatiliyor...
echo    Tarayiciniz birazdan otomatik olarak acilacaktir.
echo  ==============================================================
echo.
start "" "http://localhost:3840"
node server.js
pause
