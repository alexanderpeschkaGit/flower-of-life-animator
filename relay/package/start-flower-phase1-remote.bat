@echo off
cd /d "%~dp0"
title NICHT FUER PHASE-1.2-TEST - /remote/ ist Phase 1.1 ohne Schwarz/Alpha0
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
echo ACHTUNG: /remote/ ist Phase 1.1 OHNE die neuen
echo Schwarz/Alpha0-Buttons. Fuer den Phase-1.2-Test
echo start-flower-phase1.bat (lokal) benutzen.
echo Diese Datei erst wieder nach Veroeffentlichung von 1.2.
echo Handy verbinden: QR-Code in Panel 11 scannen.
echo Windows-Firewall kann fragen: nur "Privates Netzwerk"
echo erlauben, nicht "Oeffentliches Netzwerk".
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe -lan -mode desktop
echo.
echo Relay beendet.
pause
