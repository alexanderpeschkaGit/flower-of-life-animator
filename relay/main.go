// Flower of Life Relay – Phase 0 (Desktop-Beweis)
//
// Kleines lokales Programm auf dem Windows-PC: vermittelt per
// WebSocket zwischen Desktop-Steuerung (Chrome) und reinem Output
// (SpoutBrowser, exakt 1280x800). Nur Standardbibliothek, eine
// einzige EXE, nichts zu installieren.
//
// Protokoll: docs/fernbedienung-protokoll.md (OSC-kompatible
// Adressen /fol/..., WebSocket ist nur der erste Transport).
// Das Relay interpretiert die Szene nicht: Es routet, stempelt
// Herkunft (origin) aus der registrierten Verbindung, vergibt
// eine laufende Nummer und zeigt verbundene Clients im
// Statusfenster (Konsole + http://127.0.0.1:<port>/status).
//
// Sicherheit Phase 0: Bind nur 127.0.0.1 (kein LAN, keine
// Firewall-Freigabe nötig). --lan ist für Phase 1 (Handy)
// vorbereitet und verlangt dann ein Token (--token).
package main

import (
	"bufio"
	"bytes"
	"crypto/sha1"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed app/index.html
var embeddedApp []byte

const relayVersion = "Phase 0 · Relay 0.4 Vorschau Vollauflösung · 2026-12-30"
const maxMessageBytes = 4 << 20 // Preset-Bundle + Snapshot passen locker

// OSC-kompatible Adressen je Nachrichtentyp/Kommando.
// Dieselbe Tabelle steht in index.html (fol-output.js) und in
// docs/fernbedienung-protokoll.md; tests/ prueft Gleichheit.
var cmdAddresses = map[string]string{
	"preset.transition":  "/fol/preset/transition",
	"preset.loadSlot":    "/fol/preset/loadSlot",
	"preset.saveRequest": "/fol/preset/saveRequest", // Phase 2, nur vorbereitet
	"preset.saveResult":  "/fol/preset/saveResult",  // Phase 2, nur vorbereitet
	"build":              "/fol/build",
	"teardown":           "/fol/build",
	"reset":              "/fol/reset",
	"autobuild.execute":  "/fol/autobuild/execute",
	"autoplay.start":     "/fol/autoplay/start",
	"autoplay.pause":     "/fol/autoplay/pause",
	"autoplay.resume":    "/fol/autoplay/resume",
	"autoplay.stop":      "/fol/autoplay/stop",
	"autoplay.toggle":    "/fol/autoplay/toggle",
	"param.batch":        "/fol/param/batch",
	"state.apply":        "/fol/state/apply",
	"output.config":      "/fol/output/config",
	"output.preview":     "/fol/output/preview",
	"trigger":            "/fol/trigger",
	"surprise":           "/fol/surprise",
	"transition.length":  "/fol/transition/length",
	"transition.type":    "/fol/transition/type",
	"transition.stagger": "/fol/transition/stagger",
	"speedLock.set":      "/fol/speedLock/set",
	"speedLock.reset":    "/fol/speedLock/reset",
}

var kindAddresses = map[string]string{
	"hello":    "/fol/hello",
	"ping":     "/fol/ping",
	"bye":      "/fol/bye",
	"detach":   "/fol/bye",
	"snapshot": "/fol/state/snapshot",
	"bundle":   "/fol/preset/bundle",
	"audio":    "/fol/audio/levels",
	"status":   "/fol/state/status",
	"preview":  "/fol/output/previewFrame",
	"state":    "/fol/state/report",
	"cmd":      "/fol/cmd",
}

func addressFor(msg map[string]interface{}) string {
	kind, _ := msg["kind"].(string)
	if kind == "cmd" {
		if cmd, ok := msg["cmd"].(map[string]interface{}); ok {
			if t, _ := cmd["type"].(string); t != "" {
				if a, ok := cmdAddresses[t]; ok {
					return a
				}
				return "/fol/cmd/" + strings.ReplaceAll(t, ".", "/")
			}
		}
	}
	if a, ok := kindAddresses[kind]; ok {
		return a
	}
	return "/fol/" + kind
}

type client struct {
	id          string
	role        string // desktop | output | phone
	label       string
	conn        net.Conn
	br          *bufio.Reader
	sendQ       chan []byte
	done        chan struct{}
	closeOnce   sync.Once
	connectedAt time.Time
	lastSeen    atomic.Int64 // unix milli
	lastAddress atomic.Value // string
	dropped     atomic.Int64
}

func (c *client) close() {
	c.closeOnce.Do(func() {
		close(c.done)
		_ = c.conn.Close()
	})
}

// enqueue: Audio/Status duerfen bei vollem Puffer fallen (naechster
// Pegel kommt in 33 ms), Kommandos/Zustand nie still.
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

type relay struct {
	mu             sync.Mutex
	clients        map[string]*client
	seq            atomic.Int64
	routed         atomic.Int64
	droppedInvalid atomic.Int64
	startedAt      time.Time
	port           int
	lan            bool
	token          string
	appHash        string
	appBytes       int
	lastStatus     map[string]interface{}
	lastStatusAt   time.Time
	lastStateMeta  map[string]interface{}
}

func (r *relay) snapshotClients() []*client {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*client, 0, len(r.clients))
	for _, c := range r.clients {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].connectedAt.Before(out[j].connectedAt)
	})
	return out
}

func (r *relay) clientsJSON() []map[string]interface{} {
	var out []map[string]interface{}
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
	if out == nil {
		out = []map[string]interface{}{}
	}
	return out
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
	return map[string]interface{}{
		"relay": relayVersion, "port": r.port, "lan": r.lan,
		"uptimeSec":      int(time.Since(r.startedAt).Seconds()),
		"clients":        clients,
		"outputs":        outputs,
		"controllers":    controllers,
		"routed":         r.routed.Load(),
		"droppedInvalid": r.droppedInvalid.Load(),
		"appSha256":      r.appHash, "appBytes": r.appBytes,
		"lastOutputStatus":   lastStatus,
		"lastOutputStatusAt": lastStatusAt.Format(time.RFC3339),
		"lastStateMeta":      lastStateMeta,
	}
}

func marshalMsg(m map[string]interface{}) []byte {
	b, _ := json.Marshal(m)
	return b
}

// route entscheidet die Empfaenger. Grundregeln:
//   - Steuerung (desktop/phone) -> Output
//   - Output -> alle Steuerungen
//   - preset.saveRequest (Phase 2) -> nur Desktop-Master
//   - preset.saveResult -> alle Steuerungen
//
// Das Relay sendet nie an den Absender zurueck.
func (r *relay) route(from *client, msg map[string]interface{}, payload []byte) {
	kind, _ := msg["kind"].(string)
	cmdType := ""
	if cmd, ok := msg["cmd"].(map[string]interface{}); ok {
		cmdType, _ = cmd["type"].(string)
	}
	droppable := kind == "audio" || kind == "status" || kind == "ping" || kind == "preview"
	for _, c := range r.snapshotClients() {
		if c == from {
			continue
		}
		want := false
		switch {
		case cmdType == "preset.saveRequest":
			want = c.role == "desktop"
		case cmdType == "preset.saveResult":
			want = c.role == "desktop" || c.role == "phone"
		case from.role == "output":
			want = c.role == "desktop" || c.role == "phone"
		default: // desktop/phone
			want = c.role == "output"
		}
		if want && c.enqueue(payload, droppable) {
			r.routed.Add(1)
		}
	}
}

func (r *relay) broadcastRelayEvent(kind string, about *client) {
	msg := map[string]interface{}{
		"fol": 1, "v": 1, "kind": kind,
		"address": "/fol/relay/" + strings.TrimPrefix(kind, "relay."),
		"from":    "relay", "id": "relay",
		"mid": fmt.Sprintf("relay:%d", r.seq.Add(1)),
		"origin": map[string]interface{}{
			"role": "relay", "id": "relay", "label": "Relay"},
		"peer": map[string]interface{}{
			"role": about.role, "id": about.id, "label": about.label},
		"clients": r.clientsJSON(),
	}
	payload := marshalMsg(msg)
	for _, c := range r.snapshotClients() {
		if c != about {
			c.enqueue(payload, false)
		}
	}
}

func (r *relay) handleMessage(from *client, raw []byte) {
	var msg map[string]interface{}
	if err := json.Unmarshal(raw, &msg); err != nil {
		r.droppedInvalid.Add(1)
		return
	}
	if fol, _ := msg["fol"].(float64); fol != 1 {
		r.droppedInvalid.Add(1)
		return
	}
	kind, _ := msg["kind"].(string)
	if kind == "" {
		r.droppedInvalid.Add(1)
		return
	}
	// Herkunft wird aus der Verbindung gestempelt, nicht aus dem
	// Payload geglaubt (kein Spoofing der Anzeige).
	msg["address"] = addressFor(msg)
	msg["origin"] = map[string]interface{}{
		"role": from.role, "id": from.id, "label": from.label}
	msg["relaySeq"] = r.seq.Add(1)
	msg["relayTs"] = time.Now().UnixMilli()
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
	r.route(from, msg, payload)

	// Steuerungs-Hello: Relay antwortet sofort mit Clientliste,
	// damit die Steuerung weiss, ob ein Output da ist, noch bevor
	// der Output selbst antwortet. Der Output bekommt das Hello
	// trotzdem geroutet und meldet seinen echten Zustand.
	if kind == "hello" && from.role != "output" {
		reply := map[string]interface{}{
			"fol": 1, "v": 1, "kind": "relay.hello",
			"address": "/fol/relay/hello",
			"from":    "relay", "id": "relay",
			"mid": fmt.Sprintf("relay:%d", r.seq.Add(1)),
			"origin": map[string]interface{}{
				"role": "relay", "id": "relay", "label": "Relay"},
			"clients": r.clientsJSON(),
		}
		from.enqueue(marshalMsg(reply), false)
	}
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

// wsReadMessage liest eine komplette Textnachricht inkl.
// Fragmentierung; Ping wird mit Pong beantwortet (writeMu).
func wsReadMessage(c *client, writeMu *sync.Mutex) ([]byte, error) {
	var assembled []byte
	for {
		hdr := make([]byte, 2)
		if _, err := io.ReadFull(c.br, hdr); err != nil {
			return nil, err
		}
		fin := hdr[0]&0x80 != 0
		opcode := hdr[0] & 0x0f
		masked := hdr[1]&0x80 != 0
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
		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(c.br, mask[:]); err != nil {
				return nil, err
			}
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return nil, err
		}
		if masked {
			for i := range payload {
				payload[i] ^= mask[i%4]
			}
		}
		switch opcode {
		case 0x9: // ping -> pong
			writeMu.Lock()
			_ = wsWriteFrame(c.conn, 0xA, payload)
			writeMu.Unlock()
			c.lastSeen.Store(time.Now().UnixMilli())
			continue
		case 0xA: // pong
			c.lastSeen.Store(time.Now().UnixMilli())
			continue
		case 0x8: // close
			return nil, io.EOF
		case 0x1, 0x2, 0x0: // text/binary/continuation
			assembled = append(assembled, payload...)
			if len(assembled) > maxMessageBytes {
				return nil, errors.New("message too large")
			}
			if fin {
				return assembled, nil
			}
		default:
			return nil, fmt.Errorf("bad opcode %d", opcode)
		}
	}
}

var clientCounter atomic.Int64

func (r *relay) serveWS(w http.ResponseWriter, req *http.Request) {
	role := req.URL.Query().Get("role")
	if role != "desktop" && role != "output" && role != "phone" {
		http.Error(w, "role muss desktop, output oder phone sein", 400)
		return
	}
	if r.lan && r.token != "" && req.URL.Query().Get("token") != r.token {
		http.Error(w, "Token fehlt oder falsch", 403)
		return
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
	label := req.URL.Query().Get("label")
	if label == "" {
		label = role
	}
	id := req.URL.Query().Get("id")
	if id == "" {
		id = fmt.Sprintf("%s-%d", role, clientCounter.Add(1))
	}
	c := &client{
		id: id, role: role, label: label, conn: conn,
		br: brw.Reader, sendQ: make(chan []byte, 256),
		done: make(chan struct{}), connectedAt: time.Now(),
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

	r.mu.Lock()
	// Gleiche Session-ID ersetzt die alte Verbindung (Reconnect).
	if old, exists := r.clients[id]; exists {
		old.close()
	}
	r.clients[id] = c
	r.mu.Unlock()
	fmt.Printf("[%s] verbunden: %s (%s)\n",
		time.Now().Format("15:04:05"), label, role)
	r.broadcastRelayEvent("relay.peerJoined", c)

	var writeMu sync.Mutex
	go func() { // Writer + Server-Ping
		ticker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case payload := <-c.sendQ:
				writeMu.Lock()
				_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				err := wsWriteFrame(conn, 0x1, payload)
				writeMu.Unlock()
				if err != nil {
					c.close()
					return
				}
			case <-ticker.C:
				writeMu.Lock()
				err := wsWriteFrame(conn, 0x9, []byte("fol"))
				writeMu.Unlock()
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
		_ = conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		raw, err := wsReadMessage(c, &writeMu)
		if err != nil {
			break
		}
		r.handleMessage(c, raw)
	}
	r.mu.Lock()
	if r.clients[id] == c {
		delete(r.clients, id)
	}
	r.mu.Unlock()
	c.close()
	fmt.Printf("[%s] getrennt: %s (%s)\n",
		time.Now().Format("15:04:05"), label, role)
	r.broadcastRelayEvent("relay.peerGone", c)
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
  let h='<div class="card"><b>'+s.relay+'</b> · Port '+s.port+
   ' · läuft seit '+s.uptimeSec+' s · geroutet '+s.routed+'</div>';
  h+='<div class="card"><b>Clients ('+s.clients.length+')</b><br>'+
   (s.clients.map(c=>c.role+' · '+c.label+' · zuletzt <code>'+(c.lastAddress||'–')+'</code>').join('<br>')||'keine')+'</div>';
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

func launch(exeDir string, port int, presentation, spoutPath, chromePath string, localControl bool) {
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	outputURL := base + "/?output=1&relay=1&w=1280&h=800"
	if presentation == "alpha" {
		outputURL += "&alpha=1&bg=none"
	}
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

	if spoutPath == "" {
		spoutPath = filepath.Join(exeDir, "SpoutBrowser.exe")
	}
	if _, err := os.Stat(spoutPath); err == nil {
		// Bewiesene Flags der Startdatei
		// start-spoutbrowser-flower-steuerung-1zu1-ohne-leiste.bat.
		// Wichtig (2026-12-30, Sender war 2002x1730): Die Flags
		// allein setzen keine Fenstergröße — exakt 1280x800 war
		// früher das aus Panel 11 geöffnete Output-Fenster.
		// Das Relay setzt das Hauptfenster darum selbst exakt
		// auf 1280x800 Client-Bereich (fitSpoutWindow).
		cmd := exec.Command(spoutPath,
			"--transparent-painting-enabled",
			"--off-screen-frame-rate=60",
			"--multi-threaded-message-loop",
			"--force-device-scale-factor=1",
			"--hide-controls",
			"--cache-path=cache-flower-of-life",
			"--url="+outputURL)
		cmd.Dir = filepath.Dir(spoutPath)
		if err := cmd.Start(); err != nil {
			fmt.Println("SpoutBrowser-Start fehlgeschlagen:", err)
		} else {
			fmt.Println("SpoutBrowser-Output gestartet, Fenster wird auf exakt 1280x800 gesetzt (nicht bedienen).")
			go fitSpoutWindow(cmd.Process.Pid, 1280, 800)
		}
	} else {
		fmt.Println("SpoutBrowser.exe nicht gefunden neben dem Relay:", spoutPath)
		fmt.Println("Output-URL von Hand in SpoutBrowser laden:", outputURL)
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

func main() {
	port := flag.Int("port", 8765, "Port des Relays")
	lan := flag.Bool("lan", false, "auch im LAN erreichbar (Phase 1 Handy; Token nötig)")
	token := flag.String("token", "", "Token für --lan (Phase 1)")
	noLaunch := flag.Bool("no-launch", false, "SpoutBrowser/Chrome nicht automatisch starten")
	presentation := flag.String("presentation", "alpha", "Output-Darstellung: alpha (transparent, premultipliziert) oder black (Schwarz/Add)")
	spoutPath := flag.String("spoutbrowser", "", "Pfad zu SpoutBrowser.exe (Standard: neben dem Relay)")
	chromePath := flag.String("chrome", "", "Pfad zu chrome.exe")
	appFile := flag.String("app-file", "", "index.html von Platte statt eingebettet (nur Entwicklung)")
	localControl := flag.Bool("local-control", false, "Steuerung lokal öffnen statt von der /remote/-Veröffentlichungsadresse")
	flag.Parse()

	app := embeddedApp
	if *appFile != "" {
		b, err := os.ReadFile(*appFile)
		if err != nil {
			fmt.Println("app-file nicht lesbar:", err)
			os.Exit(2)
		}
		app = b
	}
	sum := sha256.Sum256(app)
	r := &relay{
		clients: map[string]*client{}, startedAt: time.Now(),
		port: *port, lan: *lan, token: *token,
		appHash: hex.EncodeToString(sum[:])[:16], appBytes: len(app),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", r.serveWS)
	mux.HandleFunc("/api/status", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
		_ = json.NewEncoder(w).Encode(r.statusJSON())
	})
	mux.HandleFunc("/status", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, statusPage)
	})
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, req *http.Request) {
		_, _ = io.WriteString(w, "ok\n")
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" && req.URL.Path != "/index.html" {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(app)
	})

	bind := "127.0.0.1"
	if *lan {
		bind = "0.0.0.0"
		if *token == "" {
			fmt.Println("WARNUNG: --lan ohne --token. Phase 1 braucht ein Token (QR).")
		}
	}
	addr := fmt.Sprintf("%s:%d", bind, *port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Printf("Relay kann Port %d nicht öffnen (%v).\n", *port, err)
		fmt.Println("Läuft das Relay schon? Altes Relay-Fenster schließen und erneut starten.")
		os.Exit(2)
	}

	exe, _ := os.Executable()
	exeDir := filepath.Dir(exe)
	fmt.Println("==================================================")
	fmt.Println(" Flower of Life Relay –", relayVersion)
	fmt.Println("==================================================")
	fmt.Printf(" Statusfenster:  http://127.0.0.1:%d/status\n", *port)
	fmt.Println(" Steuerung:      https://alexanderpeschkagit.github.io/flower-of-life-animator/remote/?steuerung=1&relay=1")
	fmt.Printf(" Steuerung lokal (Notfall): http://127.0.0.1:%d/?steuerung=1&relay=1\n", *port)
	fmt.Printf(" Output:         http://127.0.0.1:%d/?output=1&relay=1&w=1280&h=800%s\n",
		*port, map[string]string{"alpha": "&alpha=1&bg=none", "black": ""}[*presentation])
	fmt.Printf(" App eingebettet: %d Bytes, SHA256-Anfang %s\n", len(app), r.appHash)
	if *lan {
		fmt.Println(" LAN-Modus AN (Phase 1). Windows-Firewall kann fragen: nur privates Netz erlauben.")
	} else {
		fmt.Println(" Nur dieser PC (127.0.0.1), kein LAN, keine Firewall-Freigabe nötig.")
	}
	fmt.Println(" Dieses Fenster offen lassen. Strg+C beendet das Relay.")
	fmt.Println("--------------------------------------------------")

	if !*noLaunch {
		go launch(exeDir, *port, *presentation, *spoutPath, *chromePath, *localControl)
	}
	srv := &http.Server{Handler: mux}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Println("Relay-Fehler:", err)
		os.Exit(1)
	}
	_ = bytes.MinRead // keep bytes import if unused in future edits
}
