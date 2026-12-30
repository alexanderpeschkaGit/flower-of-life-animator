@echo off
cd /d "%~dp0"
title Flower of Life Relay - Phase 0
if not exist "flower-relay.exe" (
  echo flower-relay.exe fehlt in diesem Ordner.
  pause
  exit /b 1
)
if not exist "SpoutBrowser.exe" (
  echo SpoutBrowser.exe fehlt in diesem Ordner.
  echo Bitte flower-relay.exe und diese Startdatei in den
  echo SpoutBrowser-Ordner kopieren.
  pause
  exit /b 1
)
echo Altes Relay-Fenster und alten SpoutBrowser vorher schliessen.
echo Relay startet Output (SpoutBrowser 1280x800) und oeffnet die
echo Steuerung automatisch von der /remote/-Adresse (eigene Presets).
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe
echo.
echo Relay beendet.
pause
