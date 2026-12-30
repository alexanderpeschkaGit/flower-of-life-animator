@echo off
cd /d "%~dp0"
title Flower of Life Relay - FPS-Optimierung Test 4 (Desktop + Handy)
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
echo TEST 3: Uebergang global (ein Regler oben, Handy ueber
echo den Presets) + Wuerfel-0, inkl. Test-2-Fixes (Preset-
echo Klick, Alles schliessen, SpoutBrowser-Button, Watchdog).
echo Relay startet Output (SpoutBrowser 1280x800), oeffnet die
echo Desktop-Steuerung LOKAL aus dem Relay und macht das Handy im
echo WLAN erreichbar. NICHT die /remote/-Adresse benutzen:
echo dort fehlen die Test-3-Fixes.
echo Anleitung: TESTANLEITUNG-FPS-OPTIMIERUNG-TEST4.txt
echo Handy verbinden: QR-Code in Panel 11 der Steuerung scannen
echo oder Code und Adresse aus diesem Fenster benutzen.
echo Windows-Firewall kann fragen: nur "Privates Netzwerk"
echo erlauben, nicht "Oeffentliches Netzwerk".
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo Bei "Alles schliessen" geht auch dieses Fenster zu.
echo.
flower-relay.exe -lan -mode desktop -local-control
if errorlevel 1 (
  echo.
  echo Relay mit Fehler beendet - Meldung oben lesen.
  pause
)
