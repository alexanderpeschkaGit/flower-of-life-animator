#!/bin/sh
# Baut flower-relay.exe (Windows x64, eine Datei, keine Installation).
# Voraussetzung: Go auf dem Bau-Rechner (nicht auf Alexanders PC).
set -eu
cd "$(dirname "$0")"
cp ../index.html app/index.html
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o flower-relay.exe .
echo "OK: flower-relay.exe"
