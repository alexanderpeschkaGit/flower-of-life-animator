@echo off
cd /d "%~dp0"
title Flower of Life Relay - Phase 1.2 lokal TEST (Desktop + Handy, Schwarz/Alpha0)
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
echo PHASE 1.2 LOKALER TEST (Buttons Schwarz + Alpha0 oben).
echo Relay startet Output (SpoutBrowser 1280x800), oeffnet die
echo Desktop-Steuerung LOKAL aus dem Relay und macht das Handy im
echo WLAN erreichbar. NICHT die /remote/-Adresse benutzen:
echo dort bleibt Phase 1.1 ohne die neuen Buttons.
echo Anleitung: TESTANLEITUNG-PHASE12.txt
echo Handy verbinden: QR-Code in Panel 11 der Steuerung scannen
echo oder Code und Adresse aus diesem Fenster benutzen.
echo Windows-Firewall kann fragen: nur "Privates Netzwerk"
echo erlauben, nicht "Oeffentliches Netzwerk".
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe -lan -mode desktop -local-control
echo.
echo Relay beendet.
pause
