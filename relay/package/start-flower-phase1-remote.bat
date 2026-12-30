@echo off
cd /d "%~dp0"
title NICHT FUER TEST 3 - /remote/ hat die Test-3-Fixes nicht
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
echo ACHTUNG: Steuerung von der /remote/-Adresse hat die
echo Test-3-Fixes NICHT (Uebergang global, Wuerfel-0).
echo Fuer den Test-3-Test start-flower-phase1.bat (lokal)
echo benutzen. Diese Datei erst wieder nach Veroeffentlichung.
echo Handy verbinden: QR-Code in Panel 11 scannen.
echo Windows-Firewall kann fragen: nur "Privates Netzwerk"
echo erlauben, nicht "Oeffentliches Netzwerk".
echo Anleitung: TESTANLEITUNG-FPS-OPTIMIERUNG-TEST4.txt
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe -lan -mode desktop
if errorlevel 1 (
  echo.
  echo Relay mit Fehler beendet - Meldung oben lesen.
  pause
)
