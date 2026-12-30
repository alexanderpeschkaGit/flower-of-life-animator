@echo off
cd /d "%~dp0"
title Flower of Life Relay - Phase 0 (lokale Steuerung)
if not exist "flower-relay.exe" (
  echo flower-relay.exe fehlt in diesem Ordner.
  pause
  exit /b 1
)
if not exist "SpoutBrowser.exe" (
  echo SpoutBrowser.exe fehlt in diesem Ordner.
  pause
  exit /b 1
)
echo NOTFALL-Variante: Steuerung lokal statt von der
echo /remote/-Veroeffentlichungsadresse (nur mitgelieferte Presets).
echo Altes Relay-Fenster und alten SpoutBrowser vorher schliessen.
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe --local-control
echo.
echo Relay beendet.
pause
