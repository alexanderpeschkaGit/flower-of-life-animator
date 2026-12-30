// Flower of Life Relay – Phase 1 (Desktop + Handy)
//
// Kleines lokales Programm auf dem Windows-PC: vermittelt per
// WebSocket zwischen Desktop-Steuerung (Chrome), Handy-
// Fernbedienung (WLAN/Hotspot) und reinem Output (SpoutBrowser,
// exakt 1280x800). Nur Standardbibliothek, eine einzige EXE,
// nichts zu installieren.
//
// Protokoll: docs/fernbedienung-protokoll.md (OSC-kompatible
// Adressen /fol/..., WebSocket ist nur der erste Transport).
// Das Relay interpretiert die Szene nicht: Es routet, stempelt
// Herkunft (origin) aus der registrierten Verbindung, vergibt
// eine global monoton steigende Nummer (relaySeq) und zeigt
// verbundene Clients im Statusfenster (Konsole +
// http://127.0.0.1:<port>/status).
//
// Sicherheit Phase 1:
//   - Ohne -lan bindet das Relay nur 127.0.0.1 (kein LAN, keine
//     Firewall-Freigabe). Mit -lan bindet es 0.0.0.0.
//   - desktop/output werden nur von Loopback (127.0.0.1/::1)
//     akzeptiert; ein Geraet im WLAN kann sich nicht als
//     Desktop oder Output ausgeben.
//   - phone braucht im LAN-Modus ein gueltiges Sitzungs-Token
//     ODER den 6-stelligen Code ODER ein vertrautes Geraete-
//     Token. Token/Code werden pro Start zufaellig erzeugt
//     und nur an die Desktop-Rolle (Pairing/QR) gemeldet.
//   - /status, /api/status und /healthz nur von Loopback.
//   - Aus dem LAN ist nur die Handy-Seite erreichbar:
//     output=1/steuerung=1/control=1 von Nicht-Loopback -> 403.
//   - Relay-Zwischenspeicher (Preset-Bundle, Fernbedienungs-
//     Presets, Schloss-Zustand) und Hashes vertrauter Geraete
//     liegen als JSON neben der EXE (bzw. in -state-dir),
//     atomar geschrieben; korrupte Dateien werden ignoriert
//     und gemeldet, nie Absturz.
package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed app/index.html
var embeddedApp []byte

const relayVersion = "Phase 1.2 lokal · Relay 1.2 · FPS-Optimierung Test 2 (Preset-Klick, Alles schließen, SpoutBrowser-Button, ohne Always-on-top) · 2026-12-30"
const maxMessageBytes = 4 << 20 // Preset-Bundle + Snapshot passen locker
const maxCacheBytes = 8 << 20   // Zwischenspeicher-Deckel gegen Missbrauch
const maxTrustedDevices = 32
const maxInvalidStrikes = 20 // danach Verbindung schliessen
const authFailLimit = 10     // Fehlversuche pro IP ...
const authBlockDuration = 60 * time.Second
const readDeadline = 12 * time.Second // tote Clients fallen nach ~10-12 s
const pingInterval = 4 * time.Second

// OSC-kompatible Adressen je Nachrichtentyp/Kommando.
// Dieselbe Tabelle steht in index.html (fol-output.js) und in
// docs/fernbedienung-protokoll.md; tests/ prueft Gleichheit.
var cmdAddresses = map[string]string{
	"preset.transition":   "/fol/preset/transition",
	"preset.step":         "/fol/preset/step",
	"preset.loadSlot":     "/fol/preset/loadSlot",
	"preset.saveRequest":  "/fol/preset/saveRequest", // Handy -> Desktop-Master
	"preset.saveResult":   "/fol/preset/saveResult",  // Desktop -> Handy(s)
	"build":               "/fol/build",
	"teardown":            "/fol/build",
	"reset":               "/fol/reset",
	"autobuild.execute":   "/fol/autobuild/execute",
	"autoplay.start":      "/fol/autoplay/start",
	"autoplay.pause":      "/fol/autoplay/pause",
	"autoplay.resume":     "/fol/autoplay/resume",
	"autoplay.stop":       "/fol/autoplay/stop",
	"autoplay.toggle":     "/fol/autoplay/toggle",
	"param.batch":         "/fol/param/batch",
	"state.apply":         "/fol/state/apply",
	"pause.toggle":        "/fol/pause/toggle",
	"state.request":       "/fol/state/request",
	"remotePreset.apply":  "/fol/remotePreset/apply",
	"output.config":       "/fol/output/config",
	"output.preview":      "/fol/output/preview",
	"cover.set":           "/fol/output/cover",
	"color.palette":       "/fol/color/palette",
	"trigger":             "/fol/trigger",
	"surprise":            "/fol/surprise",
	"transition.length":   "/fol/transition/length",
	"transition.type":     "/fol/transition/type",
	"transition.stagger":  "/fol/transition/stagger",
	"speedLock.set":       "/fol/speedLock/set",
	"speedLock.reset":     "/fol/speedLock/reset",
	"cache.bundle":        "/fol/cache/bundle",
	"cache.remotePresets": "/fol/cache/remotePresets",
	"cache.lock":          "/fol/cache/lock",
	"pairing.regen":       "/fol/relay/pairing/regen",
	"trust.request":       "/fol/relay/trust/request",
	"trust.revokeAll":     "/fol/relay/trust/revokeAll",
	"phone.disconnectAll": "/fol/relay/phone/disconnectAll",
	"relay.shutdown":      "/fol/relay/shutdown",
	"spout.open":          "/fol/relay/spout/open",
	"audioMaster.set":     "/fol/audio/master",
}

var kindAddresses = map[string]string{
	"hello":               "/fol/hello",
	"ping":                "/fol/ping",
	"bye":                 "/fol/bye",
	"detach":              "/fol/bye",
	"snapshot":            "/fol/state/snapshot",
	"bundle":              "/fol/preset/bundle",
	"audio":               "/fol/audio/levels",
	"status":              "/fol/state/status",
	"preview":             "/fol/output/previewFrame",
	"state":               "/fol/state/report",
	"state.request":       "/fol/state/request",
	"cmd":                 "/fol/cmd",
	"cache":               "/fol/cache",
	"cache.bundle":        "/fol/cache/bundle",
	"cache.remotePresets": "/fol/cache/remotePresets",
	"cache.lock":          "/fol/cache/lock",
	"relay.cmd":           "/fol/relay/cmd",
}

func cmdTypeOf(msg map[string]interface{}) string {
	if cmd, ok := msg["cmd"].(map[string]interface{}); ok {
		t, _ := cmd["type"].(string)
		return t
	}
	return ""
}

func addressFor(msg map[string]interface{}) string {
	kind, _ := msg["kind"].(string)
	if kind == "cmd" || kind == "cache" || kind == "relay.cmd" {
		if t := cmdTypeOf(msg); t != "" {
			if a, ok := cmdAddresses[t]; ok {
				return a
			}
			return "/fol/cmd/" + strings.ReplaceAll(t, ".", "/")
		}
	}
	if a, ok := kindAddresses[kind]; ok {
		return a
	}
	return "/fol/" + kind
}

// --- Zwischenspeicher + Vertrauen (Persistenz) ---

type cacheData struct {
	Bundle        json.RawMessage `json:"bundle,omitempty"`
	RemotePresets json.RawMessage `json:"remotePresets,omitempty"`
	Lock          json.RawMessage `json:"lock,omitempty"`
	CachedAt      string          `json:"cachedAt,omitempty"`
}

func (cd *cacheData) empty() bool {
	return len(cd.Bundle) == 0 && len(cd.RemotePresets) == 0 && len(cd.Lock) == 0
}

func (cd *cacheData) size() int {
	return len(cd.Bundle) + len(cd.RemotePresets) + len(cd.Lock)
}

func (cd *cacheData) asMap() map[string]interface{} {
	if cd.empty() {
		return nil
	}
	m := map[string]interface{}{"cachedAt": cd.CachedAt}
	if len(cd.Bundle) > 0 {
		m["bundle"] = cd.Bundle
	}
	if len(cd.RemotePresets) > 0 {
		m["remotePresets"] = cd.RemotePresets
	}
	if len(cd.Lock) > 0 {
		m["lock"] = cd.Lock
	}
	return m
}

type trustData struct {
	Hashes []string `json:"hashes"`
}

// atomicWriteJSON schreibt tmp+rename im selben Ordner, damit
// ein Stromausfall/Absturz nie eine halbe Datei hinterlaesst.
func atomicWriteJSON(path string, v interface{}) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err == nil {
		return nil
	}
	// Windows-robust (read-only/gesperrtes Ziel, z. B.
	// Read-only-Attribut, zweiter Prozess, Virenscanner):
	// Read-only-Attribut entfernen, Ziel loeschen, erneut
	// Rename; sonst direkt schreiben. tmp aufraeumen.
	_ = os.Chmod(path, 0o600)
	_ = os.Remove(path)
	if err := os.Rename(tmp, path); err == nil {
		return nil
	}
	if err := os.WriteFile(path, b, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	_ = os.Remove(tmp)
	return nil
}

// dirWritable prueft echte Schreibbarkeit (Probe-Datei).
func dirWritable(dir string) bool {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false
	}
	probe := filepath.Join(dir, ".flower-relay-write-probe")
	if err := os.WriteFile(probe, []byte("ok"), 0o600); err != nil {
		return false
	}
	_ = os.Remove(probe)
	return true
}

// fallbackStateDir: %LOCALAPPDATA%\FlowerRelay (Windows),
// sonst ~/.flower-relay.
func fallbackStateDir() string {
	if v := os.Getenv("LOCALAPPDATA"); v != "" {
		return filepath.Join(v, "FlowerRelay")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".flower-relay")
	}
	return ""
}

// loadJSONFile liest eine Persistenz-Datei. Fehlt sie: ok=false
// ohne Fehler. Ist sie korrupt: Meldung + beiseite legen
// (.corrupt-<zeit>), damit sie nicht still ueberschrieben wird
// und der Stand diagnostizierbar bleibt. Nie Absturz.
func loadJSONFile(path string, v interface{}) (loaded bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			fmt.Printf("WARNUNG: %s nicht lesbar (%v), wird ignoriert.\n", path, err)
		}
		return false
	}
	if err := json.Unmarshal(b, v); err != nil {
		aside := fmt.Sprintf("%s.corrupt-%s", path, time.Now().Format("20060102-150405"))
		_ = os.Rename(path, aside)
		fmt.Printf("WARNUNG: %s ist korrupt (%v). Beiseite gelegt als %s, Start mit leerem Stand.\n",
			path, err, aside)
		return false
	}
	return true
}

// --- Clients ---

type client struct {
	id          string
	role        string // desktop | output | phone
	label       string
	remoteIP    string
	trusted     bool // per vertrautem Geraete-Token verbunden
	conn        net.Conn
	br          *bufio.Reader
	sendQ       chan []byte
	done        chan struct{}
	closeOnce   sync.Once
	writeMu     sync.Mutex
	connectedAt time.Time
	lastSeen    atomic.Int64 // unix milli
	lastAddress atomic.Value // string
	dropped     atomic.Int64
	replaced    atomic.Bool // durch neuere Verbindung ersetzt: kein peerGone

	// Nur vom eigenen Lese-Goroutine benutzt (Flood/Invalid):
	lastHelloAt     time.Time // Test 2: Hello-Schleife kappen
	invalidStrikes  int
	bucketTokens    float64
	bucketLast      time.Time
	floodStrikes    int
	lastFloodStrike time.Time
}

func (c *client) close() {
	c.closeOnce.Do(func() {
		close(c.done)
		_ = c.conn.Close()
	})
}

// enqueue: Audio/Status/Vorschau duerfen bei vollem Puffer
// fallen (naechster Pegel/Frame kommt gleich), Kommandos/
// Zustand nie still.
func (c *client) enqueue(payload []byte, droppable bool) bool {
	select {
	case c.sendQ <- payload:
		return true
	default:
		if droppable {
			c.dropped.Add(1)
			return false
		}
		select {
		case c.sendQ <- payload:
			return true
		case <-c.done:
			return false
		case <-time.After(2 * time.Second):
			c.dropped.Add(1)
			return false
		}
	}
}

// writeDirect schreibt einen Frame sofort (fuer relay.replaced,
// bevor die Verbindung geschlossen wird; die Warteschlange
// koennte sonst nicht mehr leerlaufen).
func (c *client) writeDirect(opcode byte, payload []byte) {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_ = wsWriteFrame(c.conn, opcode, payload)
}

type authState struct {
	fails        int
	blockedUntil time.Time
}

type relay struct {
	mu             sync.Mutex
	clients        map[*client]bool
	seq            atomic.Int64
	routed         atomic.Int64
	droppedInvalid atomic.Int64
	startedAt      time.Time
	port           int
	lan            bool
	mode           string // desktop | handy | none
	stateDir       string
	appHash        string // kurz (16 Hex) fuer Anzeige/Vergleich
	appSha256      string // voll
	appVersion     string // falls in der App ermittelbar, sonst ""
	appBytes       int
	lastStatus     map[string]interface{}
	lastStatusAt   time.Time
	lastStateMeta  map[string]interface{}

	pairingMu sync.Mutex
	token     string
	code      string

	cacheMu sync.Mutex
	cache   cacheData
	// Schreibfehler nicht spammen: eine Warnung pro
	// Fehlerstrecke, Retry-Backoff 30 s, Entwarnung.
	cacheWriteFailing    bool
	cacheWriteSuppressed int
	cacheWriteLastTry    time.Time
	cacheWriteLastErr    error

	trustMu     sync.Mutex
	trustHashes []string

	authMu    sync.Mutex
	authFails map[string]*authState

	// Phase 1.2 „Alles schließen“: nur der von diesem Relay
	// gestartete SpoutBrowser-Child wird beendet (nie
	// pauschal Chrome/SpoutBrowser). httpSrv wird in main
	// gesetzt, bevor Serve startet.
	childMu      sync.Mutex
	spoutCmd     *exec.Cmd
	spoutExited  atomic.Bool
	httpSrv      *http.Server
	shutdownOnce sync.Once

	// Test 2 „SpoutBrowser-Output öffnen“: Startparameter
	// des Relays, damit der Button denselben SpoutBrowser
	// (Flags/Praesentation/Fenstergroesse) neu starten kann.
	launchExeDir       string
	launchPresentation string
	launchSpoutPath    string
}

func (r *relay) cachePath() string {
	return filepath.Join(r.stateDir, "flower-relay-cache.json")
}

func (r *relay) trustPath() string {
	return filepath.Join(r.stateDir, "flower-relay-trust.json")
}

func (r *relay) snapshotClients() []*client {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*client, 0, len(r.clients))
	for c := range r.clients {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].connectedAt.Before(out[j].connectedAt)
	})
	return out
}

// presence zaehlt Rollen aus der aktuellen Clientliste. Jedes
// Relay-Ereignis traegt diese Zahlen, damit der Output die
// 30-s-Regel korrekt fahren kann (Handy weg vs. letztes Handy).
func presenceOf(clients []*client) (phones int, desktop, output bool) {
	for _, c := range clients {
		switch c.role {
		case "phone":
			phones++
		case "desktop":
			desktop = true
		case "output":
			output = true
		}
	}
	return
}

func (r *relay) clientsJSON() []map[string]interface{} {
	out := []map[string]interface{}{}
	for _, c := range r.snapshotClients() {
		lastAddr, _ := c.lastAddress.Load().(string)
		out = append(out, map[string]interface{}{
			"id": c.id, "role": c.role, "label": c.label,
			"connectedAt": c.connectedAt.Format(time.RFC3339),
			"lastSeenMs":  c.lastSeen.Load(),
			"lastAddress": lastAddr,
			"dropped":     c.dropped.Load(),
		})
	}
	return out
}

// relayEvent baut die Basis jedes Relay-Ereignisses: Envelope,
// Herkunft Relay, Sequenz/Zeit und immer Clientliste +
// phoneCount/desktopPresent/outputPresent.
func (r *relay) relayEvent(kind string) map[string]interface{} {
	clients := r.snapshotClients()
	phones, desktop, output := presenceOf(clients)
	seq := r.seq.Add(1)
	return map[string]interface{}{
		"fol": 1, "v": 1, "kind": kind,
		"address": "/fol/relay/" + strings.TrimPrefix(kind, "relay."),
		"from":    "relay", "id": "relay",
		"mid": fmt.Sprintf("relay:%d", seq),
		"origin": map[string]interface{}{
			"role": "relay", "id": "relay", "label": "Relay"},
		"relaySeq": seq, "relayTs": time.Now().UnixMilli(),
		"clients":        r.clientsJSON(),
		"phoneCount":     phones,
		"desktopPresent": desktop,
		"outputPresent":  output,
	}
}

func (r *relay) broadcastRelayEvent(kind string, about *client) {
	msg := r.relayEvent(kind)
	msg["peer"] = map[string]interface{}{
		"role": about.role, "id": about.id, "label": about.label}
	payload := marshalMsg(msg)
	for _, c := range r.snapshotClients() {
		if c != about {
			if c.enqueue(payload, false) {
				r.routed.Add(1)
			}
		}
	}
}

// pairingJSON ist NUR fuer die Desktop-Rolle (QR in Panel 11).
// Token/Code gehen nie an Handy oder Output.
func (r *relay) pairingJSON() map[string]interface{} {
	r.pairingMu.Lock()
	token, code := r.token, r.code
	r.pairingMu.Unlock()
	lan := []map[string]interface{}{}
	if r.lan {
		lan = lanCandidates(r.port, token)
	}
	return map[string]interface{}{
		"code": code, "token": token, "lan": lan, "enabled": r.lan,
	}
}

func (r *relay) helloFor(c *client) map[string]interface{} {
	msg := r.relayEvent("relay.hello")
	msg["address"] = "/fol/relay/hello"
	msg["relayVersion"] = relayVersion
	msg["appHash"] = r.appHash
	msg["appSha256"] = r.appSha256
	if r.appVersion != "" {
		msg["appVersion"] = r.appVersion
	}
	msg["mode"] = r.mode
	msg["lan"] = r.lan
	msg["port"] = r.port
	msg["you"] = map[string]interface{}{
		"role": c.role, "id": c.id, "label": c.label, "trusted": c.trusted}
	r.cacheMu.Lock()
	if cm := r.cache.asMap(); cm != nil {
		msg["cache"] = cm
	}
	r.cacheMu.Unlock()
	if c.role == "desktop" {
		msg["pairing"] = r.pairingJSON()
	}
	return msg
}

func (r *relay) statusJSON() map[string]interface{} {
	r.mu.Lock()
	lastStatus := r.lastStatus
	lastStatusAt := r.lastStatusAt
	lastStateMeta := r.lastStateMeta
	r.mu.Unlock()
	clients := r.clientsJSON()
	outputs, controllers := 0, 0
	for _, c := range clients {
		if c["role"] == "output" {
			outputs++
		} else {
			controllers++
		}
	}
	phones, desktop, output := presenceOf(r.snapshotClients())
	r.cacheMu.Lock()
	cacheInfo := map[string]interface{}{
		"hasBundle":        len(r.cache.Bundle) > 0,
		"hasRemotePresets": len(r.cache.RemotePresets) > 0,
		"hasLock":          len(r.cache.Lock) > 0,
		"cachedAt":         r.cache.CachedAt,
		"bytes":            r.cache.size(),
	}
	r.cacheMu.Unlock()
	r.trustMu.Lock()
	trustedCount := len(r.trustHashes)
	r.trustMu.Unlock()
	lanIPs := []string{}
	if r.lan {
		for _, cand := range lanCandidates(r.port, "") {
			if ip, _ := cand["ip"].(string); ip != "" {
				lanIPs = append(lanIPs, ip)
			}
		}
	}
	return map[string]interface{}{
		"relay": relayVersion, "port": r.port, "lan": r.lan, "mode": r.mode,
		"uptimeSec":          int(time.Since(r.startedAt).Seconds()),
		"clients":            clients,
		"outputs":            outputs,
		"controllers":        controllers,
		"phoneCount":         phones,
		"desktopPresent":     desktop,
		"outputPresent":      output,
		"routed":             r.routed.Load(),
		"droppedInvalid":     r.droppedInvalid.Load(),
		"appHash":            r.appHash,
		"appSha256":          r.appSha256,
		"appVersion":         r.appVersion,
		"appBytes":           r.appBytes,
		"cache":              cacheInfo,
		"trustedDevices":     trustedCount,
		"lanIPs":             lanIPs,
		"lastOutputStatus":   lastStatus,
		"lastOutputStatusAt": lastStatusAt.Format(time.RFC3339),
		"lastStateMeta":      lastStateMeta,
	}
}

func marshalMsg(m map[string]interface{}) []byte {
	b, _ := json.Marshal(m)
	return b
}

func isController(role string) bool { return role == "desktop" || role == "phone" }

// route entscheidet die Empfaenger (Vertrag Phase 1):
//   - cmd von Steuerung -> Output UND andere Steuerungen
//     (Spiegelung), nie zurueck an den Sender.
//     Ausnahmen: preset.saveRequest nur -> Desktop,
//     preset.saveResult nur -> Handy(s).
//   - audio nur Desktop -> Output.
//   - snapshot Desktop -> Output (nicht ans Handy);
//     bundle Desktop -> Output UND Handy(s) (Preset-Namen).
//   - status/state Output -> Steuerungen; preview Output ->
//     nur an msg.to (Client-ID), sonst alle Steuerungen.
//   - hello/ping/bye Steuerung -> Output (keine Spiegelung);
//     hello/bye vom Output -> Steuerungen.
//   - cache Desktop -> Handy(s) + Output (Speichern passiert
//     in handleCache; hier nur Weiterleitung).
//
// Unerlaubte Richtungen (z. B. cmd vom Output, audio vom
// Handy) werden verworfen und gezaehlt. Nie an den Sender.
func (r *relay) route(from *client, msg map[string]interface{}, payload []byte) {
	kind, _ := msg["kind"].(string)
	cmdType := cmdTypeOf(msg)
	droppable := kind == "audio" || kind == "status" || kind == "ping" || kind == "preview"
	toID, _ := msg["to"].(string)

	allowed := true
	switch kind {
	case "cmd":
		if !isController(from.role) {
			allowed = false
		}
		if cmdType == "preset.saveRequest" && from.role != "phone" {
			allowed = false
		}
		if cmdType == "preset.saveResult" && from.role != "desktop" {
			allowed = false
		}
	case "audio", "snapshot", "bundle", "cache":
		if from.role != "desktop" {
			allowed = false
		}
	case "state.request":
		if !isController(from.role) {
			allowed = false
		}
	case "status", "state", "preview":
		if from.role != "output" {
			allowed = false
		}
	case "hello", "ping", "bye", "detach":
		// beide Richtungen, Empfaenger unten
	default:
		allowed = false
	}
	if !allowed {
		r.droppedInvalid.Add(1)
		return
	}

	for _, c := range r.snapshotClients() {
		if c == from {
			continue
		}
		want := false
		switch {
		case cmdType == "preset.saveRequest":
			want = c.role == "desktop"
		case cmdType == "preset.saveResult":
			want = c.role == "phone"
		case kind == "audio" || kind == "snapshot" ||
			kind == "state.request" || cmdType == "state.request":
			// state.request geht nur ans Output, nie gespiegelt.
			want = c.role == "output"
		case kind == "bundle":
			want = c.role == "output" || c.role == "phone"
		case kind == "cache":
			want = c.role == "output" || c.role == "phone"
		case kind == "preview":
			if toID != "" {
				want = c.id == toID && isController(c.role)
			} else {
				want = isController(c.role)
			}
		case kind == "status" || kind == "state":
			want = isController(c.role)
		case kind == "hello" || kind == "ping" || kind == "bye" || kind == "detach":
			if from.role == "output" {
				want = kind != "ping" && isController(c.role)
			} else {
				want = c.role == "output"
			}
		case kind == "cmd":
			want = c.role == "output" || isController(c.role)
		}
		if want && c.enqueue(payload, droppable) {
			r.routed.Add(1)
		}
	}
}

// normalizeCacheForm nimmt beide Cache-Formen an und
// normalisiert auf die Vertragsform, damit Empfaenger nur
// eine Form kennen muessen:
//   - kind:"cache" + cmd.type:"cache.bundle" + msg.bundle
//   - kind:"cache.bundle" + msg.cache (Teil-B-Form)
//
// Weitergeleitet wird immer kind:"cache" mit cmd.type und
// Wert sowohl in msg.<feld> als auch in msg.cache.
func normalizeCacheForm(msg map[string]interface{}) bool {
	kind, _ := msg["kind"].(string)
	var field string
	switch kind {
	case "cache":
		field = strings.TrimPrefix(cmdTypeOf(msg), "cache.")
	case "cache.bundle", "cache.remotePresets", "cache.lock":
		field = strings.TrimPrefix(kind, "cache.")
	default:
		return false
	}
	if field != "bundle" && field != "remotePresets" && field != "lock" {
		return false
	}
	value, ok := msg[field]
	if !ok {
		value, ok = msg["cache"]
	}
	if !ok {
		value, ok = msg["value"]
	}
	if ok {
		msg[field] = value
		msg["cache"] = value
	}
	msg["kind"] = "cache"
	cmd, _ := msg["cmd"].(map[string]interface{})
	if cmd == nil {
		cmd = map[string]interface{}{}
	}
	cmd["type"] = "cache." + field
	msg["cmd"] = cmd
	return true
}

// handleCache speichert cache.bundle/cache.remotePresets/
// cache.lock vom Desktop im Zwischenspeicher (Datei + RAM),
// leitet an Handy+Output weiter und bestaetigt dem Desktop
// mit relay.cache. Wert steht in msg.bundle /
// msg.remotePresets / msg.lock (oder msg.cache/msg.value als
// Fallback) und wird roh (bytegenau) uebernommen.
func (r *relay) handleCache(from *client, msg map[string]interface{},
	rawFields map[string]json.RawMessage, payload []byte) {
	cmdType := cmdTypeOf(msg)
	field := strings.TrimPrefix(cmdType, "cache.")
	if field != "bundle" && field != "remotePresets" && field != "lock" {
		r.droppedInvalid.Add(1)
		return
	}
	value, ok := rawFields[field]
	if !ok {
		value, ok = rawFields["cache"]
	}
	if !ok {
		value, ok = rawFields["value"]
	}
	if !ok || len(value) == 0 {
		r.droppedInvalid.Add(1)
		return
	}
	ack := r.relayEvent("relay.cache")
	ack["address"] = "/fol/relay/cache"
	ack["what"] = cmdType

	r.cacheMu.Lock()
	next := r.cache
	switch field {
	case "bundle":
		next.Bundle = append(json.RawMessage(nil), value...)
	case "remotePresets":
		next.RemotePresets = append(json.RawMessage(nil), value...)
	case "lock":
		next.Lock = append(json.RawMessage(nil), value...)
	}
	if next.size() > maxCacheBytes {
		r.cacheMu.Unlock()
		ack["ok"] = false
		ack["error"] = "Zwischenspeicher zu gross (Limit 8 MB), nicht gespeichert"
		from.enqueue(marshalMsg(ack), false)
		return
	}
	next.CachedAt = time.Now().Format(time.RFC3339)
	r.cache = next
	var err error
	nowT := time.Now()
	if r.cacheWriteFailing &&
		nowT.Sub(r.cacheWriteLastTry) < 30*time.Second {
		// Backoff: RAM-Cache arbeitet weiter, kein
		// Schreibversuch/Warnung pro Empfang.
		r.cacheWriteSuppressed++
		err = r.cacheWriteLastErr
	} else {
		r.cacheWriteLastTry = nowT
		err = atomicWriteJSON(r.cachePath(), r.cache)
		if err != nil {
			if !r.cacheWriteFailing {
				fmt.Println("WARNUNG: Zwischenspeicher konnte nicht geschrieben werden (weitere Warnungen unterdrueckt, Retry alle 30 s):", err)
			} else {
				r.cacheWriteSuppressed++
			}
			r.cacheWriteFailing = true
			r.cacheWriteLastErr = err
		} else if r.cacheWriteFailing {
			fmt.Printf("Zwischenspeicher wieder schreibbar (%d Warnungen unterdrueckt).\n",
				r.cacheWriteSuppressed)
			r.cacheWriteFailing = false
			r.cacheWriteSuppressed = 0
			r.cacheWriteLastErr = nil
		}
	}
	r.cacheMu.Unlock()
	if err != nil {
		ack["ok"] = false
		ack["error"] = "Datei nicht schreibbar: " + err.Error()
	} else {
		ack["ok"] = true
		ack["cachedAt"] = next.CachedAt
	}
	from.enqueue(marshalMsg(ack), false)
	r.route(from, msg, payload)
}

// handleRelayCmd fuehrt Relay-eigene Befehle aus (kind
// "relay.cmd"), statt sie zu routen:
//   - Desktop (Loopback): pairing.regen, trust.revokeAll,
//     phone.disconnectAll -> Antwort relay.pairing/relay.trust
//     mit aktuellem Stand nur an den Desktop.
//   - Handy: trust.request -> Geraete-Token erzeugen, nur
//     SHA-256-Hash speichern, Token nur an dieses Handy.
func (r *relay) handleRelayCmd(from *client, msg map[string]interface{}) {
	cmdType := cmdTypeOf(msg)
	if from.role == "phone" && cmdType == "trust.request" {
		token := randomToken(32)
		hash := sha256Hex(token)
		r.trustMu.Lock()
		found := false
		for _, h := range r.trustHashes {
			if h == hash {
				found = true
			}
		}
		if !found {
			r.trustHashes = append(r.trustHashes, hash)
			// Deckel: aelteste Eintraege fallen raus.
			if len(r.trustHashes) > maxTrustedDevices {
				r.trustHashes = r.trustHashes[len(r.trustHashes)-maxTrustedDevices:]
			}
		}
		err := atomicWriteJSON(r.trustPath(), trustData{Hashes: r.trustHashes})
		count := len(r.trustHashes)
		r.trustMu.Unlock()
		reply := r.relayEvent("relay.trust")
		reply["address"] = "/fol/relay/trust"
		if err != nil {
			fmt.Println("WARNUNG: Vertrauens-Datei nicht schreibbar:", err)
			reply["trusted"] = false
			reply["error"] = "Datei nicht schreibbar: " + err.Error()
		} else {
			reply["trusted"] = true
			reply["deviceToken"] = token
		}
		reply["trustedCount"] = count
		from.enqueue(marshalMsg(reply), false)
		fmt.Printf("[%s] Vertrautes Geraet registriert: %s (gesamt %d)\n",
			time.Now().Format("15:04:05"), from.label, count)
		return
	}
	if from.role != "desktop" {
		r.droppedInvalid.Add(1)
		return
	}
	switch cmdType {
	case "pairing.regen":
		// Altes Token/Code sofort ungueltig. Verbundene Handys
		// bleiben verbunden (nur neue Pairings brauchen das
		// neue Token); Vertrauen bleibt bestehen.
		r.pairingMu.Lock()
		r.token = randomToken(24)
		r.code = randomCode()
		r.pairingMu.Unlock()
		reply := r.relayEvent("relay.pairing")
		reply["address"] = "/fol/relay/pairing"
		reply["pairing"] = r.pairingJSON()
		from.enqueue(marshalMsg(reply), false)
		fmt.Println("Pairing erneuert: alter QR-Code ungueltig.")
	case "trust.revokeAll":
		r.trustMu.Lock()
		r.trustHashes = []string{}
		err := atomicWriteJSON(r.trustPath(), trustData{Hashes: r.trustHashes})
		r.trustMu.Unlock()
		// Empfehlung umgesetzt: Widerruf trennt auch verbundene
		// Handys sofort, sonst bliebe ein widerrufenes Geraet
		// bis zur naechsten Trennung steuerfaehig.
		disconnected := r.disconnectPhones()
		reply := r.relayEvent("relay.trust")
		reply["address"] = "/fol/relay/trust"
		reply["trusted"] = false
		reply["trustedCount"] = 0
		reply["revoked"] = true
		reply["disconnectedPhones"] = disconnected
		if err != nil {
			reply["error"] = "Datei nicht schreibbar: " + err.Error()
		}
		from.enqueue(marshalMsg(reply), false)
		fmt.Printf("Vertrauen widerrufen, %d Handy(s) getrennt.\n", disconnected)
	case "phone.disconnectAll":
		disconnected := r.disconnectPhones()
		reply := r.relayEvent("relay.pairing")
		reply["address"] = "/fol/relay/pairing"
		reply["pairing"] = r.pairingJSON()
		reply["disconnectedPhones"] = disconnected
		from.enqueue(marshalMsg(reply), false)
		fmt.Printf("%d Handy(s) getrennt (Desktop-Befehl).\n", disconnected)
	case "spout.open":
		// Test 2 „SpoutBrowser-Output öffnen“: nur die
		// Loopback-Desktop-Rolle erreicht diesen Zweig
		// (Handy/Output fallen oben in droppedInvalid).
		// Startet den eigenen SpoutBrowser neu, wenn er
		// geschlossen wurde; Doppelstart wird ehrlich
		// abgelehnt (kein zweiter Sender).
		r.openSpout(from)
	case "relay.shutdown":
		// „⏻ Alles schließen“ (Phase 1.2): nur die
		// Loopback-Desktop-Rolle erreicht diesen Zweig
		// (Handy/Output fallen oben in droppedInvalid).
		// Asynchron, damit die Lese-Schleife des Desktops
		// nicht blockiert, während wir alle trennen.
		go r.shutdownAll()
	default:
		r.droppedInvalid.Add(1)
	}
}

// shutdownAll beendet Relay + eigenen SpoutBrowser-Child
// nach Desktop-Befehl. Reihenfolge: alle Steuerungen und
// den Output benachrichtigen (relay.shutdown), kurz
// flush-en lassen, dann nur den eigenen Child-Prozessbaum
// beenden, alle Verbindungen schließen, HTTP-Listener
// schließen. Danach kehrt Serve in main zurück und der
// Prozess endet mit Code 0. Resolume und fremde Chrome-/
// SpoutBrowser-Prozesse bleiben unangetastet; das
// Desktop-Fenster schließt sich selbst (window.close)
// oder meldet ehrlich, dass es manuell zu schließen ist.
func (r *relay) shutdownAll() {
	r.shutdownOnce.Do(func() {
		fmt.Println("Alles schließen (Desktop-Befehl): Relay, Output und Steuerung werden beendet. Resolume bleibt offen.")
		// Test 2: Notausgang. Haengt irgendetwas (taskkill,
		// Verbindung, Listener), endet der Prozess nach
		// 6 s trotzdem mit Code 0 — das Relay-Fenster geht
		// nachweislich zu (Start-Bat pausiert nur noch bei
		// Fehler). Resolume bleibt auch dann offen.
		time.AfterFunc(6*time.Second, func() {
			fmt.Println("Alles schließen: Notausgang nach 6 s — Relay endet jetzt.")
			os.Exit(0)
		})
		msg := r.relayEvent("relay.shutdown")
		msg["address"] = "/fol/relay/shutdown"
		msg["reason"] = "desktop"
		payload := marshalMsg(msg)
		for _, c := range r.snapshotClients() {
			c.enqueue(payload, false)
		}
		time.Sleep(400 * time.Millisecond)
		r.childMu.Lock()
		cmd := r.spoutCmd
		r.childMu.Unlock()
		killChildTree(cmd)
		for _, c := range r.snapshotClients() {
			c.close()
		}
		r.childMu.Lock()
		srv := r.httpSrv
		r.childMu.Unlock()
		if srv != nil {
			_ = srv.Close()
		}
	})
}

func (r *relay) disconnectPhones() int {
	n := 0
	for _, c := range r.snapshotClients() {
		if c.role == "phone" {
			c.close()
			n++
		}
	}
	return n
}

// floodOK: Token-Bucket pro Client, grosszuegig (600/s,
// Burst 1200), damit Audio/param.batch/Vorschau nie klemmen.
// Droppable Nachrichten (audio/preview/status/ping) fallen
// bei leerem Bucket statt zu schliessen; andere werden
// verworfen und erst bei anhaltender Flut (300 Treffer ohne
// 10 s Pause) wird die Verbindung geschlossen.
func (r *relay) floodOK(c *client, kind string) (pass bool, closeConn bool) {
	now := time.Now()
	if c.bucketLast.IsZero() {
		c.bucketTokens = 1200
		c.bucketLast = now
	}
	elapsed := now.Sub(c.bucketLast).Seconds()
	c.bucketTokens += elapsed * 600
	if c.bucketTokens > 1200 {
		c.bucketTokens = 1200
	}
	c.bucketLast = now
	if c.bucketTokens >= 1 {
		c.bucketTokens--
		return true, false
	}
	c.dropped.Add(1)
	if kind == "audio" || kind == "preview" || kind == "status" || kind == "ping" {
		return false, false
	}
	if now.Sub(c.lastFloodStrike) > 10*time.Second {
		c.floodStrikes = 0
	}
	c.lastFloodStrike = now
	c.floodStrikes++
	if c.floodStrikes >= 300 {
		fmt.Printf("[%s] Verbindung wegen Nachrichtenflut geschlossen: %s (%s)\n",
			now.Format("15:04:05"), c.label, c.role)
		return false, true
	}
	return false, false
}

// handleMessage verarbeitet eine Textnachricht. Rueckgabe
// true = Verbindung schliessen (zu viel Ungueltiges/Flut).
func (r *relay) handleMessage(from *client, raw []byte) bool {
	var msg map[string]interface{}
	if err := json.Unmarshal(raw, &msg); err != nil {
		return r.invalidStrike(from)
	}
	if fol, _ := msg["fol"].(float64); fol != 1 {
		return r.invalidStrike(from)
	}
	kind, _ := msg["kind"].(string)
	if kind == "" || (strings.HasPrefix(kind, "relay.") && kind != "relay.cmd") {
		// Relay-Ereignisse kann kein Client faelschen;
		// relay.cmd ist der einzige erlaubte Client-Befehl
		// an das Relay selbst.
		return r.invalidStrike(from)
	}
	if pass, closeConn := r.floodOK(from, kind); !pass {
		return closeConn
	}
	// Beide Cache-Formen auf die Vertragsform normalisieren
	// (kind:"cache" + cmd.type), bevor gestempelt/geroutet wird.
	if normalizeCacheForm(msg) {
		kind = "cache"
	}
	// Herkunft/Sequenz/Zeit/Adresse stempelt das Relay aus der
	// Verbindung, nie aus dem Payload (kein Spoofing).
	msg["address"] = addressFor(msg)
	msg["origin"] = map[string]interface{}{
		"role": from.role, "id": from.id, "label": from.label}
	msg["from"] = from.role
	msg["id"] = from.id
	msg["relaySeq"] = r.seq.Add(1)
	msg["relayTs"] = time.Now().UnixMilli()
	if mid, _ := msg["mid"].(string); mid == "" {
		msg["mid"] = fmt.Sprintf("%s:%d", from.id, msg["relaySeq"])
	}
	from.lastSeen.Store(time.Now().UnixMilli())
	from.lastAddress.Store(msg["address"].(string))

	if from.role == "output" && kind == "status" {
		if st, ok := msg["status"].(map[string]interface{}); ok {
			r.mu.Lock()
			r.lastStatus = st
			r.lastStatusAt = time.Now()
			r.mu.Unlock()
		}
	}
	if from.role == "output" && (kind == "state" || kind == "hello") {
		meta := map[string]interface{}{"kind": kind}
		if st, ok := msg["status"].(map[string]interface{}); ok {
			meta["status"] = st
		}
		if snap, ok := msg["snapshot"].(map[string]interface{}); ok {
			meta["activePreset"] = snap["activePreset"]
			meta["activeSlot"] = snap["activeSlot"]
			meta["live"] = snap["live"]
		}
		r.mu.Lock()
		r.lastStateMeta = meta
		r.mu.Unlock()
	}

	payload := marshalMsg(msg)
	// Ack an den Sender (nur Steuerungs-Befehle): damit weiss
	// die Steuerung die relaySeq ihres Befehls und kann
	// Reports, die aelter sind als die eigene Aenderung,
	// erkennen statt von ihnen ueberschrieben zu werden.
	if kind == "cmd" || kind == "cache" || kind == "bundle" ||
		kind == "snapshot" {
		from.enqueue(marshalMsg(map[string]interface{}{
			"fol": 1, "v": 1, "kind": "relay.ack",
			"address":  "/fol/relay/ack",
			"mid":      msg["mid"],
			"ackSeq":   msg["relaySeq"],
			"relaySeq": msg["relaySeq"],
			"origin": map[string]interface{}{
				"role": "relay", "id": "relay", "label": "Relay"},
		}), true)
	}
	switch kind {
	case "relay.cmd":
		r.handleRelayCmd(from, msg)
	case "cache":
		if from.role != "desktop" {
			r.droppedInvalid.Add(1)
			break
		}
		var rawFields map[string]json.RawMessage
		_ = json.Unmarshal(raw, &rawFields)
		r.handleCache(from, msg, rawFields, payload)
	default:
		r.route(from, msg, payload)
	}

	// Hello: Relay antwortet mit frischem relay.hello
	// (Clientliste, Cache, Pairing nur Desktop), damit eine
	// (wieder)verbindende Steuerung den Stand kennt, noch
	// bevor der Output selbst antwortet. Das Hello geht
	// trotzdem geroutet an den Output (Zustand anfordern).
	// Test 2: pro Verbindung hoechstens 1 relay.hello/s.
	// Vorher antwortete der Output auf relay.hello mit
	// hello und das Relay darauf wieder mit relay.hello —
	// Endlosschleife (~24/s) mit State-Report pro Runde,
	// die in der Steuerung die Preset-Liste staendig neu
	// aufbaute und Klicks schluckte (Preset-Klick-Bug).
	if kind == "hello" {
		now := time.Now()
		if now.Sub(from.lastHelloAt) >= time.Second {
			from.lastHelloAt = now
			from.enqueue(marshalMsg(r.helloFor(from)), false)
		}
	}
	return false
}

func (r *relay) invalidStrike(from *client) bool {
	r.droppedInvalid.Add(1)
	from.invalidStrikes++
	if from.invalidStrikes >= maxInvalidStrikes {
		fmt.Printf("[%s] Verbindung wegen %d ungueltiger Nachrichten geschlossen: %s (%s)\n",
			time.Now().Format("15:04:05"), from.invalidStrikes, from.label, from.role)
		return true
	}
	return false
}

// --- Zufall / Vergleich ---

func randomToken(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand darf nicht fehlschlagen
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func randomCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		panic(err)
	}
	return fmt.Sprintf("%06d", n.Int64())
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// constTimeEqual vergleicht ueber Hashes (keine Laengen-/
// Praefix-Leaks ueber die Laufzeit).
func constTimeEqual(a, b string) bool {
	ha := sha256.Sum256([]byte(a))
	hb := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(ha[:], hb[:]) == 1
}

func (r *relay) isTrustedToken(presented string) bool {
	if presented == "" {
		return false
	}
	hash := sha256Hex(presented)
	r.trustMu.Lock()
	defer r.trustMu.Unlock()
	for _, h := range r.trustHashes {
		if constTimeEqual(h, hash) {
			return true
		}
	}
	return false
}

// --- Auth-Drosselung pro IP (nur Handy-Auth) ---

func (r *relay) authBlocked(ip string) bool {
	r.authMu.Lock()
	defer r.authMu.Unlock()
	st, ok := r.authFails[ip]
	return ok && time.Now().Before(st.blockedUntil)
}

func (r *relay) authFailed(ip string) {
	r.authMu.Lock()
	defer r.authMu.Unlock()
	st, ok := r.authFails[ip]
	if !ok {
		st = &authState{}
		r.authFails[ip] = st
	}
	st.fails++
	if st.fails >= authFailLimit {
		st.blockedUntil = time.Now().Add(authBlockDuration)
		st.fails = 0
		fmt.Printf("[%s] Handy-Auth von %s nach %d Fehlversuchen fuer %s gesperrt.\n",
			time.Now().Format("15:04:05"), ip, authFailLimit, authBlockDuration)
	}
}

func (r *relay) authSucceeded(ip string) {
	r.authMu.Lock()
	defer r.authMu.Unlock()
	delete(r.authFails, ip)
}

// --- LAN-IP-Auswahl ---

var virtualIfaceHints = []string{
	"vethernet", "hyper-v", "vmware", "virtualbox", "vbox",
	"vmnet", "tailscale", "wsl", "docker", "virtual",
	"loopback", "bluetooth",
}

func isPrivateIPv4(ip net.IP) bool {
	ip4 := ip.To4()
	if ip4 == nil {
		return false
	}
	switch {
	case ip4[0] == 10:
		return true
	case ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31:
		return true
	case ip4[0] == 192 && ip4[1] == 168:
		return true
	}
	return false
}

// lanCandidates listet private IPv4-Adressen, virtuelle
// Adapter gefiltert (PC-Hotspot 192.168.137.1 bleibt, auch
// wenn der Adapter "Virtual" heisst), wahrscheinlichste
// zuerst. Panel 11 zeigt alle als waehlbare QR-Codes.
func lanCandidates(port int, token string) []map[string]interface{} {
	type cand struct {
		ip, iface string
		score     int
	}
	var cands []cand
	ifaces, err := net.Interfaces()
	if err != nil {
		return []map[string]interface{}{}
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		nameLower := strings.ToLower(iface.Name)
		virtual := false
		for _, hint := range virtualIfaceHints {
			if strings.Contains(nameLower, hint) {
				virtual = true
				break
			}
		}
		for _, addr := range addrs {
			ipnet, ok := addr.(*net.IPNet)
			if !ok || !isPrivateIPv4(ipnet.IP) {
				continue
			}
			ip := ipnet.IP.To4().String()
			hotspot := ip == "192.168.137.1"
			if virtual && !hotspot {
				continue
			}
			score := 0
			switch {
			case hotspot:
				score = 70
			case strings.HasPrefix(ip, "192.168."):
				score = 100
			case strings.HasPrefix(ip, "10."):
				score = 80
			default: // 172.16/12
				score = 60
			}
			if strings.Contains(nameLower, "wi-fi") ||
				strings.Contains(nameLower, "wlan") ||
				strings.Contains(nameLower, "wireless") {
				score += 10
			}
			if strings.Contains(nameLower, "ethernet") {
				score += 5
			}
			cands = append(cands, cand{ip: ip, iface: iface.Name, score: score})
		}
	}
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].score != cands[j].score {
			return cands[i].score > cands[j].score
		}
		return cands[i].ip < cands[j].ip
	})
	out := []map[string]interface{}{}
	for _, c := range cands {
		u := fmt.Sprintf("http://%s:%d/?handy=1", c.ip, port)
		if token != "" {
			u += "&token=" + url.QueryEscape(token)
		}
		out = append(out, map[string]interface{}{
			"ip": c.ip, "url": u, "iface": c.iface})
	}
	return out
}

// --- WebSocket (RFC 6455, nur was wir brauchen) ---

func wsAcceptKey(key string) string {
	h := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	return base64.StdEncoding.EncodeToString(h[:])
}

func wsWriteFrame(w io.Writer, opcode byte, payload []byte) error {
	var hdr []byte
	l := len(payload)
	switch {
	case l < 126:
		hdr = []byte{0x80 | opcode, byte(l)}
	case l < 65536:
		hdr = []byte{0x80 | opcode, 126, byte(l >> 8), byte(l)}
	default:
		hdr = make([]byte, 10)
		hdr[0] = 0x80 | opcode
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:], uint64(l))
	}
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

var errBinaryMessage = errors.New("binary message")

// wsReadMessage liest eine komplette Textnachricht inkl.
// Fragmentierung; Ping wird mit Pong beantwortet. Jede
// Aktivitaet (auch Pong) verlaengert die Lesefrist, tote
// Clients fallen so nach ~12 s. Client-Frames muessen
// maskiert sein (RFC 6455), RSV-Bits und kaputte
// Control-Frames schliessen die Verbindung.
func wsReadMessage(c *client) ([]byte, error) {
	var assembled []byte
	discardingBinary := false
	for {
		_ = c.conn.SetReadDeadline(time.Now().Add(readDeadline))
		hdr := make([]byte, 2)
		if _, err := io.ReadFull(c.br, hdr); err != nil {
			return nil, err
		}
		fin := hdr[0]&0x80 != 0
		if hdr[0]&0x70 != 0 {
			return nil, errors.New("RSV bits set")
		}
		opcode := hdr[0] & 0x0f
		masked := hdr[1]&0x80 != 0
		if !masked {
			return nil, errors.New("unmasked client frame")
		}
		length := uint64(hdr[1] & 0x7f)
		switch length {
		case 126:
			b := make([]byte, 2)
			if _, err := io.ReadFull(c.br, b); err != nil {
				return nil, err
			}
			length = uint64(binary.BigEndian.Uint16(b))
		case 127:
			b := make([]byte, 8)
			if _, err := io.ReadFull(c.br, b); err != nil {
				return nil, err
			}
			length = binary.BigEndian.Uint64(b)
		}
		if length > maxMessageBytes {
			return nil, errors.New("message too large")
		}
		if opcode >= 0x8 && (!fin || length > 125) {
			return nil, errors.New("bad control frame")
		}
		var mask [4]byte
		if _, err := io.ReadFull(c.br, mask[:]); err != nil {
			return nil, err
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return nil, err
		}
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
		c.lastSeen.Store(time.Now().UnixMilli())
		switch opcode {
		case 0x9: // ping -> pong
			c.writeMu.Lock()
			_ = c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			_ = wsWriteFrame(c.conn, 0xA, payload)
			c.writeMu.Unlock()
			continue
		case 0xA: // pong
			continue
		case 0x8: // close
			return nil, io.EOF
		case 0x1: // text
			if discardingBinary {
				return nil, errors.New("text frame inside binary message")
			}
			assembled = append(assembled, payload...)
			if len(assembled) > maxMessageBytes {
				return nil, errors.New("message too large")
			}
			if fin {
				return assembled, nil
			}
		case 0x0: // continuation
			if discardingBinary {
				if fin {
					return nil, errBinaryMessage
				}
				continue
			}
			assembled = append(assembled, payload...)
			if len(assembled) > maxMessageBytes {
				return nil, errors.New("message too large")
			}
			if fin {
				return assembled, nil
			}
		case 0x2: // binary: Protokoll ist JSON-Text, verwerfen
			if fin {
				return nil, errBinaryMessage
			}
			discardingBinary = true
		default:
			return nil, fmt.Errorf("bad opcode %d", opcode)
		}
	}
}

var clientCounter atomic.Int64

func remoteIPOf(req *http.Request) net.IP {
	host, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		host = req.RemoteAddr
	}
	return net.ParseIP(host)
}

func isLoopbackReq(req *http.Request) bool {
	ip := remoteIPOf(req)
	return ip != nil && ip.IsLoopback()
}

func cleanLabel(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	if len(s) > 64 {
		s = s[:64]
	}
	return s
}

func (r *relay) serveWS(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	role := q.Get("role")
	if role != "desktop" && role != "output" && role != "phone" {
		http.Error(w, "role muss desktop, output oder phone sein", 400)
		return
	}
	ip := remoteIPOf(req)
	ipStr := ""
	if ip != nil {
		ipStr = ip.String()
	}
	loopback := ip != nil && ip.IsLoopback()
	trusted := false
	switch role {
	case "desktop", "output":
		// Rollenbindung: nur von diesem PC, nie aus dem LAN.
		if !loopback {
			http.Error(w, "desktop/output nur von diesem PC (127.0.0.1)", 403)
			return
		}
	case "phone":
		// Im LAN-Modus (oder von Nicht-Loopback) ist ein
		// gueltiges Sitzungs-Token, der 6-stellige Code oder
		// ein vertrautes Geraete-Token Pflicht. Ohne -lan
		// ist das Relay nur lokal erreichbar; ein lokales
		// Handy (Tests/Entwicklung) braucht dann nichts.
		if r.lan || !loopback {
			if r.authBlocked(ipStr) {
				http.Error(w, "Zu viele Fehlversuche, bitte kurz warten", 403)
				return
			}
			r.pairingMu.Lock()
			token, code := r.token, r.code
			r.pairingMu.Unlock()
			presentedToken := q.Get("token")
			presentedCode := q.Get("code")
			presentedTrust := q.Get("trust")
			switch {
			case presentedToken != "" && constTimeEqual(presentedToken, token):
			case presentedCode != "" && constTimeEqual(presentedCode, code):
			case presentedTrust != "" && r.isTrustedToken(presentedTrust):
				trusted = true
			default:
				r.authFailed(ipStr)
				http.Error(w, "Token/Code fehlt oder falsch", 403)
				return
			}
			r.authSucceeded(ipStr)
		}
	}
	if !strings.EqualFold(req.Header.Get("Upgrade"), "websocket") {
		http.Error(w, "WebSocket erwartet", 400)
		return
	}
	key := req.Header.Get("Sec-WebSocket-Key")
	if key == "" {
		http.Error(w, "Sec-WebSocket-Key fehlt", 400)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "Hijack nicht moeglich", 500)
		return
	}
	conn, brw, err := hj.Hijack()
	if err != nil {
		return
	}
	label := cleanLabel(q.Get("label"))
	if label == "" {
		label = role
	}
	id := cleanLabel(q.Get("id"))
	if id == "" {
		id = fmt.Sprintf("%s-%d", role, clientCounter.Add(1))
	}
	c := &client{
		id: id, role: role, label: label, remoteIP: ipStr,
		trusted: trusted, conn: conn, br: brw.Reader,
		sendQ: make(chan []byte, 256), done: make(chan struct{}),
		connectedAt: time.Now(), bucketTokens: 1200,
	}
	c.lastSeen.Store(time.Now().UnixMilli())
	c.lastAddress.Store("")

	// Private-Network-Access: HTTPS-Seite (GitHub Pages) darf so
	// zu ws://127.0.0.1 verbinden, soweit Chrome es zulaesst.
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + wsAcceptKey(key) + "\r\n" +
		"Access-Control-Allow-Origin: *\r\n" +
		"Access-Control-Allow-Private-Network: true\r\n\r\n"
	if _, err := conn.Write([]byte(resp)); err != nil {
		_ = conn.Close()
		return
	}

	// Registrieren. Zweiter Desktop/zweiter Output: neuester
	// gewinnt, alter bekommt relay.replaced und wird
	// geschlossen. Gleiches Handy (gleiche ID) ersetzt seine
	// alte Verbindung. Ersetzte Verbindungen loesen kein
	// peerGone aus (die Rolle ist ja weiter da).
	r.mu.Lock()
	var olds []*client
	for other := range r.clients {
		sameSingleton := (role == "desktop" || role == "output") && other.role == role
		samePhone := role == "phone" && other.role == "phone" && other.id == id
		if sameSingleton || samePhone {
			olds = append(olds, other)
			delete(r.clients, other)
		}
	}
	r.clients[c] = true
	r.mu.Unlock()
	for _, old := range olds {
		old.replaced.Store(true)
	}
	fmt.Printf("[%s] verbunden: %s (%s%s) – %s\n",
		time.Now().Format("15:04:05"), label, role,
		map[bool]string{true: ", vertraut", false: ""}[trusted],
		r.presenceLine())
	c.enqueue(marshalMsg(r.helloFor(c)), false)
	r.broadcastRelayEvent("relay.peerJoined", c)
	for _, old := range olds {
		msg := r.relayEvent("relay.replaced")
		msg["address"] = "/fol/relay/replaced"
		msg["peer"] = map[string]interface{}{
			"role": c.role, "id": c.id, "label": c.label}
		old.writeDirect(0x1, marshalMsg(msg))
		old.close()
		fmt.Printf("[%s] ersetzt: %s (%s) durch neuere Verbindung\n",
			time.Now().Format("15:04:05"), old.label, old.role)
	}

	go func() { // Writer + Server-Ping (Heartbeat)
		ticker := time.NewTicker(pingInterval)
		defer ticker.Stop()
		for {
			select {
			case payload := <-c.sendQ:
				c.writeMu.Lock()
				_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				err := wsWriteFrame(conn, 0x1, payload)
				c.writeMu.Unlock()
				if err != nil {
					c.close()
					return
				}
			case <-ticker.C:
				c.writeMu.Lock()
				_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				err := wsWriteFrame(conn, 0x9, []byte("fol"))
				c.writeMu.Unlock()
				if err != nil {
					c.close()
					return
				}
			case <-c.done:
				return
			}
		}
	}()

	for {
		raw, err := wsReadMessage(c)
		if err != nil {
			if errors.Is(err, errBinaryMessage) {
				if r.invalidStrike(c) {
					break
				}
				continue
			}
			break
		}
		if r.handleMessage(c, raw) {
			break
		}
	}
	r.mu.Lock()
	delete(r.clients, c)
	r.mu.Unlock()
	c.close()
	fmt.Printf("[%s] getrennt: %s (%s) – %s\n",
		time.Now().Format("15:04:05"), label, role, r.presenceLine())
	if !c.replaced.Load() {
		r.broadcastRelayEvent("relay.peerGone", c)
	}
}

func (r *relay) presenceLine() string {
	phones, desktop, output := presenceOf(r.snapshotClients())
	ja := func(b bool) string {
		if b {
			return "ja"
		}
		return "nein"
	}
	return fmt.Sprintf("Desktop: %s, Output: %s, Handys: %d",
		ja(desktop), ja(output), phones)
}

const statusPage = `<!doctype html><html lang="de"><head><meta charset="utf-8">
<title>Flower Relay – Status</title>
<style>body{font-family:system-ui,sans-serif;background:#0b0b14;color:#f2f0e9;margin:24px}
.card{background:rgba(255,255,255,.06);border:1px solid rgba(233,196,106,.5);border-radius:14px;padding:16px;margin:12px 0}
b{color:#f5d98b}code{color:#9be7ff}</style></head><body>
<h1>Flower of Life – Relay</h1><div id="out">lade …</div>
<script>
async function tick(){
 try{
  const s=await (await fetch('/api/status')).json();
  const st=s.lastOutputStatus||{};
  const ap=st.autoPlay||{};
  const cache=s.cache||{};
  let h='<div class="card"><b>'+s.relay+'</b> · Modus '+s.mode+
   ' · Port '+s.port+(s.lan?' · LAN an':' · nur dieser PC')+
   ' · läuft seit '+s.uptimeSec+' s · geroutet '+s.routed+'</div>';
  h+='<div class="card"><b>Clients ('+s.clients.length+')</b> · Desktop '+
   (s.desktopPresent?'ja':'nein')+' · Output '+(s.outputPresent?'ja':'nein')+
   ' · Handys '+s.phoneCount+'<br>'+
   (s.clients.map(c=>c.role+' · '+c.label+' · zuletzt <code>'+(c.lastAddress||'–')+'</code>').join('<br>')||'keine')+'</div>';
  h+='<div class="card"><b>Zwischenspeicher</b><br>Preset-Bundle '+
   (cache.hasBundle?'ja':'nein')+' · Fernbedienungs-Presets '+
   (cache.hasRemotePresets?'ja':'nein')+' · Schloss '+(cache.hasLock?'ja':'nein')+
   (cache.cachedAt?' · Stand '+cache.cachedAt:'')+
   '<br>Vertraute Geräte: '+s.trustedDevices+
   (s.lanIPs&&s.lanIPs.length?'<br>LAN-IPs: '+s.lanIPs.join(', '):'')+'</div>';
  h+='<div class="card"><b>Output</b><br>Preset: '+(st.preset||'–')+
   ' · Slot '+(st.slot||'–')+' · Aufbau '+(st.buildTarget===1?'an':'aus')+
   ' · AutoPlay '+(ap.playing?'läuft':ap.paused?'pausiert':'aus')+
   '<br>Ziel '+(st.width||'?')+' × '+(st.height||'?')+
   ' · Sender/Viewport '+((st.viewport&&st.viewport.w)||'?')+
   ' × '+((st.viewport&&st.viewport.h)||'?')+
   ' · '+(st.presentation||'')+
   ' · '+(st.fps||'?')+' fps · Audio '+(st.audioActive?'aktiv':'aus')+
   '<br>Letzte Änderung: '+((st.live&&st.live.lastOrigin)||'–')+
   ' · '+((st.live&&st.live.lastAddress)||'')+
   ((st.live&&st.live.dirty)?' · <b>geändert, nicht gespeichert</b>':'')+'</div>';
  document.getElementById('out').innerHTML=h;
 }catch(e){document.getElementById('out').textContent='Relay nicht erreichbar: '+e}
}
tick();setInterval(tick,1000);
</script></body></html>`

func findChrome() string {
	if runtime.GOOS != "windows" {
		return ""
	}
	candidates := []string{}
	for _, env := range []string{"ProgramFiles", "ProgramFiles(x86)", "LocalAppData"} {
		if base := os.Getenv(env); base != "" {
			candidates = append(candidates,
				filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe"))
		}
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	if p, err := exec.LookPath("chrome.exe"); err == nil {
		return p
	}
	return ""
}

// startSpout startet den eigenen SpoutBrowser-Output
// (1280x800, Praesentation wie beim Relay-Start) und
// merkt ihn als eigenen Child: Nur dieser darf bei
// „Alles schließen“ beendet werden, und „SpoutBrowser-
// Output öffnen“ erkennt daran den Doppelstart.
// Rueckgabe true = Prozess gestartet.
func (r *relay) startSpout(exeDir string, port int, presentation, spoutPath string) bool {
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	outputURL := base + "/?output=1&relay=1&w=1280&h=800"
	if presentation == "alpha" {
		outputURL += "&alpha=1&bg=none"
	}
	if spoutPath == "" {
		spoutPath = filepath.Join(exeDir, "SpoutBrowser.exe")
	}
	if _, err := os.Stat(spoutPath); err != nil {
		fmt.Println("SpoutBrowser.exe nicht gefunden neben dem Relay:", spoutPath)
		fmt.Println("Output-URL von Hand in SpoutBrowser laden:", outputURL)
		return false
	}
	// Bewiesene Flags der Startdatei
	// start-spoutbrowser-flower-steuerung-1zu1-ohne-leiste.bat.
	// Wichtig (2026-12-30, Sender war 2002x1730): Die Flags
	// allein setzen keine Fenstergröße — exakt 1280x800 war
	// früher das aus Panel 11 geöffnete Output-Fenster.
	// Das Relay setzt das Hauptfenster darum selbst exakt
	// auf 1280x800 Client-Bereich (fitSpoutWindow).
	// Test 2: KEIN --always-on-top mehr (Alexander muss
	// das Fenster verdecken koennen, kein dritter
	// Bildschirm). Die vier Anti-Verdeckungs-Flags
	// bleiben; verdeckt gemessen 34 fps (Handstart),
	// der Output-Watchdog in der App soll das auf ~60
	// heben — Geraete-Beweis steht aus, Test 1 mit
	// --always-on-top bleibt A/B-Rueckfall.
	cmd := exec.Command(spoutPath,
		"--transparent-painting-enabled",
		"--off-screen-frame-rate=60",
		"--multi-threaded-message-loop",
		"--force-device-scale-factor=1",
		"--hide-controls",
		"--disable-features=CalculateNativeWinOcclusion",
		"--disable-backgrounding-occluded-windows",
		"--disable-renderer-backgrounding",
		"--disable-background-timer-throttling",
		"--cache-path=cache-flower-of-life",
		"--url="+outputURL)
	cmd.Dir = filepath.Dir(spoutPath)
	prepareChild(cmd)
	if err := cmd.Start(); err != nil {
		fmt.Println("SpoutBrowser-Start fehlgeschlagen:", err)
		return false
	}
	fmt.Println("SpoutBrowser-Output gestartet, Fenster wird auf exakt 1280x800 gesetzt (nicht bedienen).")
	r.childMu.Lock()
	r.spoutCmd = cmd
	r.childMu.Unlock()
	r.spoutExited.Store(false)
	go func() {
		_ = cmd.Wait()
		r.spoutExited.Store(true)
		fmt.Println("SpoutBrowser-Output beendet (Fenster geschlossen?). Neu öffnen: Button „SpoutBrowser-Output öffnen“ in Panel 11 der Steuerung.")
	}()
	go fitSpoutWindow(cmd.Process.Pid, 1280, 800)
	return true
}

// spoutRunning: eigener SpoutBrowser-Prozess laeuft noch
// oder ein Output ist verbunden (auch fremd gestartet) —
// dann kein zweiter Sender.
func (r *relay) spoutRunning() (bool, string) {
	for _, c := range r.snapshotClients() {
		if c.role == "output" {
			return true, "Output ist bereits verbunden"
		}
	}
	r.childMu.Lock()
	cmd := r.spoutCmd
	r.childMu.Unlock()
	if cmd != nil && cmd.Process != nil && !r.spoutExited.Load() {
		return true, "SpoutBrowser läuft bereits"
	}
	return false, ""
}

// openSpout (Test 2, nur Loopback-Desktop): startet den
// SpoutBrowser neu, wenn er geschlossen wurde. Antwort
// relay.spout nur an den Desktop, ehrlich ok/Fehler.
func (r *relay) openSpout(from *client) {
	reply := r.relayEvent("relay.spout")
	reply["address"] = "/fol/relay/spout/open"
	if running, why := r.spoutRunning(); running {
		reply["ok"] = false
		reply["error"] = why + " — kein zweiter Sender gestartet."
		fmt.Println("SpoutBrowser-Öffnen abgelehnt:", why)
		from.enqueue(marshalMsg(reply), false)
		return
	}
	if r.startSpout(r.launchExeDir, r.port,
		r.launchPresentation, r.launchSpoutPath) {
		reply["ok"] = true
		fmt.Println("SpoutBrowser per Desktop-Button neu gestartet.")
	} else {
		reply["ok"] = false
		reply["error"] = "SpoutBrowser.exe nicht gefunden oder Start fehlgeschlagen (siehe Relay-Fenster)."
	}
	from.enqueue(marshalMsg(reply), false)
}

// launch startet Output (immer) und, falls withControl,
// die Desktop-Steuerung in Chrome. Handy-Modus: nur Output,
// kein Chrome-Fenster (Pairing-Code steht im Statusfenster).
func (r *relay) launch(exeDir string, port int, presentation, spoutPath, chromePath string, localControl, withControl bool) {
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	// Steuerung standardmäßig von der Veröffentlichungs-
	// adresse /remote/ (gleiche Herkunft wie Pages, eigene
	// Presets da, Updates ohne Download). Output bleibt
	// lokal eingebettet im SpoutBrowser. --local-control
	// öffnet stattdessen die lokale Steuerung (Notfall,
	// falls die Online-Adresse nicht erreichbar ist).
	controlURL := "https://alexanderpeschkagit.github.io/flower-of-life-animator/remote/?steuerung=1&relay=1"
	if localControl {
		controlURL = base + "/?steuerung=1&relay=1"
	}
	r.startSpout(exeDir, port, presentation, spoutPath)

	if !withControl {
		fmt.Println("Handy-Modus: keine Desktop-Steuerung. Handy per Code/IP oben verbinden.")
		return
	}
	time.Sleep(1200 * time.Millisecond)
	if chromePath == "" {
		chromePath = findChrome()
	}
	if chromePath != "" {
		cmd := exec.Command(chromePath, "--new-window",
			"--window-size=1500,950", controlURL)
		if err := cmd.Start(); err != nil {
			fmt.Println("Chrome-Start fehlgeschlagen:", err)
			fmt.Println("Steuerung von Hand öffnen:", controlURL)
		} else {
			fmt.Println("Desktop-Steuerung in Chrome geöffnet:", controlURL)
		}
	} else if runtime.GOOS == "windows" {
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", controlURL).Start()
		fmt.Println("Steuerung im Standardbrowser geöffnet:", controlURL)
	} else {
		fmt.Println("Steuerung von Hand öffnen:", controlURL)
	}
}

var appVersionPatterns = []*regexp.Regexp{
	regexp.MustCompile(`name="fol-version"\s+content="([^"]+)"`),
	regexp.MustCompile(`data-fol-version="([^"]+)"`),
	regexp.MustCompile(`APP_VERSION\s*=\s*"([^"]+)"`),
}

func extractAppVersion(app []byte) string {
	for _, re := range appVersionPatterns {
		if m := re.FindSubmatch(app); m != nil {
			return string(m[1])
		}
	}
	return ""
}

func main() {
	port := flag.Int("port", 8765, "Port des Relays")
	lan := flag.Bool("lan", false, "auch im LAN erreichbar (Handy); Token/Code werden erzeugt")
	tokenFlag := flag.String("token", "", "Sitzungs-Token fest vorgeben (nur Test/Override)")
	codeFlag := flag.String("code", "", "6-stelliger Code fest vorgeben (nur Test/Override)")
	mode := flag.String("mode", "desktop", "desktop = Output + Chrome-Steuerung, handy = nur Output (kein Chrome), none = nur Relay (Tests)")
	stateDirFlag := flag.String("state-dir", "", "Ordner fuer Zwischenspeicher/Vertrauen (Standard: Ordner der EXE)")
	noLaunch := flag.Bool("no-launch", false, "SpoutBrowser/Chrome nicht automatisch starten (wie -mode none)")
	presentation := flag.String("presentation", "alpha", "Output-Darstellung: alpha (transparent, premultipliziert) oder black (Schwarz/Add)")
	spoutPath := flag.String("spoutbrowser", "", "Pfad zu SpoutBrowser.exe (Standard: neben dem Relay)")
	chromePath := flag.String("chrome", "", "Pfad zu chrome.exe")
	appFile := flag.String("app-file", "", "index.html von Platte statt eingebettet (nur Entwicklung)")
	localControl := flag.Bool("local-control", false, "Steuerung lokal öffnen statt von der /remote/-Veröffentlichungsadresse")
	flag.Parse()

	if *mode != "desktop" && *mode != "handy" && *mode != "none" {
		fmt.Println("Ungültiger -mode:", *mode, "(desktop, handy oder none)")
		os.Exit(2)
	}
	if *presentation != "alpha" && *presentation != "black" {
		fmt.Println("Ungültige -presentation:", *presentation, "(alpha oder black)")
		os.Exit(2)
	}
	if *port < 1 || *port > 65535 {
		fmt.Println("Ungültiger -port:", *port)
		os.Exit(2)
	}
	effectiveMode := *mode
	if *noLaunch {
		effectiveMode = "none"
	}
	if *codeFlag != "" {
		if len(*codeFlag) != 6 {
			fmt.Println("Ungültiger -code: muss 6-stellig sein")
			os.Exit(2)
		}
		for _, ch := range *codeFlag {
			if ch < '0' || ch > '9' {
				fmt.Println("Ungültiger -code: nur Ziffern")
				os.Exit(2)
			}
		}
	}
	token := *tokenFlag
	if token == "" {
		token = randomToken(24) // 24 Byte Zufall, base64url
	}
	code := *codeFlag
	if code == "" {
		code = randomCode()
	}

	exe, _ := os.Executable()
	exeDir := filepath.Dir(exe)
	stateDir := *stateDirFlag
	if stateDir == "" {
		stateDir = exeDir
	}
	if !dirWritable(stateDir) {
		fb := fallbackStateDir()
		if fb != "" && fb != stateDir && dirWritable(fb) {
			fmt.Printf("Hinweis: Ordner %s nicht beschreibbar - Zwischenspeicher/Vertrauen in %s. \n",
				stateDir, fb)
			stateDir = fb
		} else {
			fmt.Println("WARNUNG: state-dir nicht beschreibbar:", stateDir)
		}
	}

	app := embeddedApp
	if *appFile != "" {
		b, err := os.ReadFile(*appFile)
		if err != nil {
			fmt.Println("app-file nicht lesbar:", err)
			os.Exit(2)
		}
		app = b
	}
	// appHash immer aus der tatsaechlich servierten Datei
	// (eingebettet oder -app-file), damit die Versionswarnung
	// der Desktop-Steuerung stimmt.
	sum := sha256.Sum256(app)
	fullHash := hex.EncodeToString(sum[:])
	r := &relay{
		clients: map[*client]bool{}, startedAt: time.Now(),
		port: *port, lan: *lan, mode: effectiveMode,
		stateDir: stateDir, token: token, code: code,
		appHash: fullHash[:16], appSha256: fullHash,
		appVersion: extractAppVersion(app), appBytes: len(app),
		authFails: map[string]*authState{},
	}
	// Persistenz laden (korrupt = ignorieren + melden, s. o.).
	// Nie mit leer ueberschreiben, bevor gelesen wurde: Es wird
	// nur bei echten Updates geschrieben.
	var loadedCache cacheData
	if loadJSONFile(r.cachePath(), &loadedCache) {
		if loadedCache.size() <= maxCacheBytes {
			r.cache = loadedCache
		} else {
			fmt.Println("WARNUNG: Zwischenspeicher-Datei ueber 8 MB, wird ignoriert.")
		}
	}
	var loadedTrust trustData
	if loadJSONFile(r.trustPath(), &loadedTrust) {
		for _, h := range loadedTrust.Hashes {
			if len(h) == 64 {
				r.trustHashes = append(r.trustHashes, h)
			}
		}
	}
	if r.trustHashes == nil {
		r.trustHashes = []string{}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", r.serveWS)
	loopbackOnly := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, req *http.Request) {
			if !isLoopbackReq(req) {
				http.Error(w, "Nur von diesem PC erreichbar", 403)
				return
			}
			next(w, req)
		}
	}
	mux.HandleFunc("/api/status", loopbackOnly(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
		_ = json.NewEncoder(w).Encode(r.statusJSON())
	}))
	mux.HandleFunc("/status", loopbackOnly(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, statusPage)
	}))
	mux.HandleFunc("/healthz", loopbackOnly(func(w http.ResponseWriter, req *http.Request) {
		_, _ = io.WriteString(w, "ok\n")
	}))
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" && req.URL.Path != "/index.html" {
			http.NotFound(w, req)
			return
		}
		if req.Method != http.MethodGet && req.Method != http.MethodHead {
			http.Error(w, "Nur GET", 405)
			return
		}
		// Aus dem LAN nur die Handy-Seite: Output-/Steuerungs-
		// Oberflaeche gibt es nur auf diesem PC.
		if !isLoopbackReq(req) {
			q := req.URL.Query()
			if q.Get("output") == "1" || q.Get("steuerung") == "1" || q.Get("control") == "1" {
				http.Error(w, "Output/Steuerung nur von diesem PC, Handy-Seite: /?handy=1", 403)
				return
			}
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		_, _ = w.Write(app)
	})

	bind := "127.0.0.1"
	if *lan {
		bind = "0.0.0.0"
	}
	addr := fmt.Sprintf("%s:%d", bind, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Printf("FEHLER: Relay kann Port %d nicht öffnen (%v).\n", *port, err)
		fmt.Println("Laeuft das Relay schon? Altes Relay-Fenster schliessen und erneut starten,")
		fmt.Println("oder einen anderen Port waehlen, z. B. flower-relay.exe -port 8766")
		os.Exit(2)
	}

	fmt.Println("==================================================")
	fmt.Println(" Flower of Life Relay –", relayVersion)
	fmt.Println("==================================================")
	fmt.Printf(" Modus:          %s (desktop = Output+Steuerung, handy = nur Output, none = nur Relay)\n", effectiveMode)
	fmt.Printf(" Statusfenster:  http://127.0.0.1:%d/status\n", *port)
	if effectiveMode == "desktop" {
		fmt.Println(" Steuerung:      https://alexanderpeschkagit.github.io/flower-of-life-animator/remote/?steuerung=1&relay=1")
		fmt.Printf(" Steuerung lokal (Notfall): http://127.0.0.1:%d/?steuerung=1&relay=1\n", *port)
	}
	fmt.Printf(" Output:         http://127.0.0.1:%d/?output=1&relay=1&w=1280&h=800%s\n",
		*port, map[string]string{"alpha": "&alpha=1&bg=none", "black": ""}[*presentation])
	fmt.Printf(" App serviert:   %d Bytes, SHA256-Anfang %s%s\n", len(app), r.appHash,
		map[bool]string{true: ", Version " + r.appVersion, false: ""}[r.appVersion != ""])
	r.cacheMu.Lock()
	fmt.Printf(" Zwischenspeicher: Bundle %s, Fernbedienungs-Presets %s, Schloss %s%s (%s)\n",
		jaNein(len(r.cache.Bundle) > 0), jaNein(len(r.cache.RemotePresets) > 0),
		jaNein(len(r.cache.Lock) > 0),
		map[bool]string{true: ", Stand " + r.cache.CachedAt, false: ""}[r.cache.CachedAt != ""],
		r.cachePath())
	r.cacheMu.Unlock()
	fmt.Printf(" Vertraute Geraete: %d\n", len(r.trustHashes))
	if *lan {
		fmt.Println("--------------------------------------------------")
		fmt.Println(" HANDY VERBINDEN (WLAN/Hotspot):")
		fmt.Println(" Weg: QR-Code in Panel 11 der Desktop-Steuerung scannen.")
		fmt.Printf(" Notfall-Code (nur Handy-Modus ohne Desktop): %s\n", code)
		cands := lanCandidates(*port, token)
		if len(cands) == 0 {
			fmt.Println(" Keine LAN-IP gefunden. WLAN/Hotspot am PC an?")
		}
		for _, cand := range cands {
			fmt.Printf("  %s  (%s)\n", cand["url"], cand["iface"])
		}
		fmt.Println(" Der QR-Code enthaelt alles – kein Code-Eingeben noetig.")
		fmt.Println(" Windows-Firewall kann fragen: nur \"Privates Netzwerk\" erlauben,")
		fmt.Println(" nicht \"Oeffentliches Netzwerk\". Verbindet sich das Handy nicht,")
		fmt.Println(" kann das WLAN Geraete voneinander trennen (Client-Isolation):")
		fmt.Println(" dann PC-Hotspot oder Handy-Hotspot benutzen.")
	} else {
		fmt.Println(" Nur dieser PC (127.0.0.1), kein LAN, keine Firewall-Freigabe nötig.")
		fmt.Println(" Fuer Handy: Startdatei mit LAN benutzen (start-flower-phase1.bat).")
	}
	fmt.Println(" Dieses Fenster offen lassen. Strg+C beendet das Relay.")
	fmt.Println("--------------------------------------------------")

	// Test 2: Startparameter merken fuer „SpoutBrowser-
	// Output öffnen“ (auch im none-Modus, Tests).
	r.launchExeDir = exeDir
	r.launchPresentation = *presentation
	r.launchSpoutPath = *spoutPath
	if effectiveMode != "none" {
		go r.launch(exeDir, *port, *presentation, *spoutPath, *chromePath,
			*localControl, effectiveMode == "desktop")
	}
	srv := &http.Server{Handler: mux}
	r.childMu.Lock()
	r.httpSrv = srv
	r.childMu.Unlock()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Println("Relay-Fehler:", err)
		os.Exit(1)
	}
}

func jaNein(b bool) string {
	if b {
		return "ja"
	}
	return "nein"
}
