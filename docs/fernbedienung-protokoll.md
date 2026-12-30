# Flower of Life – Fernbedienungs-Protokoll (Phase 1.1)

Stand: 2026-12-30, Phase 1.1 (Desktop + Handy + Relay 1.1).
Phase 1 ist auf Branch `remote-fernbedienung` und als
`/remote/` veröffentlicht; Phase 1.1 wird vom Haupt-Agenten
veröffentlicht (Paket enthält App + Relay passend).

## Rollen und Wahrheit

- **Output** (SpoutBrowser, exakt 1280×800, wird nicht bedient) ist
  der einzige Renderer und die einzige Live-Wahrheit: aktives
  Preset, Aufbau/Abbau, AutoPlay, Parameter, Herkunft der letzten
  Änderung und „geändert, nicht gespeichert“ meldet der Output.
- **Desktop-Steuerung** (normales Chrome-Fenster, Panel 11) ist
  Master für Preset-Bibliothek und Audio: Sie analysiert
  den PC-Eingang und sendet nur Pegel. Der Output öffnet nie ein
  Mikrofon (genau ein Audio-Besitzer).
- **Handy** ist die zweite Steuerung: rendert keine Bühne,
  schreibt keine Presets und keinen letzten Stand (einzige
  Ausnahme: Vertrauens-Token, s. u.). Desktop und Handy dürfen
  beide senden, der letzte Befehl gewinnt, der Zustand geht an
  beide. Live-Steuerung geht auch ohne Desktop (Handy-Modus:
  Relay + Output, Preset-Namen/Fernbedienungs-Presets/Schloss
  aus dem Relay-Zwischenspeicher); Audio-Pegel und Speichern
  brauchen weiter den Desktop.
- **Relay** (kleine EXE auf dem Windows-PC) routet nur. Es
  interpretiert die Szene nicht, stempelt aber die Herkunft aus
  der registrierten Verbindung (nicht aus dem Payload), vergibt
  eine global monoton steigende Sequenznummer und zeigt
  verbundene Clients im Statusfenster.

## Transport, Modi, Flags

WebSocket `ws://<host>:8765/ws?role=desktop|output|phone&id=…&label=…`,
Handy zusätzlich `&token=…` oder `&code=…` oder `&trust=…`.

Relay-Flags (einfache und doppelte Striche gehen beide):

| Flag | Bedeutung |
| --- | --- |
| `-port 8765` | Port |
| `-lan` | bindet `0.0.0.0` statt nur `127.0.0.1` (Handy im WLAN/Hotspot) |
| `-mode desktop` | Output + Chrome-Steuerung starten (Standard) |
| `-mode handy` | nur Output starten, kein Chrome; Code/IPs im Statusfenster |
| `-mode none` | nur Relay, nichts starten (Tests) |
| `-no-launch` | wie `-mode none` (Kompatibilität Browser-Probe) |
| `-state-dir <ordner>` | Zwischenspeicher/Vertrauen dort ablegen (Standard: Ordner der EXE) |
| `-token` / `-code` | Sitzungs-Token/Code fest vorgeben (nur Test/Override) |
| `-local-control` | Steuerung lokal öffnen statt von der `/remote/`-Adresse |
| `-presentation alpha\|black` | Output-Darstellung |
| `-app-file <index.html>` | App von Platte statt eingebettet (Entwicklung/Tests) |
| `-spoutbrowser`, `-chrome` | Pfade zu den Programmen |

Startdateien (`relay/package/`): `start-flower-phase1.bat`
(LAN, Desktop+Handy), `start-flower-phase1-lokal.bat` (offline,
lokale Steuerung, kein LAN), `start-flower-handy-modus.bat`
(LAN, nur Relay+Output, kein Chrome).

Später kommt eine OSC/UDP-Bridge dazu; dafür sind alle Befehle
schon OSC-kompatibel adressiert (siehe Tabelle). Der
BroadcastChannel/postMessage-Weg zwischen zwei Fenstern desselben
Browsers bleibt als Fallback bestehen; Nachrichten-IDs verhindern
Doppelzustellung, wenn beide Wege tragen.

## Zugang und Pairing

- **Rollenbindung:** `desktop` und `output` werden nur von
  Loopback (`127.0.0.1`/`::1`) akzeptiert, sonst 403. Ein Gerät
  im WLAN kann sich nicht als Desktop/Output ausgeben.
  Falsche Rolle: 400.
- **Handy im LAN-Modus** braucht eines von: Sitzungs-Token
  (`token=`), 6-stelliger Code (`code=`) oder vertrautes
  Geräte-Token (`trust=`). Token (24 Byte Zufall) und Code
  werden pro Relay-Start neu erzeugt. Ohne `-lan` ist das Relay
  nur lokal erreichbar; ein lokales Handy braucht dann nichts
  (Tests/Entwicklung).
- **Pairing-Info nur an Desktop:** `relay.hello` an die
  Desktop-Rolle enthält `pairing: {code, token, lan: [{ip, url,
  iface}], enabled}` mit `url = http://IP:port/?handy=1&token=…`.
  Panel 11 zeigt daraus nur QR-Code(s) + Adresse (keine
  Code-Anzeige; Alexander 2026-12-30: QR ist der Weg).
  Der 6-stellige Code bleibt technisch gültig als
  Notfallweg: Er steht nur im Relay-Fenster (Handy-Modus
  ohne Desktop) und wird in der Handy-Karte „Mit dem
  Relay verbinden“ eingegeben, die nur bei Code-Bedarf
  offen ist und bei Verbindung verschwindet; ein Code in
  der Adresse (`?code=`) wird automatisch eingetragen.
  Token/Code gehen nie an
  Handy oder Output. LAN-Kandidaten sind private IPv4s
  (10/8, 172.16/12, 192.168/16), virtuelle Adapter
  (vEthernet/Hyper-V/VMware/VirtualBox/Tailscale/WSL/Docker)
  gefiltert, PC-Hotspot `192.168.137.1` bleibt; wahrscheinlichste
  zuerst, alle wählbar statt geraten.
- **Vertrautes Gerät (dauerhaft bis Widerruf):** Das Handy sendet
  `kind:"relay.cmd"`, `cmd.type:"trust.request"`; das Relay
  erzeugt ein Geräte-Token, speichert nur dessen SHA-256-Hash
  (`flower-relay-trust.json`, max. 32, älteste fallen raus) und
  antwortet nur diesem Handy mit `kind:"relay.trust"`
  `{deviceToken, trusted:true}`. Danach verbindet sich das Handy
  per `trust=` ohne neuen Code. Achtung: Wer Token/Code hat,
  kann ein Gerät vertraut machen; Widerruf ist der Ausweg.
- **Relay-Befehle vom Desktop** (`kind:"relay.cmd"`, nur
  Loopback-Desktop): `pairing.regen` (neues Token/Code, altes
  sofort ungültig; verbundene Handys bleiben, Vertrauen bleibt),
  `trust.revokeAll` (alle Hashes löschen **und** alle Handys
  sofort trennen, sonst bliebe ein widerrufenes Gerät bis zur
  nächsten Trennung steuerfähig), `phone.disconnectAll`.
  Antworten: `relay.pairing` bzw. `relay.trust` mit aktuellem
  Stand, nur an den Desktop.
- **Auth-Drosselung:** 10 fehlgeschlagene Handy-Auth-Versuche
  pro IP sperren die Handy-Auth dieser IP für 60 s (auch
  Loopback; Desktop/Output sind nicht betroffen).

## Bedienung Phase 1.1 (UI, kein Protokollwechsel)

- **Desktop:** Handy-Status immer oben in der Steuerung
  („📱 Handy aktiv · zuletzt: …“ / „nicht verbunden“), nur
  Steuerungs-Ansicht. Vorschau/Vollauflösung-Buttons direkt
  sichtbar in Panel 11 über der Diagnose; Diagnose
  einklappen/deaktivieren stoppt eine laufende Vorschau
  nicht mehr (nur der Vorschau-Button selbst).
- **Handy-Hauptstatus = Gesamtzustand:** grün „Verbunden“
  nur bei Relay UND Output; gelb „Relay verbunden · Output
  weg“ bei Relay ohne Output; rot bei Relay weg/Reconnect.
  „Desktop weg“ bleibt eigener Hinweis (Handy-Modus).
- **Handy-Vorschau-Fenster:** fest im Startbildschirm
  (16:10), Toggle direkt am Fenster. Aus = Platzhalter,
  keine `output.preview`-Frames (Batterie); ein = Frames
  nur an dieses Handy; Seite versteckt pausiert das Abo.
  Wischen auf dem Fenster (rechts nächstes, links
  vorheriges Preset) geht immer, auch bei Vorschau aus,
  ohne dass das Interface slidet (`touch-action:none`).
  Wischen geht außerdem auf Statuszeile/Kartenflächen,
  nicht auf Buttons/Reglern/Eingaben/Preset-Raster.
- **Handy-„Mehr“:** jede Gruppe einklappbar, nur
  Tempo-Sperre anfangs offen; „Bild“ einmal;
  Overlay-Deckkraft (Kalibrier-Referenz, nur Desktop)
  ist im Handy ausgeblendet, Kern-Definition unverändert.
- **Würfel AO (alle Oberflächen):** kein
  Radiowellen-Burst/Kick mehr, Radiowellen-Tempo wird
  nur 30–100 gewürfelt; Tempo-Sperre unverändert.

## HTTP-Routen

- `/` und `/index.html`: eingebettete App (bzw. `-app-file`).
  Aus dem LAN nur die Handy-Seite: Nicht-Loopback mit
  `output=1`, `steuerung=1` oder `control=1` bekommt 403.
- `/status`, `/api/status`, `/healthz`: nur Loopback, sonst 403.
- `/ws`: wie oben. Alles andere 404, keine Directory-Listings.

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

`origin`, `relaySeq`, `relayTs`, `address`, `from` und `id`
setzt/überschreibt das Relay aus der Verbindung, nie aus dem
Payload (kein Herkunfts-Spoofing). `relaySeq` steigt global
monoton über alle gerouteten Nachrichten und Relay-Ereignisse.
`kind`/`cmd` sind das interne Schema der App (`FOL_CMD`,
Output-Modul), damit Vollversion, schlanke Standalone und
Output/Fernbedienung denselben Kern benutzen.

**Echo-/Sequenz-Regeln für Clients:** Das Relay sendet nie an
den Sender zurück. Gespiegelte Befehle der anderen Steuerung
tragen `origin.role` des Senders; eigene Echos gibt es nicht,
veraltete Pakete erkennt man an `relaySeq` (kleiner/gleich
zuletzt gesehen = verwerfen, außer Status/Vorschau/Audio, die
sich selbst überholen dürfen). `mid` bleibt die ID des Senders
(Doppelzustellung über BroadcastChannel-Fallback erkennen).

## Routing-Tabelle

| Nachricht | Von | An |
| --- | --- | --- |
| `kind:"cmd"` (normal) | Desktop/Handy | Output **und** andere Steuerungen (Spiegelung), nicht an Sender |
| `cmd preset.saveRequest` | Handy | nur Desktop |
| `cmd preset.saveResult` | Desktop | nur Handy(s) |
| `kind:"audio"` | Desktop | nur Output |
| `kind:"snapshot"` | Desktop | nur Output (nicht ans Handy) |
| `kind:"bundle"` | Desktop | Output + Handy(s) (Preset-Namen) |
| `kind:"cache"` (`cache.*`) | Desktop | Handy(s) + Output, nicht zurück an Desktop (Ack: `relay.cache`) |
| `kind:"status"` / `kind:"state"` | Output | alle Steuerungen |
| `kind:"preview"` | Output | nur an `to` (Client-ID), falls gesetzt, sonst alle Steuerungen |
| `kind:"hello"`/`"ping"`/`"bye"`/`"state.request"` | Steuerung | nur Output (keine Spiegelung) |
| `kind:"hello"`/`"bye"` | Output | alle Steuerungen |
| `kind:"relay.cmd"` | Desktop/Handy | Relay führt aus, Antwort nur an Sender |

Unerlaubte Richtungen (z. B. `cmd` vom Output, `audio` vom
Handy, `cache` vom Handy, gefälschte `relay.*`-Ereignisse)
werden verworfen und gezählt (`droppedInvalid` im Status).

## Relay-Ereignisse

Jedes Relay-Ereignis trägt `clients` (Liste), `phoneCount`,
`desktopPresent` und `outputPresent`, damit der Output die
30-s-Regel korrekt fahren kann (ein Handy weg ≠ letztes Handy
weg).

- `relay.ack`: Antwort nur an den Sender eines `cmd`/`cache`/
  `bundle`/`snapshot` mit `mid` + `ackSeq` (= `relaySeq` des
  Befehls). Damit erkennt eine Steuerung Reports, die älter
  sind als ihre eigene Änderung (`appliedRelaySeq` im Report
  < `ackSeq`), und lässt sich von ihnen nicht überschreiben.
- `relay.hello`: sofort nach Verbinden an jeden Client und als
  Antwort auf `kind:"hello"`. Felder: `relayVersion`, `appHash`
  (SHA-256-Anfang der tatsächlich servierten App-Datei, 16 Hex),
  `appSha256` (voll), `appVersion` falls in der App ermittelbar,
  `mode`, `lan`, `port`, `you: {role,id,label,trusted}`,
  `cache: {bundle,remotePresets,lock,cachedAt}` falls vorhanden,
  `pairing` nur an Desktop. Die Desktop-Steuerung warnt bei
  `appHash`-Abweichung zur eigenen Version („Relay-Paket
  aktualisieren“).
- `relay.peerJoined` / `relay.peerGone`: an alle anderen
  Clients, mit `peer: {role,id,label}`. Jedes Handy einzeln.
- `relay.replaced`: Zweiter Desktop/zweiter Output gewinnt,
  der alte bekommt `relay.replaced` und wird geschlossen.
  Ersetzung löst **kein** `peerGone` aus (die Rolle ist weiter
  da). Mehrere Handys sind erlaubt; gleiches Handy (gleiche ID)
  ersetzt seine alte Verbindung ebenso.
- `relay.pairing` / `relay.trust` / `relay.cache`: Antworten auf
  `relay.cmd` bzw. `cache`, nur an den Sender.

## Relay-Zwischenspeicher (Cache)

Damit das Handy ohne Desktop live-handlungsfähig ist, merkt
sich das Relay das zuletzt vom Desktop gesendete Preset-Bundle,
die Fernbedienungs-Presets und den Schloss-Zustand. Desktop
bleibt Quelle, Relay ist Zwischenspeicher, kein zweiter Master.

- Senden, beide Formen werden angenommen:
  `kind:"cache"` mit `cmd.type` `cache.bundle` /
  `cache.remotePresets` / `cache.lock` und Wert in `msg.bundle` /
  `msg.remotePresets` / `msg.lock`, oder `kind:"cache.bundle"` /
  `kind:"cache.remotePresets"` / `kind:"cache.lock"` mit Wert in
  `msg.cache`. Weitergeleitet wird immer normalisiert als
  `kind:"cache"` + `cmd.type`, Wert sowohl in `msg.<feld>` als
  auch in `msg.cache`, damit Empfänger nur eine Form kennen
  müssen.
  Das Relay speichert roh, leitet an Handy+Output weiter und
  bestätigt dem Desktop mit `relay.cache {ok, what, cachedAt}`.
- Datei `flower-relay-cache.json` im State-Ordner:
  `{bundle, remotePresets, lock, cachedAt}`, atomar geschrieben
  (tmp+rename), Limit 8 MB gesamt. Korrupte Datei wird
  ignoriert, gemeldet und als `.corrupt-<zeit>` beiseite gelegt;
  nie Absturz, nie mit leer überschrieben, bevor gelesen wurde.
- Ausliefern: im `relay.hello` an jeden Client, falls vorhanden.
  Handy/Output übernehmen Namen/Schloss daraus, wenn kein
  Desktop da ist; ein späterer Desktop-Stand ersetzt den Cache.

## Härtung und Heartbeat

- Max. WebSocket-Nachricht 4 MB, darüber wird die Verbindung
  geschlossen. Ungültiges JSON / falsches `fol` / fehlendes
  `kind` / gefälschte `relay.*`-Kinds werden gezählt; nach 20
  wird die Verbindung geschlossen. Unmaskierte Frames,
  RSV-Bits und kaputte Control-Frames schließen sofort.
- Flood-Drosselung pro Client (Token-Bucket 600/s, Burst 1200):
  Audio/Vorschau/Status/Ping fallen bei leerem Bucket
  (droppable), andere Nachrichten werden verworfen; erst
  anhaltende Flut (300 Treffer ohne 10 s Pause) schließt die
  Verbindung. Normale Regler-/Audio-Raten klemmen nie.
- Heartbeat: Relay sendet alle 4 s WebSocket-Ping; jede
  Aktivität (auch Pong) verlängert die Lesefrist. Tote Clients
  fallen nach ~12 s (`peerGone`).
- Port belegt: deutsche Fehlermeldung im Statusfenster,
  Exit-Code ≠ 0.

## Adressen

| Adresse | Bedeutung | Richtung |
| --- | --- | --- |
| `/fol/hello` | Verbindung/Hallo mit Status | beide |
| `/fol/ping` | Heartbeat (500 ms) | Steuerung → Output |
| `/fol/bye` | Trennung | beide |
| `/fol/preset/transition` | Preset-Übergang mit Zieldaten | Steuerung → Output |
| `/fol/preset/step` | Preset weiter/zurück (Pfeilbuttons) | Steuerung → Output |
| `/fol/preset/loadSlot` | Slot 1–10 laden | Steuerung → Output |
| `/fol/preset/bundle` | Preset-Bibliothek als JSON (nur Arbeitsspeicher im Output) | Desktop → Output + Handy |
| `/fol/preset/saveRequest` | Handy bittet Desktop zu speichern | Handy → Desktop |
| `/fol/preset/saveResult` | Desktop bestätigt Speichern | Desktop → Handy(s) |
| `/fol/build` | Aufbau `1` / Abbau `0` | Steuerung → Output |
| `/fol/reset` | Reset auf Startwerte | Steuerung → Output |
| `/fol/autobuild/execute` | Auto-Aufbau-Sequenz | Steuerung → Output |
| `/fol/autoplay/start`, `/fol/autoplay/pause`, `/fol/autoplay/resume`, `/fol/autoplay/stop`, `/fol/autoplay/toggle` | AutoPlay | Steuerung → Output |
| `/fol/param/batch` | kontinuierliche Parameter (löst nie einen Übergang neu aus) | Steuerung → Output + Spiegel |
| `/fol/state/apply` | Zustand direkt anwenden (Undo/Automation) | Steuerung → Output |
| `/fol/state/snapshot` | voller Zustand + Bundle + Output-Konfiguration | Desktop → Output |
| `/fol/state/status` | Output-Status (Preset, Aufbau, AutoPlay, fps, Herkunft, geändert) | Output → Steuerungen |
| `/fol/state/request` | Steuerung fordert echten Output-Zustand an (Reconnect) | Steuerung → Output |
| `/fol/state/report` | Output meldet echten Zustand nach eigenem Wechsel | Output → Steuerungen |
| `/fol/remotePreset/apply` | Fernbedienungs-Preset (alle Einstellungen) weich laden | Steuerung → Output |
| `/fol/pause/toggle` | Pause umschalten (pausiert auch AutoPlay) | Steuerung → Output |
| `/fol/speedLock/set`, `/fol/speedLock/reset` | Tempo-Sperre Geschwindigkeit + Radiowellen-Tempo: `set` Args `[locked]`, `reset` = Steuerungs-Start 50/50 + gesperrt | Steuerung → Output |
| `/fol/output/preview` | Vorschau an/aus, `cmd {on, full}` / Args `[on, full]` (`full=0` klein 384×240 ca. alle 700 ms, `full=1` Vollauflösung = echte Output-Auflösung, Standard 1280×800, ca. alle 1000 ms) | Steuerung → Output |
| `/fol/output/previewFrame` | Vorschau-Bild `kind:"preview"` (JPEG-Data-URL, `full`, `w`, `h`, Preset, Sender-Viewport; droppable; `to` = Ziel-Client-ID für Vorschau pro Gerät, Handy nur klein) | Output → Steuerung(en) |
| `/fol/output/config` | Auflösung/Darstellung (1280×800, Schwarz/Add oder Alpha) | Desktop → Output |
| `/fol/audio/levels` | Bass/Mid/High/Transient, nur Pegel | Desktop → Output |
| `/fol/trigger` | Radio-/Kick-Trigger | Steuerung → Output |
| `/fol/surprise` | Überrasch mich | Steuerung → Output |
| `/fol/transition/length`, `/fol/transition/type`, `/fol/transition/stagger` | Übergangseinstellungen | Steuerung → Output |
| `/fol/cache/bundle`, `/fol/cache/remotePresets`, `/fol/cache/lock` | Zwischenspeicher Bundle/Fernbedienungs-Presets/Schloss | Desktop → Relay → Handy + Output |
| `/fol/relay/hello`, `/fol/relay/peerJoined`, `/fol/relay/peerGone`, `/fol/relay/replaced` | Relay-Ereignisse mit Clientliste + Präsenzzahlen | Relay → Clients |
| `/fol/relay/pairing`, `/fol/relay/pairing/regen` | Pairing-Stand / neu erzeugen | Desktop ↔ Relay |
| `/fol/relay/trust`, `/fol/relay/trust/request`, `/fol/relay/trust/revokeAll` | Vertrautes Gerät / anfordern / alle widerrufen | Handy/Desktop ↔ Relay |
| `/fol/relay/phone/disconnectAll` | alle Handys trennen | Desktop → Relay |
| `/fol/relay/cache` | Cache-Bestätigung `{ok, what, cachedAt}` | Relay → Desktop |
| `/fol/relay/cmd` | Relay-Befehl ohne bekanntes `cmd.type` | Steuerung → Relay |

Diskrete Kommandos der Steuerung tragen zusätzlich `transition {type, altNext, flyPattern, staggerPct, staggerOrder, staggerReverse, length}`, `autoBuild {enabled, mode, leadPct}`, `dwellSec` und `speedLock {locked}`: Der Output wendet sie vor dem Start an, damit jeder Übergang (Preset/Pfeil/Aufbau/Abbau/AutoPlay/Würfel/Reset) mit der aktuell eingestellten globalen Übergangszeit/Art läuft, auch wenn der 50-ms-Parameter-Batch noch unterwegs ist.

## Verbindungs- und Reconnect-Regeln

1. **Frischer Output** (noch nie gesteuert, kein Live-Zustand):
   Die erste Desktop-Steuerung sendet Snapshot + Bundle +
   Konfiguration. Der Output übernimmt mit Übergang. Ohne
   Desktop versorgt der Relay-Zwischenspeicher Output/Handy
   mit Bundle/Schloss aus dem letzten Desktop-Stand.
2. **Laufender Output** (schon gesteuert, AutoPlay-Fallback oder
   Parameter geändert): Eine (wieder)verbindende Steuerung
   **pusht nie ihren alten Stand**. Sie fordert den Zustand an,
   spiegelt Preset/Parameter/Aufbau/AutoPlay/Herkunft/geändert
   aus dem Output und sendet danach nur noch neue Befehle. Die
   Preset-Bibliothek (Bundle) darf der Desktop-Master danach
   aktualisieren; das ändert die laufende Szene nicht.
   Handy-Beitritt/Reconnect setzt nie Geschwindigkeit/
   Radiowellen auf 50 % zurück; 50 % + gesperrt gilt nur beim
   frischen Show-Start (Relay/Output neu).
3. **Steuerung fällt weg:** Der Output hält den letzten Stand.
   War je ein Handy verbunden: 30 s Karenz mit sichtbarem
   Countdown, jeder Desktop-Befehl bricht ab, Handy-Rückkehr
   übernimmt den aktuellen Zustand ohne Reset; danach AutoPlay.
   Ohne Handy bleibt das Phase-0-Verhalten (Desktop weg →
   nach ~3 s AutoPlay). Maßgeblich sind die Relay-Ereignisse
   mit `phoneCount`/`desktopPresent`, nicht nur Heartbeats.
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
Herkunft, machen aber kein Preset „ungespeichert“. Speichern
vom Handy läuft über den Desktop (`preset.saveRequest` →
Desktop speichert aus exaktem Output-Snapshot →
`preset.saveResult` ans Handy; Überschreiben nur mit
Bestätigung am Handy). Ohne Desktop ist Speichern sichtbar
deaktiviert.

## Origin- und Storage-Regeln (Preset-Sicherheit)

- Die Preset-Bibliothek liegt im Browser-Storage der bisherigen
  Origin (GitHub Pages). Eine andere Origin (Relay `127.0.0.1`,
  LAN-IP, CDN, Datei) sieht diese Presets **nicht**; dort gelten
  nur die mitgelieferten Bundle-Presets plus das, was dort
  importiert/gespeichert wird. Das ist kein Verlust: Die
  Pages-Presets bleiben unangetastet.
- Die Handy-Seite lädt das Relay selbst
  (`http://<PC-IP>:8765/?handy=1&token=…`), weil eine
  HTTPS-Seite keine unverschlüsselte WebSocket-Verbindung zu
  einer LAN-IP öffnen darf. Handy-Storage bleibt leer; einzige
  Ausnahme ist das Vertrauens-Token. Über LAN-http gibt es kein
  WakeLock/Mikrofon/Clipboard: Reconnect + Zustandsübernahme
  statt Vollbild-Zwang, Diagnose als Textfeld + .txt-Download.
- Desktop-Steuerung von der `/remote/`-Adresse (Pages-Origin,
  eigene Presets), Output lokal eingebettet im SpoutBrowser,
  beide per WebSocket mit `ws://127.0.0.1:8765`. Versionsdrift
  zwischen Desktop-Seite und Relay-App wird per `appHash` im
  `relay.hello` sichtbar.
- Der Output schreibt **nie** Storage: `lsGet`/`lsSet` sind dort
  reiner Arbeitsspeicher, Presets kommen als JSON-Nachricht.
- Öffentliche Ansicht ohne `?steuerung=1`/`?output=1`/`?handy=1`
  lädt keinen Output-/Remote-Code und zeigt kein Panel 11.
  `?relay=1` allein schaltet auf der öffentlichen Route nichts frei.

## Schlanke Standalone (Architektur-Regel)

Ein gemeinsamer Kern (State/Parameter/Übergänge/Commands), drei
Oberflächen: Vollversion (Desktop/Handy), schlanke Standalone
(`?slim=1`: Presets 1–10, Aufbau/Abbau, AutoPlay, Audio,
Vollbild, wenige Live-Regler Tempo/Übergangszeit/Zoom/
Audio-Stärke, Preset-Speichern; kein Editor/Export, kein Relay
nötig, auch als einzelne HTML-Datei offline) und
Output/Fernbedienung. Kein divergierender Code-Fork.
