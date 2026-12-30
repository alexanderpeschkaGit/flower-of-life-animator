@echo off
cd /d "%~dp0"
title Flower of Life Relay - Phase 1 (Desktop + Handy)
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
echo Relay startet Output (SpoutBrowser 1280x800), oeffnet die
echo NEUE Desktop-Steuerung lokal aus dem Relay (Phase 1 ist noch
echo nicht auf /remote/ veroeffentlicht) und macht das Handy im
echo WLAN erreichbar. Eigene Presets: siehe TESTANLEITUNG-PHASE1.txt
echo (Bundle-Import, einmalig).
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
