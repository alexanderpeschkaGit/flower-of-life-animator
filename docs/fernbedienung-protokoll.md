# Flower of Life – Fernbedienungs-Protokoll (Phase 1.2 lokal)

Stand: 2026-12-30, Phase 1.2 lokal (Desktop + Handy +
Relay 1.2, „● Schwarz“ + „α0“). Phase 1.1 ist auf
Branch `remote-fernbedienung` und als `/remote/`
veröffentlicht; Phase 1.2 ist **nur lokal** gebaut und
wird erst nach Alexanders Test veröffentlicht (Grill
2026-12-30, Punkt 6b). Für den 1.2-Test die lokale
Startdatei nutzen, nicht `/remote/` (dort bleibt 1.1
ohne die neuen Buttons).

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
  nächsten Trennung steuerfähig), `phone.disconnectAll`,
  `relay.shutdown` (Phase 1.2 „⏻ Alles schließen“, siehe
  unten; Handy/Output können das nie auslösen).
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

## Bedienung Phase 1.2 (Cover „● Schwarz“ / „α0“, lokal)

- **Buttons:** klein, oben schnell erreichbar — Desktop-
  Steuerung in der Live-Bar neben/unter dem Handy-Status,
  Handy oben in der Statuszeile. Beschriftung „● Schwarz“
  und „α0“, Tooltip/aria-Label mit voller Erklärung.
  Nur Fernbedienung; öffentliche Version, Slim und
  normale mobile Bühne zeigen/laden sie nicht. Keine Taste.
- **Zustand:** Output ist Wahrheit, `cover =
  none|black|alpha0` in Status- und State-Report
  (`cover`, `coverFading`, `coverScale`, `coverAddAlpha`,
  `coverFadeMs: 2000`). Befehl `cover.set` mit absolutem
  `mode`; Toggle entscheidet die sendende Steuerung aus
  ihrem Spiegel (aktiver Button erneut = `none`, anderer
  Button = direkt umschalten). Beide Steuerungen dürfen
  senden, letzter Befehl gewinnt, aktiver Button auf
  beiden Geräten synchron, Reconnect übernimmt den
  Output-Zustand. Desktop-„Handy aktiv · zuletzt …“ nennt
  die Aktion. Output weg: Klick sendet ehrlich nichts
  und markiert nichts.
- **Fade:** immer fix 2000 ms (ein, aus, direktes
  Umschalten, auch mitten im Fade ab dem aktuellen
  Zwischenwert), unabhängig von der globalen
  Übergangszeit. Interpolation in premultipliziertem
  Raum über `final = scale·Live + (0,0,0,add)` mit
  none=(1,0), black=(0,1), alpha0=(0,0) — keine Halos.
  Final pixelgenau: Schwarz (0,0,0,255) deckend,
  Alpha0 (0,0,0,0), in beiden Präsentationen
  (Schwarz/Add und Alpha premultipliziert `bg=none`),
  inklusive Letterbox/Ecken. Eigenes finales
  Cover-Canvas nur während Cover/Fade; danach exakt der
  bisherige Präsentationsweg.
- **Dahinter:** Animation und AutoPlay laufen weiter,
  Preset/Einstellungen unverändert, kein Auto-Aufbau.
  Cover steht in keinem Preset, Fernbedienungs-Preset,
  Snapshot oder Letztstand; frischer Output-Start =
  `none`. Vorschau-Frames (Desktop + Handy) zeigen den
  Cover-Zustand (JPEG: Schwarz und Alpha0 beide schwarz,
  der aktive Button zeigt den Unterschied).
- **Resolume:** Blend **Add** — ● Schwarz verdeckt
  darunterliegende Layer nicht (Schwarz addiert nichts;
  nur die Flower verschwindet, wie bei α0). Blend
  **Alpha/Normal** — ● Schwarz deckt alles darunter ab,
  α0 lässt es sichtbar.
- **Edge:** Läuft die 30-s-Disconnect-Karenz ab und
  AutoPlay übernimmt, geht ein aktives Cover mit
  2-s-Fade aus, damit die Show sichtbar weiterläuft
  (gleiche Logik beim 3-s-Fallback ohne Handy).

## Bedienung Phase 1.2 („⏻ Alles schließen“ + Handy-Wischen rauf/runter, lokal)

- **⏻ Alles schließen:** kleiner Button oben rechts in der
  Desktop-Steuerung, deutlich abgesetzt von ● Schwarz/α0;
  nicht am Handy, nicht öffentlich/Slim. Klick öffnet eine
  kleine In-App-Rückfrage Ja/Nein (kein Browser-`confirm`):
  Text nennt Desktop-Steuerung, SpoutBrowser-Output und
  Relay-Fenster, Handy wird getrennt, Resolume bleibt
  offen. Nein = Default-Fokus, Esc = Nein, Klick daneben
  = Nein; Nein/Esc schließt nichts. Ja sendet
  `kind:"relay.cmd"`, `cmd.type:"relay.shutdown"`
  (`/fol/relay/shutdown`) — nur die Loopback-Desktop-Rolle
  darf das, kein Shutdown über LAN/Handy. Das Relay
  bestätigt mit `kind:"relay.shutdown"` an alle
  Steuerungen + Output, beendet nur den von ihm
  gestarteten SpoutBrowser-Prozess (Prozessbaum des
  eigenen Childs, niemals pauschal Chrome/SpoutBrowser),
  schließt Listener und alle Verbindungen und beendet
  sich selbst (Exit 0). Die Desktop-Seite versucht danach
  `window.close()`; verweigert Chrome das, meldet sie
  ehrlich „Relay und Output sind geschlossen — dieses
  Fenster bitte manuell schließen“. Relay nicht verbunden:
  nichts wird gesendet, nichts vorgetäuscht. Das Handy
  zeigt nur die Meldung, dass der Desktop alles
  geschlossen hat (kein Button). Test 2: Start-Bat
  pausiert nur noch bei Fehler (Relay-Fenster geht bei
  Exit 0 von selbst zu), taskkill mit Timeout,
  Shutdown-Watchdog beendet das Relay nach 6 s
  notfalls selbst (Exit 0).
- **SpoutBrowser-Output öffnen (Test 2):** Button in
  Panel 11 der Desktop-Steuerung, getrennt vom
  „Output-Fenster im Browser öffnen“ (Chrome-Fenster).
  Sendet `kind:"relay.cmd"`, `cmd.type:"spout.open"`
  (`/fol/relay/spout/open`) — nur Loopback-Desktop,
  Handy darf nicht. Relay startet die SpoutBrowser.exe
  mit denselben Flags (ohne `--always-on-top`, mit
  Anti-Verdeckungs-Flags) und derselben Präsentation
  wie beim Relay-Start neu, Fenster exakt 1280×800,
  Child-Tracking aktualisiert (Alles schließen beendet
  auch den neu gestarteten). Läuft der Output bereits
  oder ist ein Output verbunden, wird ehrlich abgelehnt
  (kein zweiter Sender); Button dann deaktiviert.
  Antwort `kind:"relay.spout"` mit `ok`/`error` nur an
  den Desktop.
- **Handy-Wischen rauf/runter:** nur auf dem festen
  Vorschau-Fenster (`touch-action:none`, Vorschau an wie
  aus, Interface slidet/scrollt nicht), wie in der
  ursprünglichen Handyversion: rauf = Überrasch mich
  (`surprise`), runter = Abbau → Aufbau nach
  Auto-Aufbau-Modus mit Vorlauf
  (`autobuild.execute` mit `source:"swipe-down"`,
  Dekoration trägt Modus/Vorlauf; Modus gilt auch bei
  Auto-Aufbau-Kippschalter aus, wie im Original).
  Außerhalb des Vorschau-Fensters scrollt vertikal die
  Seite normal; rechts/links = Preset weiter/zurück wie
  bisher auf den erweiterten Flächen. Schwellen analog:
  mind. 56 px, klare Dominanz (1,6×), Zeitlimit 900 ms;
  diagonale Wischer lösen nichts Doppeltes aus.

- **Mini-Farbpaletten (AO):** 5 Swatches je 3 Farbpunkte
  unter dem Handy-Vorschau-Fenster und oben in der
  Desktop-Steuerung (Name Tooltip/aria-Label, aktive
  markiert): Bernstein & Rose (#FFC24D/#FF5E78/#8A5CFF,
  Stärken 100/105/130), Kupfer & Magenta
  (#FF8A3D/#FF3DA6/#4D6BFF, 100/105/135), Kerzenlicht
  (#FFD9A0/#FF9E64/#E86A92, 95/100/110), Abendrot
  (#FF6B35/#FF4D8D/#6C3DF5, 100/105/140), Mond & Gold
  (#FFC65C/#9FB8FF/#C792FF, 100/115/120) — warm, ohne
  Grün. Handy sendet `color.palette {id}`
  (`/fol/color/palette`, Dekoration wie andere diskrete
  Kommandos), Desktop wendet lokal an (Übergangs-Engine
  sendet `preset.transition`). Weicher Übergang in der
  globalen Übergangszeit, „Silber Gold Weiß“ wird weich
  verlassen, Kanalfarben beider Triaden + Stärken
  (zweite Triade 55 %), im Preset mitgespeichert.
  Aktive Palette aus Kanalfarben abgeleitet, als
  `colorPalette` in Status/State-Report, auf beiden
  Geräten synchron; Würfel/Überrasch/Preset-Laden
  setzt/löscht die Markierung korrekt.
- **Desktop-Vorschau Standard klein an:** Relay-Modus
  startet mit Vorschau 384×240 aktiv (Split-Button
  „👁 Vorschau klein“ markiert, „Voll“ = Vollauflösung,
  kompakt); Output noch nicht da → startet automatisch
  bei Verbindung. Manuell Aus/Voll gilt für die Sitzung,
  nächstes Laden wieder klein an. Handy-Vorschau bleibt
  Standard aus (Batterie), Kopfzeile schlank einzeilig
  („👁 Ein/Aus“), Hinweis eine Zeile.

- **Paletten/Würfel AO (alle Oberflächen):** Mini-Palette
  Desktop normal (Farbpanel) + Fullscreen-Farbmenü +
  Desktop-Fernbedienung oben + Handy unter Vorschau +
  mobile Standalone (Mehr → Farbpresets) + Slim bei den
  Live-Reglern; gemeinsame Kernlogik, Markierung aus
  gemeinsamem Zustand. Farb-Würfel (und Farbanteil von
  Überrasch mich bei Mitwürfeln an) trifft mit ca. 20 %
  eine kuratierte Palette statt Harmonie, nie dieselbe
  zweimal hintereinander wenn aktiv; Status nennt sie.
  ● Schwarz/α0 und ⏻ bleiben nur Fernbedienung.
- **Status-Ampeln + FPS-Badge:** Handy „Verbunden“-
  Gesamtampel (grün Relay+Output, gelb Relay ohne
  Output, rot Relay weg) + Desktop-Ampel (grün/gelb,
  kein Rot); Chips Output/Desktop/Audio entfernt.
  Tipp/Klick öffnet Info-Popup Relay/Output/Desktop
  bzw. Handy/Audio mit Bedeutung, live, ✕/daneben
  schließt, kein Layout-Shift. Desktop spiegelbildlich
  Output-/Handy-Ampeln oben. FPS-Badge im Bühnen-/
  Vorschau-Bereich der Desktop-Steuerung zeigt
  Output-Render-FPS (ca. 1×/s Status-Report, auch bei
  Vorschau aus, „Output – fps“ wenn Output weg), nie
  im Spout-Bild.
- **Handy-Status-Chips als Trigger:** „Aufbau an“/
  „Abbau (schwarz)“ und „AutoPlay läuft/pausiert/aus“
  in der Handy-Statuszeile schalten per Tipp um,
  exakt derselbe Befehlsweg wie die Buttons unten
  (Dekoration, Pause-Semantik), Label/aria folgen dem
  Output-Zustand auch bei Fremdänderung, Output weg =
  ehrlich nichts senden.
- **Cache-Spam-Fix:** Desktop sendet Bundle nur bei
  Preset-/Slot-Änderung, RemotePresets nur bei deren
  Änderung, Lock-Schloss/Herkunft sofort, volatile
  Tempi debounced (Ruhe 2 s, max. alle 10 s, finaler
  Stand kommt an). Relay: Schreibfehler-Warnung nur
  einmal pro Fehlerstrecke + Retry-Backoff 30 s +
  Entwarnung, RAM-Cache weiter, Ack ehrlich;
  atomicWriteJSON Windows-robust (Read-only entfernen/
  Ziel löschen/Rename, sonst direkt schreiben, tmp
  aufräumen, auch Trust-Datei); Exe-Ordner nicht
  beschreibbar → %LOCALAPPDATA%\FlowerRelay mit
  Log-Zeile.
- **Sanft-Paket A (Partikel, nur Live-Pfad):** Mindest-
  Auflösezeit pro Ring `localDur = max(Dauer×(1−Spread),
  clamp(Dauer×0,35, 90, 400) ms)`, 0 s bleibt sofort;
  Ring-Faktor Low-Pass (tau 80 ms, exakt auf 1
  einpendelnd, Ruhe pixelgleich); Schwarm-Trägheit bei
  Preset-/Farbwechsel auf 35 % (Aufbau/Abbau behält
  Schwarm); Bake-Budget im Übergang Desktop adaptiv bis
  ~7 ms nur bei Draw-p95-Luft (Handy 2,5 ms).
  Export/Alpha/HAP framegenau unverändert.
- **Handy-Vorschau kompakt:** schlanke Kopfzeile
  (Überschrift + „👁 Ein/Aus“ + ⓘ), keine Hinweiszeile
  unter dem Fenster; ⓘ öffnet Popup mit Wisch-Erklärung
  (✕/daneben schließt, kein Layout-Sprung).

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
| `/fol/autobuild/execute` | Auto-Aufbau-Sequenz (Handy-Wischen runter: `source:"swipe-down"`, Modus+Vorlauf gelten auch bei Kippschalter aus) | Steuerung → Output |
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
| `/fol/output/cover` | Cover „● Schwarz“/„α0“: `cmd {type:"cover.set", mode:"none\|black\|alpha0"}`, Args `[mode]`, fix 2000 ms Fade, Output meldet `cover` in Status/Report | Steuerung → Output + Spiegel |
| `/fol/audio/levels` | Bass/Mid/High/Transient, nur Pegel | Desktop → Output |
| `/fol/trigger` | Radio-/Kick-Trigger | Steuerung → Output |
| `/fol/surprise` | Überrasch mich | Steuerung → Output |
| `/fol/color/palette` | Mini-Farbpalette `cmd {type:"color.palette", id}`, Args `[id]`; Output meldet `colorPalette` in Status/Report | Steuerung → Output + Spiegel |
| `/fol/transition/length`, `/fol/transition/type`, `/fol/transition/stagger` | Übergangseinstellungen | Steuerung → Output |
| `/fol/cache/bundle`, `/fol/cache/remotePresets`, `/fol/cache/lock` | Zwischenspeicher Bundle/Fernbedienungs-Presets/Schloss | Desktop → Relay → Handy + Output |
| `/fol/relay/hello`, `/fol/relay/peerJoined`, `/fol/relay/peerGone`, `/fol/relay/replaced` | Relay-Ereignisse mit Clientliste + Präsenzzahlen | Relay → Clients |
| `/fol/relay/pairing`, `/fol/relay/pairing/regen` | Pairing-Stand / neu erzeugen | Desktop ↔ Relay |
| `/fol/relay/trust`, `/fol/relay/trust/request`, `/fol/relay/trust/revokeAll` | Vertrautes Gerät / anfordern / alle widerrufen | Handy/Desktop ↔ Relay |
| `/fol/relay/phone/disconnectAll` | alle Handys trennen | Desktop → Relay |
| `/fol/relay/spout/open` | „SpoutBrowser-Output öffnen“ (Panel 11, Test 2): `relay.cmd {type:"spout.open"}` nur Loopback-Desktop, Handy/LAN abgelehnt; Relay startet eigenen SpoutBrowser neu (gleiche Flags ohne `--always-on-top`, gleiche Präsentation, Fenster exakt 1280×800), Doppelstart bei verbundenem Output/laufendem Child ehrlich abgelehnt; Antwort `kind:"relay.spout" {ok, error?}` nur an Desktop | Desktop → Relay → Desktop |
| `/fol/audio/master` | Audio-Hauptschalter (Test 2): `cmd {type:"audioMaster.set", on}` von Desktop oder Handy (Live-Befehl), Output führt aus und meldet `audioMaster` in Status/State; aus = Pegel wirken als 0, Einzel-Einstellungen/Presets unverändert, nicht gespeichert, frischer Output an. Manueller Flashwave `cmd {type:"trigger", kind:"radio"|"kick"}` (`/fol/trigger`) von Desktop (Taste T/⚡) oder Handy (⚡ Flashwave) feuert auch bei Audio aus | Desktop/Handy → Output |
| `/fol/relay/shutdown` | „⏻ Alles schließen“: `relay.cmd {type:"relay.shutdown"}` nur Loopback-Desktop; Relay bestätigt `kind:"relay.shutdown"` an alle, beendet eigenen SpoutBrowser-Child + sich selbst, Handy getrennt, Resolume bleibt offen | Desktop → Relay → alle |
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
