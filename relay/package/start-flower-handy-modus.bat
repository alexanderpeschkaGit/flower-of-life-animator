@echo off
cd /d "%~dp0"
title Flower of Life Relay - FPS-Optimierung Test 4 Handy-Modus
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
echo HANDY-MODUS: nur Relay + Output, kein Chrome-Fenster.
echo Gesteuert wird nur mit dem Handy. Preset-Namen und
echo Schloss kommen aus dem Zwischenspeicher des Relays
echo (letzter Stand der Desktop-Steuerung).
echo Audio-Pegel und Preset-Speichern brauchen den Desktop
echo und sind in diesem Modus nicht verfuegbar.
echo Altes Relay-Fenster und alten SpoutBrowser vorher schliessen.
echo Handy verbinden: Code und Adresse stehen gleich in
echo diesem Fenster. Ein vertrautes Handy verbindet sich
echo automatisch wieder.
echo Windows-Firewall kann fragen: nur "Privates Netzwerk"
echo erlauben, nicht "Oeffentliches Netzwerk".
echo Anleitung: TESTANLEITUNG-FPS-OPTIMIERUNG-TEST4.txt
echo Dieses Fenster ist das Statusfenster - offen lassen.
echo.
flower-relay.exe -lan -mode handy
if errorlevel 1 (
  echo.
  echo Relay mit Fehler beendet - Meldung oben lesen.
  pause
)
