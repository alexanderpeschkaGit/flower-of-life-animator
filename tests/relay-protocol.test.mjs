// Relay-Protokolltest (Phase 0). Startet das Relay als
// Linux-Binary (RELAY_BIN) oder nutzt ein laufendes (RELAY_URL).
// Aufruf: RELAY_BIN=/tmp/flower-relay-linux node tests/relay-protocol.test.mjs
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert";

const PORT = 18765;
const BASE = process.env.RELAY_URL || `http://127.0.0.1:${PORT}`;
let relayProc = null;
if (process.env.RELAY_BIN) {
  relayProc = spawn(process.env.RELAY_BIN,
    ["--no-launch", "--port", String(PORT),
     "--app-file", new URL("../index.html", import.meta.url).pathname],
    { stdio: ["ignore", "pipe", "pipe"] });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE + "/healthz");
      if (r.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error("Relay nicht erreichbar");
}

function client(role, id) {
  const ws = new WebSocket(
    `${BASE.replace("http", "ws")}/ws?role=${role}&id=${id}&label=${id}`);
  const inbox = [];
  const waiters = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) {
        waiters[i].resolve(msg);
        waiters.splice(i, 1);
      }
    }
  });
  return {
    ws, inbox,
    open: () => new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", rej, { once: true });
    }),
    send: (msg) => ws.send(JSON.stringify(
      { fol: 1, v: 1, from: role === "output" ? "output" : "control",
        id, mid: id + ":" + Math.random(), ...msg })),
    waitFor: (pred, what) => new Promise((resolve, reject) => {
      const hit = inbox.find(pred);
      if (hit) return resolve(hit);
      const t = setTimeout(() =>
        reject(new Error("Timeout: " + what)), 4000);
      waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    }),
    close: () => ws.close(),
  };
}

let passed = 0;
function ok(name) { passed++; console.log("ok -", name); }

try {
  await waitHealth();
  const status0 = await (await fetch(BASE + "/api/status")).json();
  assert.equal(status0.clients.length, 0);
  ok("Status-API leer");

  const app = await (await fetch(BASE + "/")).text();
  assert.match(app, /fol-slim/);
  assert.match(app, /relay/);
  ok("Relay serviert Branch-App");

  const output = client("output", "output-test");
  const desktop = client("desktop", "desktop-test");
  const phone = client("phone", "phone-test");
  await Promise.all([output.open(), desktop.open(), phone.open()]);

  desktop.send({ kind: "hello" });
  const relayHello = await desktop.waitFor(
    m => m.kind === "relay.hello", "relay.hello");
  assert.equal(relayHello.clients.length, 3);
  await output.waitFor(m => m.kind === "hello", "hello an Output");
  ok("Hello + Clientliste");

  // Herkunfts-Spoofing: Desktop behauptet Handy, Relay stempelt Desktop.
  desktop.send({ kind: "cmd",
    cmd: { type: "preset.loadSlot", slot: 3 },
    origin: { role: "phone", id: "x", label: "Fake" } });
  const cmd = await output.waitFor(
    m => m.cmd?.type === "preset.loadSlot", "preset.loadSlot");
  assert.equal(cmd.address, "/fol/preset/loadSlot");
  assert.equal(cmd.origin.role, "desktop");
  assert.ok(cmd.relaySeq > 0);
  ok("OSC-Adresse + Herkunft gestempelt (kein Spoofing)");

  desktop.send({ kind: "cmd", cmd: { type: "teardown" } });
  const td = await output.waitFor(
    m => m.cmd?.type === "teardown", "teardown");
  assert.equal(td.address, "/fol/build");
  ok("Abbau = /fol/build");

  desktop.send({ kind: "audio",
    levels: { bass: .5, mid: .3, high: .2, transient: .1, active: true } });
  const audio = await output.waitFor(m => m.kind === "audio", "audio");
  assert.equal(audio.address, "/fol/audio/levels");
  ok("Audio-Pegel Desktop -> Output");

  output.send({ kind: "status", status: { preset: "red", slot: 3,
    buildTarget: 1, live: { hasLive: true, dirty: true,
      lastOrigin: "desktop", lastAddress: "/fol/param/batch",
      stateVersion: 7 } } });
  const st = await desktop.waitFor(m => m.kind === "status", "status");
  assert.equal(st.status.live.dirty, true);
  await phone.waitFor(m => m.kind === "status", "status ans Handy");
  ok("Output-Status an Desktop + Handy");

  // Phase-2-Vorbereitung: saveRequest nur an Desktop, nie Output.
  const outBefore = output.inbox.length;
  phone.send({ kind: "cmd", cmd: { type: "preset.saveRequest",
    name: "Test", slot: 10 } });
  const sr = await desktop.waitFor(
    m => m.cmd?.type === "preset.saveRequest", "saveRequest");
  assert.equal(sr.origin.role, "phone");
  await sleep(300);
  assert.equal(output.inbox.slice(outBefore)
    .filter(m => m.cmd?.type === "preset.saveRequest").length, 0);
  ok("saveRequest nur an Desktop-Master (Phase 2 vorbereitet)");

  // Grosses Bundle (Fragmentierung/grosse Frames).
  const big = "x".repeat(600_000);
  desktop.send({ kind: "bundle", bundle: { presets: { big }, slots: {} } });
  const bundle = await output.waitFor(m => m.kind === "bundle", "bundle");
  assert.equal(bundle.bundle.presets.big.length, 600_000);
  ok("Grosses Bundle (600 kB) unversehrt");

  // Ungueltige Nachrichten werden verworfen und gezaehlt.
  desktop.ws.send("kein json");
  desktop.ws.send(JSON.stringify({ fol: 2, kind: "cmd" }));
  await sleep(300);
  const status1 = await (await fetch(BASE + "/api/status")).json();
  assert.ok(status1.droppedInvalid >= 2);
  assert.equal(status1.outputs, 1);
  assert.equal(status1.controllers, 2);
  assert.equal(status1.lastOutputStatus.preset, "red");
  ok("Ungueltiges verworfen + gezaehlt, Status korrekt");

  phone.close();
  const gone = await desktop.waitFor(
    m => m.kind === "relay.peerGone" && m.peer.role === "phone",
    "peerGone");
  assert.ok(gone);
  ok("peerGone bei Trennung");

  output.close(); desktop.close();

  // OSC-Tabellen in Go, JS und Doku muessen gleich sein.
  const root = new URL("..", import.meta.url).pathname;
  const go = readFileSync(root + "relay/main.go", "utf8");
  const html = readFileSync(root + "index.html", "utf8");
  const doc = readFileSync(
    root + "docs/fernbedienung-protokoll.md", "utf8");
  const addrs = [...go.matchAll(/"(\/fol\/[a-zA-Z\/]+)"/g)]
    .map(m => m[1]);
  const unique = [...new Set(addrs)]
    .filter(a => !a.startsWith("/fol/cmd") && a !== "/fol/relay/");
  for (const a of unique) {
    // JS-Modul ist base64 in index.html: Doku ist die
    // lesbare Referenz, Go die ausfuehrbare.
    assert.ok(doc.includes(a) || a.startsWith("/fol/relay"),
      "Adresse fehlt in Doku: " + a);
  }
  assert.ok(html.length > 2_000_000);
  ok("OSC-Adressen Go/Doku konsistent (" + unique.length + ")");

  console.log(`\n${passed} Tests bestanden`);
} finally {
  if (relayProc) relayProc.kill();
}
