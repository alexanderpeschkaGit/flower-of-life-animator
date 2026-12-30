@echo off
cd /d "%~dp0"
title Flower of Life Relay - Phase 1 (/remote/, nach Veroeffentlichung)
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
echo Wie start-flower-phase1.bat, aber Desktop-Steuerung von
echo der /remote/-Adresse (eigene Presets ohne Import). Erst
echo benutzen, wenn Phase 1 dort veroeffentlicht ist, sonst
echo fehlen Handy-Panel und Spiegelung (Versionswarnung).
echo Handy verbinden: QR-Code in Panel 11 scannen.
echo Windows-Firewall kann fragen: nur "Privates Netzwerk"
echo erlauben, nicht "Oeffentliches Netzwerk".
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe -lan -mode desktop
echo.
echo Relay beendet.
pause
