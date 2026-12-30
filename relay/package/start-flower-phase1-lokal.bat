@echo off
cd /d "%~dp0"
title Flower of Life Relay - FPS-Optimierung Test 4 (offline)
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
echo Steuerung lokal aus dem Relay (Test-3-Fixes enthalten),
echo nur mitgelieferte Presets, kein LAN offen.
echo Altes Relay-Fenster und alten SpoutBrowser vorher schliessen.
echo Anleitung: TESTANLEITUNG-FPS-OPTIMIERUNG-TEST4.txt
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo Bei "Alles schliessen" geht auch dieses Fenster zu.
echo.
flower-relay.exe -mode desktop -local-control
if errorlevel 1 (
  echo.
  echo Relay mit Fehler beendet - Meldung oben lesen.
  pause
)
