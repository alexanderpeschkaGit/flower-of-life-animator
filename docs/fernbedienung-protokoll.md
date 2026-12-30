# Flower of Life – Fernbedienungs-Protokoll (Phase 0)

Stand: 2026-12-30, Branch `remote-fernbedienung`. Noch nichts davon
ist auf `main`/GitHub Pages veröffentlicht.

## Rollen und Wahrheit

- **Output** (SpoutBrowser, exakt 1280×800, wird nicht bedient) ist
  der einzige Renderer und die einzige Live-Wahrheit: aktives
  Preset, Aufbau/Abbau, AutoPlay, Parameter, Herkunft der letzten
  Änderung und „geändert, nicht gespeichert“ meldet der Output.
- **Desktop-Steuerung** (normales Chrome-Fenster, Panel 11) ist in
  Phase 0/1 Master für Preset-Bibliothek und Audio: Sie analysiert
  den PC-Eingang und sendet nur Pegel. Der Output öffnet nie ein
  Mikrofon (genau ein Audio-Besitzer).
- **Handy** kommt in Phase 1 als zweite Steuerung dazu, ohne
  Protokoll-Umbau. Desktop und Handy dürfen beide senden, der
  letzte Befehl gewinnt, der Zustand geht an beide.
- **Relay** (kleine EXE auf dem Windows-PC) routet nur. Es
  interpretiert die Szene nicht, stempelt aber die Herkunft aus
  der registrierten Verbindung (nicht aus dem Payload) und zeigt
  verbundene Clients im Statusfenster.

## Transport

Phase 0: WebSocket `ws://127.0.0.1:8765/ws?role=desktop|output|phone`.
Das Relay bindet nur `127.0.0.1` (kein LAN, keine
Firewall-Freigabe). `--lan` plus Token ist für Phase 1 vorbereitet
(QR-Sitzungstoken, vertrautes Handy optional).

Später kommt eine OSC/UDP-Bridge dazu; dafür sind alle Befehle
schon OSC-kompatibel adressiert (siehe Tabelle). Der
BroadcastChannel/postMessage-Weg zwischen zwei Fenstern desselben
Browsers bleibt als Fallback bestehen; Nachrichten-IDs verhindern
Doppelzustellung, wenn beide Wege tragen.

## Envelope (JSON über WebSocket)

```json
{
  "fol": 1, "v": 1,
  "kind": "cmd",
  "address": "/fol/preset/loadSlot",
  "args": [3],
  "cmd": { "type": "preset.loadSlot", "slot": 3 },
  "from": "desktop", "id": "desktop-…", "mid": "desktop-…:42",
  "origin": { "role": "desktop", "id": "desktop-…", "label": "Desktop" },
  "relaySeq": 123, "relayTs": 1767000000000
}
```

`origin`, `relaySeq`, `relayTs` und `address` setzt/überschreibt
das Relay. `kind`/`cmd` sind das bisherige interne Schema der App
(`FOL_CMD`, Output-Modul), damit Vollversion, schlanke Standalone
und Output/Fernbedienung denselben Kern benutzen.

## Adressen

| Adresse | Bedeutung | Richtung |
| --- | --- | --- |
| `/fol/hello` | Verbindung/Hallo mit Status | beide |
| `/fol/ping` | Heartbeat (500 ms) | Steuerung → Output |
| `/fol/bye` | Trennung | beide |
| `/fol/preset/transition` | Preset-Übergang mit Zieldaten | Steuerung → Output |
| `/fol/preset/step` | Preset weiter/zurück (Pfeilbuttons) |
| `/fol/preset/loadSlot` | Slot 1–10 laden | Steuerung → Output |
| `/fol/preset/bundle` | Preset-Bibliothek als JSON (nur Arbeitsspeicher im Output) | Desktop → Output |
| `/fol/preset/saveRequest` | Phase 2: Handy bittet Desktop zu speichern (vorbereitet, noch nicht gebaut) | Handy → Desktop |
| `/fol/preset/saveResult` | Phase 2: Desktop bestätigt Speichern (vorbereitet) | Desktop → Steuerungen |
| `/fol/build` | Aufbau `1` / Abbau `0` | Steuerung → Output |
| `/fol/reset` | Reset auf Startwerte | Steuerung → Output |
| `/fol/autobuild/execute` | Auto-Aufbau-Sequenz | Steuerung → Output |
| `/fol/autoplay/start`, `/fol/autoplay/pause`, `/fol/autoplay/resume`, `/fol/autoplay/stop`, `/fol/autoplay/toggle` | AutoPlay | Steuerung → Output |
| `/fol/param/batch` | kontinuierliche Parameter (löst nie einen Übergang neu aus) | Steuerung → Output |
| `/fol/state/apply` | Zustand direkt anwenden (Undo/Automation) | Steuerung → Output |
| `/fol/state/snapshot` | voller Zustand + Bundle + Output-Konfiguration | Desktop → Output |
| `/fol/state/status` | Output-Status (Preset, Aufbau, AutoPlay, fps, Herkunft, geändert) | Output → Steuerungen |
| `/fol/state/request` | Steuerung fordert echten Output-Zustand an (Reconnect) | Steuerung → Output |
| `/fol/state/report` | Output meldet echten Zustand nach eigenem Wechsel | Output → Steuerungen |
| `/fol/remotePreset/apply` | Fernbedienungs-Preset (alle Einstellungen) weich laden | Steuerung → Output |
| `/fol/pause/toggle` | Pause umschalten (pausiert auch AutoPlay) | Steuerung → Output |
| `/fol/speedLock/set`, `/fol/speedLock/reset` | Tempo-Sperre Geschwindigkeit + Radiowellen-Tempo: `set` Args `[locked]`, `reset` = Steuerungs-Start 50/50 + gesperrt | Steuerung → Output |
Diskrete Kommandos der Steuerung tragen zusätzlich `transition {type, altNext, flyPattern, staggerPct, staggerOrder, staggerReverse, length}`, `autoBuild {enabled, mode, leadPct}`, `dwellSec` und `speedLock {locked}`: Der Output wendet sie vor dem Start an, damit jeder Übergang (Preset/Pfeil/Aufbau/Abbau/AutoPlay/Würfel/Reset) mit der aktuell eingestellten globalen Übergangszeit/Art läuft, auch wenn der 50-ms-Parameter-Batch noch unterwegs ist.

| `/fol/output/preview` | Vorschau an/aus, `cmd {on, full}` / Args `[on, full]` (`full=0` klein 384×240 ca. alle 700 ms, `full=1` Vollauflösung = echte Output-Auflösung, Standard 1280×800, ca. alle 1000 ms) | Steuerung → Output |
| `/fol/output/previewFrame` | Vorschau-Bild `kind:"preview"` (JPEG-Data-URL, `full`, `w`, `h`, Preset, Sender-Viewport; droppable, Steuerung zeigt es bühnenfüllend) | Output → Steuerungen |
| `/fol/output/config` | Auflösung/Darstellung (1280×800, Schwarz/Add oder Alpha) | Desktop → Output |
| `/fol/audio/levels` | Bass/Mid/High/Transient, nur Pegel | Desktop → Output |
| `/fol/trigger` | Radio-/Kick-Trigger | Steuerung → Output |
| `/fol/surprise` | Überrasch mich | Steuerung → Output |
| `/fol/transition/length`, `/fol/transition/type`, `/fol/transition/stagger` | Übergangseinstellungen | Steuerung → Output |
| `/fol/relay/hello`, `/fol/relay/peerJoined`, `/fol/relay/peerGone` | Relay-Ereignisse mit Clientliste | Relay → Steuerungen |

## Verbindungs- und Reconnect-Regeln

1. **Frischer Output** (noch nie gesteuert, kein Live-Zustand):
   Die erste Desktop-Steuerung sendet Snapshot + Bundle +
   Konfiguration. Der Output übernimmt mit Übergang.
2. **Laufender Output** (schon gesteuert, AutoPlay-Fallback oder
   Parameter geändert): Eine (wieder)verbindende Steuerung
   **pusht nie ihren alten Stand**. Sie fordert den Zustand an,
   spiegelt Preset/Parameter/Aufbau/AutoPlay/Herkunft/geändert
   aus dem Output und sendet danach nur noch neue Befehle. Die
   Preset-Bibliothek (Bundle) darf der Desktop-Master danach
   aktualisieren; das ändert die laufende Szene nicht.
3. **Steuerung fällt weg:** Der Output hält den letzten Stand.
   Phase 0 (Desktop): nach ~3 s ohne Heartbeat AutoPlay mit den
   empfangenen Presets (bestehendes Verhalten). Phase 1 (Handy):
   30 s Karenz mit sichtbarem Countdown am Desktop, jeder
   Desktop-Befehl bricht den AutoPlay-Übergang ab, Handy-Rückkehr
   übernimmt den aktuellen Zustand ohne Reset.
4. **Output fällt weg:** Steuerung zeigt „nicht verbunden“ und
   rendert wieder selbst (bestehendes Verhalten), Relay meldet
   `peerGone`.

## Herkunft und „geändert, nicht gespeichert“

Der Output führt `live: { hasLive, stateVersion, lastOrigin,
lastAddress, lastChangeAt, dirty }` und meldet es in jedem
Status/Report. `dirty` wird durch Szenen-Parameter
(`cw.*`, `st.*`, `layers.*`, `audioFx.*`, Farbkorrekturen, Modus),
`state.apply` und Überrasch-mich gesetzt und durch einen
Preset-Wechsel (Übergang/Slot/AutoPlay-Wechsel) gelöscht.
Aufbau/Abbau, AutoPlay und Übergangseinstellungen ändern die
Herkunft, machen aber kein Preset „ungespeichert“. Speichern aus
der Fernbedienung ist Phase 2 (Desktop führt aus, Überschreiben
nur mit Bestätigung am Handy); in Phase 0 wird nichts gespeichert.

## Origin- und Storage-Regeln (Preset-Sicherheit)

- Die Preset-Bibliothek liegt im Browser-Storage der bisherigen
  Origin (GitHub Pages). Eine andere Origin (Relay `127.0.0.1`,
  CDN, Datei) sieht diese Presets **nicht**; dort gelten nur die
  mitgelieferten Bundle-Presets plus das, was dort importiert/
  gespeichert wird. Das ist kein Verlust: Die Pages-Presets
  bleiben unangetastet.
- Phase-0-Testpaket: Das Relay serviert die Branch-Version lokal,
  damit vor dem Merge nichts veröffentlicht werden muss. Wer seine
  aktuellen lokalen Presets im Test braucht, exportiert einmal auf
  der Pages-Steuerung ein Preset-Bundle („Meine Presets“ →
  „Preset-Bundle exportieren“) und importiert es in der
  Relay-Steuerung (Expertenbereich → JSON importieren). Das
  schreibt nur in die `127.0.0.1`-Origin.
- Zielzustand nach Merge/Freigabe: Desktop-Steuerung wieder auf
  der Pages-Origin (`?steuerung=1&relay=1`), Output in
  SpoutBrowser ebenfalls von Pages (`?output=1&relay=1&…`), beide
  sprechen per WebSocket mit `ws://127.0.0.1:8765`. Ob Chrome/CEF
  die Verbindung von HTTPS zu `ws://127.0.0.1` auf dem Ziel-PC
  zulässt, ist ein eigener PC-Prüfpunkt.
- Der Output schreibt **nie** Storage: `lsGet`/`lsSet` sind dort
  reiner Arbeitsspeicher, Presets kommen als JSON-Nachricht.
- Öffentliche Ansicht ohne `?steuerung=1`/`?output=1` lädt keinen
  Output-/Remote-Code und zeigt kein Panel 11. `?relay=1` allein
  schaltet auf der öffentlichen Route nichts frei.

## Schlanke Standalone (Architektur-Regel)

Ein gemeinsamer Kern (State/Parameter/Übergänge/Commands), drei
Oberflächen: Vollversion (Desktop/Handy), schlanke Standalone
(`?slim=1`: Presets 1–10, Aufbau/Abbau, AutoPlay, Audio,
Vollbild, wenige Live-Regler Tempo/Übergangszeit/Zoom/
Audio-Stärke, Preset-Speichern; kein Editor/Export, kein Relay
nötig, auch als einzelne HTML-Datei offline) und
Output/Fernbedienung. Kein divergierender Code-Fork.
