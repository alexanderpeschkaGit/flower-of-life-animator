@echo off
cd /d "%~dp0"
title Flower of Life Relay - Phase 1.2 lokal TEST (offline, Schwarz/Alpha0)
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
echo OFFLINE-Variante ohne Internet und ohne Handy:
echo Steuerung lokal statt von der /remote/-Adresse (1.1 ohne Buttons)
echo (nur mitgelieferte Presets), kein LAN offen.
echo Altes Relay-Fenster und alten SpoutBrowser vorher schliessen.
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe -mode desktop -local-control
echo.
echo Relay beendet.
pause
