#!/bin/sh
# Baut flower-relay.exe (Windows x64, eine Datei, keine Installation).
# Voraussetzung: Go auf dem Bau-Rechner (nicht auf Alexanders PC).
# Die App wird aus ../index.html eingebettet (app/index.html),
# damit Handy-Seite und Desktop-Steuerung dieselbe Version sind.
# GO kann auf ein bestimmtes go-Binary zeigen, z. B.
# GO=~/workspace/flower-remote-phase0/toolchain/go/bin/go ./build-windows.sh
set -eu
cd "$(dirname "$0")"
GO="${GO:-go}"
cp ../index.html app/index.html
"$GO" vet ./...
GOOS=windows GOARCH=amd64 "$GO" vet ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "$GO" build -trimpath -ldflags "-s -w" -o flower-relay.exe .
echo "OK: flower-relay.exe"
ls -la flower-relay.exe
