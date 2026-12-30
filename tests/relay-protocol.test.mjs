// Relay-Protokolltest (Phase 1: Desktop + Handy + Relay).
// Startet eigene Relay-Instanzen als Linux-Binary (RELAY_BIN),
// mit -mode none -lan -state-dir /tmp/... und festem
// -token/-code. Jeder Test kann echt fehlschlagen.
// Aufruf: RELAY_BIN=/tmp/flower-relay-linux node tests/relay-protocol.test.mjs
// LAN-Simulation braucht eine erreichbare Nicht-Loopback-IP.
// In der Sandbox sind solche Verbindungen geblockt; dann
// laufen die LAN-Tests echt in einem Netzwerk-Namespace:
// unshare -rn sh -c 'ip link set lo up; ip addr add 192.168.99.1/24 dev lo;
//   RELAY_TEST_LAN_IP=192.168.99.1 RELAY_BIN=/tmp/flower-relay-linux
//   node tests/relay-protocol.test.mjs'
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir, networkInterfaces } from "node:os";
import { createHash } from "node:crypto";
import net from "node:net";
import assert from "node:assert";

if (!process.env.RELAY_BIN) {
  console.error("RELAY_BIN fehlt (Linux-Binary des Relays).");
  process.exit(2);
}
const BIN = process.env.RELAY_BIN;
const APP_FILE = new URL("../index.html", import.meta.url).pathname;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Nicht-Loopback-IPv4 fuer LAN-Simulation (Rollen-Spoofing,
// Status nur lokal). Ohne solche IP werden diese Tests als
// uebersprungen gezaehlt, nicht als bestanden.
function lanIP() {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return null;
}
const LAN_IP = process.env.RELAY_TEST_LAN_IP || lanIP();
let skipped = 0;

const procs = [];
function startRelay(port, extraArgs, stateDir) {
  const proc = spawn(BIN,
    ["-mode", "none", "-lan", "-port", String(port),
     "-state-dir", stateDir, "-app-file", APP_FILE, ...extraArgs],
    { stdio: ["ignore", "pipe", "pipe"] });
  proc.out = "";
  proc.stdout.on("data", d => { proc.out += d; });
  proc.stderr.on("data", d => { proc.out += d; });
  procs.push(proc);
  return proc;
}
async function waitHealth(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) return;
    } catch {}
    await sleep(150);
  }
  throw new Error("Relay auf Port " + port + " nicht erreichbar");
}
async function stopRelay(proc) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await Promise.race([
    new Promise(r => proc.once("exit", r)),
    sleep(3000).then(() => proc.kill("SIGKILL")),
  ]);
}

function client(base, role, id, extraQuery = "") {
  const ws = new WebSocket(
    `${base.replace("http", "ws")}/ws?role=${role}&id=${id}&label=${id}${extraQuery}`);
  const inbox = [];
  const waiters = [];
  let closeResolve;
  const closed = new Promise(r => { closeResolve = r; });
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
  ws.addEventListener("close", (ev) => closeResolve(ev));
  return {
    ws, inbox, closed,
    mark: () => inbox.length,
    open: () => new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", rej, { once: true });
    }),
    send: (msg) => ws.send(JSON.stringify(
      { fol: 1, v: 1, from: role === "output" ? "output" : "control",
        id, mid: id + ":" + Math.random(), ...msg })),
    waitFor: (pred, what, from = 0, timeout = 5000) => new Promise((resolve, reject) => {
      const hit = inbox.slice(from).find(pred);
      if (hit) return resolve(hit);
      const t = setTimeout(() =>
        reject(new Error("Timeout: " + what)), timeout);
      waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    }),
    // Beweist Nicht-Zustellung: wartet kurz und prueft dann.
    expectNone: async (pred, what, from = 0, ms = 280) => {
      await sleep(ms);
      const hit = inbox.slice(from).find(pred);
      assert.equal(hit, undefined, "Unerwartet erhalten: " + what +
        " -> " + JSON.stringify(hit));
    },
    close: () => { try { ws.close(); } catch {} },
  };
}

// HTTP-Status eines /ws-Versuchs ohne Upgrade: Auth/Rolle
// werden vor dem Upgrade geprueft (403 = abgelehnt,
// 400 = Auth ok, aber kein WebSocket-Upgrade).
async function wsHttpStatus(base, qs) {
  const r = await fetch(`${base}/ws?${qs}`);
  await r.text();
  return r.status;
}

let passed = 0;
function ok(name) { passed++; console.log("ok -", name); }

const PORT = 18765;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "test-token-phase1";
const CODE = "123456";
const stateA = mkdtempSync(tmpdir() + "/fol-relay-a-");
let relayA = startRelay(PORT, ["-token", TOKEN, "-code", CODE], stateA);

try {
  await waitHealth(PORT);
  const status0 = await (await fetch(BASE + "/api/status")).json();
  assert.equal(status0.clients.length, 0);
  assert.equal(status0.mode, "none");
  assert.equal(status0.phoneCount, 0);
  assert.equal(status0.desktopPresent, false);
  assert.equal(status0.outputPresent, false);
  // appHash = SHA-256 der tatsaechlich servierten Datei
  // (-app-file), kurz + voll.
  const appBytes = readFileSync(APP_FILE);
  const fullHash = createHash("sha256").update(appBytes).digest("hex");
  assert.equal(status0.appSha256, fullHash);
  assert.equal(status0.appHash, fullHash.slice(0, 16));
  ok("Status-API leer, Modus/Praesenz, appHash aus servierter Datei");

  const app = await (await fetch(BASE + "/")).text();
  assert.match(app, /fol-slim/);
  assert.match(app, /relay/);
  assert.equal((await fetch(BASE + "/gibtsnicht")).status, 404);
  assert.equal((await fetch(BASE + "/", { method: "POST" })).status, 405);
  ok("Relay serviert Branch-App, unbekannte Pfade 404, POST 405");

  // --- HTTP aus dem LAN: nur Handy-Seite, kein Status ---
  // Probe zuerst: Ist die LAN-IP aus dieser Umgebung gar nicht
  // erreichbar (Sandbox blockt Nicht-Loopback), werden die
  // LAN-Tests uebersprungen statt falsch zu fehlschlagen.
  let lanReachable = false;
  if (LAN_IP) {
    try {
      await fetch(`http://${LAN_IP}:${PORT}/status`,
        { signal: AbortSignal.timeout(2000) });
      lanReachable = true;
    } catch {}
  }
  if (LAN_IP && lanReachable) {
    const lanBase = `http://${LAN_IP}:${PORT}`;
    assert.equal((await fetch(lanBase + "/status")).status, 403);
    assert.equal((await fetch(lanBase + "/api/status")).status, 403);
    assert.equal((await fetch(lanBase + "/healthz")).status, 403);
    assert.equal((await fetch(lanBase + "/?output=1")).status, 403);
    assert.equal((await fetch(lanBase + "/?steuerung=1")).status, 403);
    assert.equal((await fetch(lanBase + "/?control=1")).status, 403);
    assert.equal((await fetch(lanBase + "/?handy=1&token=" + TOKEN)).status, 200);
    ok("LAN-HTTP: Status/Output/Steuerung 403, Handy-Seite 200 (" + LAN_IP + ")");
    // Rollen-Spoofing aus dem LAN.
    assert.equal(await wsHttpStatus(lanBase, "role=desktop&id=spoof"), 403);
    assert.equal(await wsHttpStatus(lanBase, "role=output&id=spoof"), 403);
    assert.equal(await wsHttpStatus(lanBase, "role=phone&id=x&token=falsch"), 403);
    assert.equal(await wsHttpStatus(lanBase, "role=phone&id=x&token=" + TOKEN), 400);
    ok("Rollen-Spoofing aus LAN 403, Handy mit Token kommt durch");
  } else {
    skipped += 2;
    console.log("skip - LAN-IP " + LAN_IP +
      " aus dieser Umgebung nicht erreichbar (Netzwerk-Namespace nutzen, s. Kopf)");
  }

  // --- Handy-Auth: Token/Code Pflicht im LAN-Modus ---
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x"), 403);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&token=falsch"), 403);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&code=000000"), 403);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&code=" + CODE), 400);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&token=" + TOKEN), 400);
  assert.equal(await wsHttpStatus(BASE, "role=chef&id=x"), 400);
  ok("Falsches/fehlendes Token+Code 403, richtiges Token/Code ok, falsche Rolle 400");

  // --- Verbinden + relay.hello ---
  let output = client(BASE, "output", "output-test");
  let desktop = client(BASE, "desktop", "desktop-test");
  let phone = client(BASE, "phone", "phone-test", "&token=" + TOKEN);
  await Promise.all([output.open(), desktop.open(), phone.open()]);

  const dHello = await desktop.waitFor(m => m.kind === "relay.hello", "desktop relay.hello");
  assert.equal(dHello.pairing.code, CODE);
  assert.equal(dHello.pairing.token, TOKEN);
  assert.ok(Array.isArray(dHello.pairing.lan));
  assert.equal(dHello.appHash, fullHash.slice(0, 16));
  assert.ok(dHello.relayVersion);
  const pHello = await phone.waitFor(m => m.kind === "relay.hello", "phone relay.hello");
  assert.equal(pHello.pairing, undefined);
  assert.ok(!JSON.stringify(phone.inbox).includes(TOKEN),
    "Token darf nie ans Handy gehen");
  const oHello = await output.waitFor(m => m.kind === "relay.hello", "output relay.hello");
  assert.equal(oHello.pairing, undefined);
  ok("relay.hello sofort; Pairing (Code/Token/LAN) nur an Desktop");

  const dMark = desktop.mark(), pMark = phone.mark();
  desktop.send({ kind: "hello" });
  const relayHello = await desktop.waitFor(
    m => m.kind === "relay.hello" && m.clients.length === 3,
    "relay.hello mit 3 Clients", dMark);
  assert.equal(relayHello.phoneCount, 1);
  assert.equal(relayHello.desktopPresent, true);
  assert.equal(relayHello.outputPresent, true);
  await output.waitFor(m => m.kind === "hello", "hello an Output");
  await phone.expectNone(m => m.kind === "hello", "hello ans Handy gespiegelt", pMark);
  ok("Hello + Clientliste + Praesenz-Zahlen, kein Hello-Spiegel ans Handy");

  // state.request: Steuerung -> Output, keine Spiegelung.
  let mOut = output.mark(), mDesk = desktop.mark(), mPhone = phone.mark();
  phone.send({ kind: "state.request" });
  const stateReq = await output.waitFor(m => m.kind === "state.request",
    "state.request an Output", mOut);
  assert.equal(stateReq.address, "/fol/state/request");
  assert.equal(stateReq.origin.role, "phone");
  await desktop.expectNone(m => m.kind === "state.request",
    "state.request an Desktop gespiegelt", mDesk);
  await phone.expectNone(m => m.kind === "state.request",
    "state.request-Echo ans Handy", mPhone);
  ok("kind state.request Handy -> Output, nicht gespiegelt, kein Echo");

  // --- Spiegelung + Herkunfts-Spoofing + Sequenz ---
  const seqs = [];
  mOut = output.mark(); mPhone = phone.mark(); mDesk = desktop.mark();
  desktop.send({ kind: "cmd",
    cmd: { type: "preset.loadSlot", slot: 3 },
    origin: { role: "phone", id: "x", label: "Fake" } });
  const cmd = await output.waitFor(
    m => m.cmd?.type === "preset.loadSlot", "preset.loadSlot", mOut);
  assert.equal(cmd.address, "/fol/preset/loadSlot");
  assert.equal(cmd.origin.role, "desktop");
  assert.equal(cmd.from, "desktop");
  assert.ok(cmd.relaySeq > 0 && cmd.relayTs > 0);
  seqs.push(cmd.relaySeq);
  const mirror = await phone.waitFor(
    m => m.cmd?.type === "preset.loadSlot", "Spiegel ans Handy", mPhone);
  assert.equal(mirror.relaySeq, cmd.relaySeq);
  await desktop.expectNone(m => m.cmd?.type === "preset.loadSlot",
    "Echo an Sender (Desktop)", mDesk);
  ok("cmd Desktop -> Output + Spiegel Handy, kein Echo, Herkunft gestempelt");

  mOut = output.mark(); mDesk = desktop.mark(); mPhone = phone.mark();
  phone.send({ kind: "cmd", cmd: { type: "teardown" } });
  const td = await output.waitFor(m => m.cmd?.type === "teardown", "teardown", mOut);
  assert.equal(td.address, "/fol/build");
  assert.equal(td.origin.role, "phone");
  seqs.push(td.relaySeq);
  await desktop.waitFor(m => m.cmd?.type === "teardown", "Spiegel an Desktop", mDesk);
  await phone.expectNone(m => m.cmd?.type === "teardown", "Echo ans Handy", mPhone);
  assert.ok(seqs[1] > seqs[0], "relaySeq monoton");
  ok("cmd Handy -> Output + Spiegel Desktop, relaySeq monoton steigend");

  // Sequenz ueber mehrere Befehle strikt steigend.
  let lastSeq = td.relaySeq;
  for (let i = 0; i < 5; i++) {
    const mk = output.mark();
    desktop.send({ kind: "cmd", cmd: { type: "param.batch", n: i } });
    const got = await output.waitFor(
      m => m.cmd?.type === "param.batch" && m.cmd.n === i, "param.batch " + i, mk);
    assert.ok(got.relaySeq > lastSeq, "relaySeq steigt bei jedem Befehl");
    lastSeq = got.relaySeq;
  }
  ok("relaySeq ueber Befehlsfolge strikt monoton");

  // Phase 1.2 Cover: cover.set Handy -> Output + Spiegel
  // Desktop, Adresse /fol/output/cover, kein Echo.
  mOut = output.mark(); mDesk = desktop.mark(); mPhone = phone.mark();
  phone.send({ kind: "cmd",
    cmd: { type: "cover.set", mode: "alpha0" } });
  const cov = await output.waitFor(
    m => m.cmd?.type === "cover.set", "cover.set", mOut);
  assert.equal(cov.address, "/fol/output/cover");
  assert.equal(cov.cmd.mode, "alpha0");
  assert.equal(cov.origin.role, "phone");
  await desktop.waitFor(m => m.cmd?.type === "cover.set",
    "Cover-Spiegel an Desktop", mDesk);
  await phone.expectNone(m => m.cmd?.type === "cover.set",
    "Cover-Echo ans Handy", mPhone);
  ok("Cover cover.set Handy -> Output + Spiegel Desktop, /fol/output/cover");

  // --- Audio nur Desktop -> Output ---
  mOut = output.mark(); mPhone = phone.mark();
  desktop.send({ kind: "audio",
    levels: { bass: .5, mid: .3, high: .2, transient: .1, active: true } });
  const audio = await output.waitFor(m => m.kind === "audio", "audio", mOut);
  assert.equal(audio.address, "/fol/audio/levels");
  await phone.expectNone(m => m.kind === "audio", "Audio ans Handy", mPhone);
  mOut = output.mark(); mDesk = desktop.mark();
  phone.send({ kind: "audio", levels: { bass: 1 } });
  await output.expectNone(m => m.kind === "audio", "Handy-Audio an Output", mOut);
  await desktop.expectNone(m => m.kind === "audio", "Handy-Audio an Desktop", mDesk);
  ok("Audio nur Desktop -> Output, Handy-Audio verworfen");

  // --- Output-Status/State/Preview ---
  mDesk = desktop.mark(); mPhone = phone.mark();
  output.send({ kind: "status", status: { preset: "red", slot: 3,
    buildTarget: 1, live: { hasLive: true, dirty: true,
      lastOrigin: "desktop", lastAddress: "/fol/param/batch",
      stateVersion: 7 } } });
  const st = await desktop.waitFor(m => m.kind === "status", "status", mDesk);
  assert.equal(st.status.live.dirty, true);
  await phone.waitFor(m => m.kind === "status", "status ans Handy", mPhone);
  ok("Output-Status an Desktop + Handy");

  mDesk = desktop.mark(); mPhone = phone.mark();
  output.send({ kind: "preview", to: "desktop-test", frame: "A" });
  await desktop.waitFor(m => m.kind === "preview" && m.frame === "A",
    "preview unicast Desktop", mDesk);
  await phone.expectNone(m => m.kind === "preview",
    "preview unicast darf nicht ans Handy", mPhone);
  mDesk = desktop.mark(); mPhone = phone.mark();
  output.send({ kind: "preview", to: "phone-test", frame: "B" });
  await phone.waitFor(m => m.kind === "preview" && m.frame === "B",
    "preview unicast Handy", mPhone);
  await desktop.expectNone(m => m.kind === "preview",
    "Handy-preview darf nicht an Desktop", mDesk);
  mDesk = desktop.mark(); mPhone = phone.mark();
  output.send({ kind: "preview", frame: "C" });
  await desktop.waitFor(m => m.kind === "preview" && m.frame === "C",
    "preview ohne to an Desktop", mDesk);
  await phone.waitFor(m => m.kind === "preview" && m.frame === "C",
    "preview ohne to ans Handy", mPhone);
  ok("Preview unicast per to, ohne to an alle Steuerungen");

  // --- Snapshot nur Output, Bundle Output + Handy ---
  mOut = output.mark(); mPhone = phone.mark();
  desktop.send({ kind: "snapshot", snapshot: { activePreset: "red" } });
  await output.waitFor(m => m.kind === "snapshot", "snapshot an Output", mOut);
  await phone.expectNone(m => m.kind === "snapshot", "snapshot ans Handy", mPhone);
  ok("Snapshot Desktop -> Output, nicht ans Handy");

  // --- saveRequest/saveResult ---
  mOut = output.mark(); mDesk = desktop.mark();
  phone.send({ kind: "cmd", cmd: { type: "preset.saveRequest",
    name: "Test", slot: 10 } });
  const sr = await desktop.waitFor(
    m => m.cmd?.type === "preset.saveRequest", "saveRequest", mDesk);
  assert.equal(sr.origin.role, "phone");
  await output.expectNone(m => m.cmd?.type === "preset.saveRequest",
    "saveRequest an Output", mOut);
  mOut = output.mark(); mPhone = phone.mark(); mDesk = desktop.mark();
  desktop.send({ kind: "cmd", cmd: { type: "preset.saveResult", ok: true } });
  await phone.waitFor(m => m.cmd?.type === "preset.saveResult",
    "saveResult ans Handy", mPhone);
  await output.expectNone(m => m.cmd?.type === "preset.saveResult",
    "saveResult an Output", mOut);
  await desktop.expectNone(m => m.cmd?.type === "preset.saveResult",
    "saveResult-Echo an Desktop", mDesk);
  ok("saveRequest nur Desktop, saveResult nur Handy(s)");

  // Grosses Bundle (Fragmentierung/grosse Frames) an Output + Handy.
  const big = "x".repeat(600_000);
  mOut = output.mark(); mPhone = phone.mark();
  desktop.send({ kind: "bundle", bundle: { presets: { big }, slots: {} } });
  const bundle = await output.waitFor(m => m.kind === "bundle", "bundle", mOut);
  assert.equal(bundle.bundle.presets.big.length, 600_000);
  const bundlePhone = await phone.waitFor(m => m.kind === "bundle",
    "bundle ans Handy (Namen)", mPhone);
  assert.equal(bundlePhone.bundle.presets.big.length, 600_000);
  ok("Grosses Bundle (600 kB) unversehrt an Output + Handy");

  // Ungueltige Nachrichten werden verworfen und gezaehlt.
  desktop.ws.send("kein json");
  desktop.ws.send(JSON.stringify({ fol: 2, kind: "cmd" }));
  desktop.ws.send(JSON.stringify({ fol: 1, kind: "relay.hello" })); // Faelschung
  await sleep(300);
  const status1 = await (await fetch(BASE + "/api/status")).json();
  assert.ok(status1.droppedInvalid >= 3);
  assert.equal(status1.outputs, 1);
  assert.equal(status1.controllers, 2);
  assert.equal(status1.lastOutputStatus.preset, "red");
  ok("Ungueltiges/Relay-Faelschung verworfen + gezaehlt, Status korrekt");

  // --- Cache: speichern, weiterleiten, Datei ---
  mDesk = desktop.mark(); mPhone = phone.mark(); mOut = output.mark();
  desktop.send({ kind: "cache", cmd: { type: "cache.bundle" },
    bundle: { presets: { marker: "cache-test" }, slots: { 1: "marker" } } });
  const ack = await desktop.waitFor(m => m.kind === "relay.cache",
    "relay.cache Ack", mDesk);
  assert.equal(ack.ok, true);
  assert.ok(ack.cachedAt);
  const cachePhone = await phone.waitFor(
    m => m.kind === "cache" && m.cmd?.type === "cache.bundle",
    "cache.bundle ans Handy", mPhone);
  assert.equal(cachePhone.bundle.presets.marker, "cache-test");
  await output.waitFor(m => m.kind === "cache", "cache an Output", mOut);
  await desktop.expectNone(m => m.kind === "cache",
    "cache-Echo an Desktop", mDesk);
  desktop.send({ kind: "cache", cmd: { type: "cache.lock" },
    lock: { locked: true, speed: 50, radio: 50 } });
  desktop.send({ kind: "cache", cmd: { type: "cache.remotePresets" },
    remotePresets: [{ id: "rp1", name: "Show A" }] });
  await desktop.waitFor(m => m.kind === "relay.cache" &&
    m.what === "cache.remotePresets" && m.ok, "cache.remotePresets Ack", mDesk);
  const cacheFile = JSON.parse(readFileSync(
    stateA + "/flower-relay-cache.json", "utf8"));
  assert.equal(cacheFile.bundle.presets.marker, "cache-test");
  assert.equal(cacheFile.lock.locked, true);
  assert.equal(cacheFile.remotePresets[0].name, "Show A");
  assert.ok(cacheFile.cachedAt);
  // Handy darf keinen Cache schreiben.
  mOut = output.mark();
  phone.send({ kind: "cache", cmd: { type: "cache.lock" }, lock: { locked: false } });
  await output.expectNone(m => m.kind === "cache" &&
    m.origin?.role === "phone", "Handy-cache an Output", mOut);
  const cacheFile2 = JSON.parse(readFileSync(
    stateA + "/flower-relay-cache.json", "utf8"));
  assert.equal(cacheFile2.lock.locked, true);
  ok("Cache bundle/lock/remotePresets gespeichert + weitergeleitet, Handy-cache abgelehnt");

  // Alternative Cache-Form (Teil B): kind:"cache.lock" mit
  // cache:-Feld statt kind:"cache"+cmd.type. Relay nimmt
  // beide, speichert und leitet normalisiert weiter
  // (kind:"cache", cmd.type, Wert in lock UND cache).
  mDesk = desktop.mark(); mPhone = phone.mark(); mOut = output.mark();
  desktop.send({ kind: "cache.lock",
    cache: { locked: true, speed: 55, radio: 50 } });
  const ackAlt = await desktop.waitFor(m => m.kind === "relay.cache" &&
    m.what === "cache.lock", "relay.cache Ack alternative Form", mDesk);
  assert.equal(ackAlt.ok, true);
  const cacheAltPhone = await phone.waitFor(m => m.kind === "cache" &&
    m.cmd?.type === "cache.lock" && m.lock?.speed === 55,
    "normalisierter Cache ans Handy", mPhone);
  assert.equal(cacheAltPhone.cache.speed, 55);
  assert.equal(cacheAltPhone.address, "/fol/cache/lock");
  await output.waitFor(m => m.kind === "cache" &&
    m.cmd?.type === "cache.lock" && m.lock?.speed === 55,
    "normalisierter Cache an Output", mOut);
  assert.equal(JSON.parse(readFileSync(
    stateA + "/flower-relay-cache.json", "utf8")).lock.speed, 55);
  ok("Alternative Cache-Form kind cache.lock + cache-Feld angenommen, gespeichert, normalisiert weitergeleitet");

  // Cache-Spam-Fix: read-only Zieldatei + Strom volatiler
  // Updates -> Rename-Fallback schreibt, keine Warnungsflut.
  chmodSync(stateA + "/flower-relay-cache.json", 0o444);
  mDesk = desktop.mark();
  for (let i = 0; i < 20; i++) {
    desktop.send({ kind: "cache", cmd: { type: "cache.lock" },
      lock: { locked: true, speed: 50 + i, radio: 50 } });
  }
  await desktop.waitFor(m => m.kind === "relay.cache" &&
    m.what === "cache.lock" && m.ok, "Cache-Strom Ack", mDesk);
  await sleep(600);
  const cacheStream = JSON.parse(readFileSync(
    stateA + "/flower-relay-cache.json", "utf8"));
  assert.equal(cacheStream.lock.speed, 69,
    "finaler Stand trotz read-only Datei");
  const warnCount = (relayA.out.match(
    /Zwischenspeicher konnte nicht geschrieben/g) || []).length;
  assert.ok(warnCount <= 1, "max. eine Warnung: " + warnCount);
  ok("Cache-Strom read-only Ziel: Fallback schreibt, Warnungen " +
     warnCount);

  // --- Vertrauen: trust.request, Reconnect mit trust ---
  mDesk = desktop.mark(); mPhone = phone.mark();
  phone.send({ kind: "relay.cmd", cmd: { type: "trust.request" } });
  const trustReply = await phone.waitFor(m => m.kind === "relay.trust",
    "relay.trust ans Handy", mPhone);
  assert.equal(trustReply.trusted, true);
  assert.ok(trustReply.deviceToken && trustReply.deviceToken.length >= 32);
  const deviceToken = trustReply.deviceToken;
  await desktop.expectNone(m => m.kind === "relay.trust",
    "relay.trust an Desktop", mDesk);
  const trustFileRaw = readFileSync(stateA + "/flower-relay-trust.json", "utf8");
  assert.ok(!trustFileRaw.includes(deviceToken),
    "Geraete-Token darf nicht im Klartext in der Datei stehen");
  assert.equal(JSON.parse(trustFileRaw).hashes.length, 1);
  phone.close();
  await desktop.waitFor(m => m.kind === "relay.peerGone" &&
    m.peer.role === "phone" && m.phoneCount === 0, "peerGone Handy, phoneCount 0");
  phone = client(BASE, "phone", "phone-test", "&trust=" + deviceToken);
  await phone.open();
  const trustedHello = await phone.waitFor(m => m.kind === "relay.hello",
    "hello vertrautes Handy");
  assert.equal(trustedHello.you.trusted, true);
  assert.equal(trustedHello.cache.bundle.presets.marker, "cache-test");
  ok("trust.request -> Token nur ans Handy, Hash-Datei, Reconnect per trust, Cache im Hello");

  // --- Zweiter Desktop/Output ersetzt ersten ---
  mOut = output.mark();
  const desktop2 = client(BASE, "desktop", "desktop-2");
  await desktop2.open();
  const replaced = await desktop.waitFor(m => m.kind === "relay.replaced",
    "relay.replaced an alten Desktop");
  assert.equal(replaced.peer.id, "desktop-2");
  await Promise.race([desktop.closed,
    sleep(3000).then(() => { throw new Error("alter Desktop nicht geschlossen"); })]);
  await output.waitFor(m => m.kind === "relay.peerJoined" &&
    m.peer.role === "desktop", "peerJoined neuer Desktop", mOut);
  await output.expectNone(m => m.kind === "relay.peerGone" &&
    m.peer.role === "desktop", "peerGone Desktop bei Ersetzung", mOut);
  desktop = desktop2;
  const d2Hello = await desktop.waitFor(m => m.kind === "relay.hello",
    "hello Desktop 2");
  assert.equal(d2Hello.pairing.token, TOKEN);
  assert.equal(d2Hello.desktopPresent, true);
  ok("Zweiter Desktop ersetzt ersten (replaced + close, kein peerGone)");

  mDesk = desktop.mark();
  const output2 = client(BASE, "output", "output-2");
  await output2.open();
  await output.waitFor(m => m.kind === "relay.replaced",
    "relay.replaced an alten Output");
  await Promise.race([output.closed,
    sleep(3000).then(() => { throw new Error("alter Output nicht geschlossen"); })]);
  await desktop.expectNone(m => m.kind === "relay.peerGone" &&
    m.peer.role === "output", "peerGone Output bei Ersetzung", mDesk);
  output = output2;
  ok("Zweiter Output ersetzt ersten (replaced + close, kein peerGone)");

  // --- pairing.regen: altes Token ungueltig ---
  mDesk = desktop.mark(); mPhone = phone.mark(); mOut = output.mark();
  desktop.send({ kind: "relay.cmd", cmd: { type: "pairing.regen" } });
  const pairingReply = await desktop.waitFor(m => m.kind === "relay.pairing",
    "relay.pairing nach regen", mDesk);
  const newToken = pairingReply.pairing.token;
  assert.ok(newToken && newToken !== TOKEN);
  assert.match(pairingReply.pairing.code, /^\d{6}$/);
  await phone.expectNone(m => m.kind === "relay.pairing",
    "Pairing ans Handy", mPhone);
  await output.expectNone(m => m.kind === "relay.pairing",
    "Pairing an Output", mOut);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&token=" + TOKEN), 403);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&token=" + newToken), 400);
  assert.equal(await wsHttpStatus(BASE, "role=phone&id=x&code=" + CODE), 403);
  ok("pairing.regen: altes Token/Code ungueltig, neues gueltig, nur Desktop sieht Pairing");

  // --- phone.disconnectAll ---
  mDesk = desktop.mark();
  desktop.send({ kind: "relay.cmd", cmd: { type: "phone.disconnectAll" } });
  const discReply = await desktop.waitFor(m => m.kind === "relay.pairing" &&
    m.disconnectedPhones >= 1, "disconnectAll-Antwort", mDesk);
  assert.ok(discReply);
  await Promise.race([phone.closed,
    sleep(3000).then(() => { throw new Error("Handy nicht getrennt"); })]);
  phone = client(BASE, "phone", "phone-test", "&token=" + newToken);
  await phone.open();
  await phone.waitFor(m => m.kind === "relay.hello", "Handy wieder verbunden");
  ok("phone.disconnectAll trennt Handys, Reconnect mit neuem Token");

  // --- trust.revokeAll: Vertrauen weg + Handys getrennt ---
  mDesk = desktop.mark();
  desktop.send({ kind: "relay.cmd", cmd: { type: "trust.revokeAll" } });
  const revokeReply = await desktop.waitFor(m => m.kind === "relay.trust" &&
    m.revoked === true, "revokeAll-Antwort", mDesk);
  assert.equal(revokeReply.trustedCount, 0);
  await Promise.race([phone.closed,
    sleep(3000).then(() => { throw new Error("Handy bei revokeAll nicht getrennt"); })]);
  assert.equal(await wsHttpStatus(BASE,
    "role=phone&id=x&trust=" + deviceToken), 403);
  assert.deepEqual(JSON.parse(readFileSync(
    stateA + "/flower-relay-trust.json", "utf8")).hashes, []);
  phone = client(BASE, "phone", "phone-test", "&token=" + newToken);
  await phone.open();
  ok("trust.revokeAll: Hashes geloescht, Handys getrennt, trust ungueltig");

  // --- Riesige Nachricht schliesst Verbindung ---
  const huge = client(BASE, "phone", "phone-huge", "&token=" + newToken);
  await huge.open();
  huge.ws.send("x".repeat(5 * 1024 * 1024));
  await Promise.race([huge.closed,
    sleep(4000).then(() => { throw new Error("Riesen-Nachricht: Verbindung offen"); })]);
  assert.ok((await fetch(BASE + "/healthz")).ok);
  ok("Nachricht > 4 MB schliesst Verbindung, Relay lebt weiter");

  // --- Ungueltiges JSON: nach 20 Strikes Schluss ---
  const invalid = client(BASE, "phone", "phone-invalid", "&token=" + newToken);
  await invalid.open();
  for (let i = 0; i < 25; i++) {
    try { invalid.ws.send("kein json " + i); } catch {}
  }
  await Promise.race([invalid.closed,
    sleep(4000).then(() => { throw new Error("Invalid-Strikes: Verbindung offen"); })]);
  ok("25x ungueltiges JSON schliesst Verbindung");

  // --- Flood: anhaltende Flut schliesst, andere unberuehrt ---
  const flood = client(BASE, "phone", "phone-flood", "&token=" + newToken);
  await flood.open();
  for (let i = 0; i < 4000; i++) {
    try {
      flood.ws.send(JSON.stringify({ fol: 1, v: 1, kind: "cmd",
        cmd: { type: "param.batch", n: i }, id: "phone-flood",
        mid: "flood:" + i }));
    } catch { break; }
  }
  await Promise.race([flood.closed,
    sleep(6000).then(() => { throw new Error("Flood-Verbindung nicht geschlossen"); })]);
  mOut = output.mark();
  desktop.send({ kind: "cmd", cmd: { type: "preset.loadSlot", slot: 1 } });
  await output.waitFor(m => m.cmd?.type === "preset.loadSlot" && m.cmd.slot === 1,
    "Relay nach Flood noch funktional", mOut);
  ok("Nachrichtenflut schliesst Verursacher, andere Clients unberuehrt");

  // --- Cache ueberlebt Relay-Neustart ---
  output.close(); desktop.close(); phone.close();
  await stopRelay(relayA);
  relayA = startRelay(PORT, ["-token", TOKEN, "-code", CODE], stateA);
  await waitHealth(PORT);
  desktop = client(BASE, "desktop", "desktop-restart");
  phone = client(BASE, "phone", "phone-restart", "&token=" + TOKEN);
  await Promise.all([desktop.open(), phone.open()]);
  const restartHello = await desktop.waitFor(m => m.kind === "relay.hello",
    "hello nach Neustart");
  assert.equal(restartHello.cache.bundle.presets.marker, "cache-test");
  assert.equal(restartHello.cache.lock.locked, true);
  assert.equal(restartHello.cache.remotePresets[0].id, "rp1");
  const restartPhoneHello = await phone.waitFor(m => m.kind === "relay.hello",
    "Handy-hello nach Neustart");
  assert.equal(restartPhoneHello.cache.bundle.presets.marker, "cache-test");
  ok("Cache nach Relay-Neustart im Hello (Desktop + Handy, Handy-Modus ohne Desktop moeglich)");
  desktop.close(); phone.close();
  await stopRelay(relayA);

  // --- Korrupte Cache-/Trust-Datei: ignorieren, nicht crashen ---
  writeFileSync(stateA + "/flower-relay-cache.json", "{kaputt!!");
  writeFileSync(stateA + "/flower-relay-trust.json", "auch kaputt");
  relayA = startRelay(PORT, ["-token", TOKEN, "-code", CODE], stateA);
  await waitHealth(PORT);
  desktop = client(BASE, "desktop", "desktop-corrupt");
  await desktop.open();
  const corruptHello = await desktop.waitFor(m => m.kind === "relay.hello",
    "hello mit korruptem Cache");
  assert.equal(corruptHello.cache, undefined);
  const aside = readdirSync(stateA).filter(f => f.includes(".corrupt-"));
  assert.ok(aside.length >= 2, "korrupte Dateien beiseite gelegt: " + aside);
  assert.match(relayA.out, /korrupt/);
  // Nach korrupt muss Schreiben wieder gehen.
  const mkC = desktop.mark();
  desktop.send({ kind: "cache", cmd: { type: "cache.lock" },
    lock: { locked: false } });
  const ackC = await desktop.waitFor(m => m.kind === "relay.cache",
    "cache-Ack nach korrupt", mkC);
  assert.equal(ackC.ok, true);
  assert.equal(JSON.parse(readFileSync(
    stateA + "/flower-relay-cache.json", "utf8")).lock.locked, false);
  ok("Korrupte Cache-/Trust-Datei ignoriert + gemeldet + beiseite, Schreiben geht wieder");
  desktop.close();
  await stopRelay(relayA);

  // --- Auth-Drosselung: 10 Fehlversuche -> 60 s Sperre ---
  const PORT_C = 18767;
  const stateC = mkdtempSync(tmpdir() + "/fol-relay-c-");
  const relayC = startRelay(PORT_C, ["-token", TOKEN, "-code", CODE], stateC);
  await waitHealth(PORT_C);
  for (let i = 0; i < 10; i++) {
    assert.equal(await wsHttpStatus(`http://127.0.0.1:${PORT_C}`,
      "role=phone&id=x&token=falsch" + i), 403);
  }
  assert.equal(await wsHttpStatus(`http://127.0.0.1:${PORT_C}`,
    "role=phone&id=x&token=" + TOKEN), 403,
    "nach 10 Fehlversuchen muss auch das richtige Token gesperrt sein");
  // Desktop (Loopback-Rolle) bleibt unberuehrt.
  const deskC = client(`http://127.0.0.1:${PORT_C}`, "desktop", "desktop-c");
  await deskC.open();
  await deskC.waitFor(m => m.kind === "relay.hello", "Desktop trotz Handy-Sperre");
  deskC.close();
  ok("Auth-Drosselung: 10 Fehlversuche sperren Handy-Auth der IP, Desktop geht weiter");

  // --- Port belegt: klare Meldung + Exit != 0 ---
  const dup = spawn(BIN, ["-mode", "none", "-port", String(PORT_C),
    "-state-dir", stateC, "-app-file", APP_FILE],
    { stdio: ["ignore", "pipe", "pipe"] });
  let dupOut = "";
  dup.stdout.on("data", d => { dupOut += d; });
  dup.stderr.on("data", d => { dupOut += d; });
  const dupExit = await Promise.race([
    new Promise(r => dup.once("exit", r)),
    sleep(5000).then(() => { dup.kill("SIGKILL"); return "timeout"; }),
  ]);
  assert.notEqual(dupExit, 0);
  assert.notEqual(dupExit, "timeout");
  assert.match(dupOut, /Port/);
  ok("Port belegt: deutsche Fehlermeldung + Exit != 0 (" + dupExit + ")");
  await stopRelay(relayC);

  // --- Kompatibilitaet Browser-Probe: --no-launch/--port/--app-file ---
  const PORT_D = 18768;
  const stateD = mkdtempSync(tmpdir() + "/fol-relay-d-");
  const relayD = spawn(BIN,
    ["--no-launch", "--port", String(PORT_D), "--app-file", APP_FILE,
     "-state-dir", stateD],
    { stdio: ["ignore", "pipe", "pipe"] });
  procs.push(relayD);
  await waitHealth(PORT_D);
  // Ohne -lan nur Loopback: lokales Handy ohne Token (Tests).
  const phoneD = client(`http://127.0.0.1:${PORT_D}`, "phone", "phone-d");
  const deskD = client(`http://127.0.0.1:${PORT_D}`, "desktop", "desktop-d");
  await Promise.all([phoneD.open(), deskD.open()]);
  const helloD = await deskD.waitFor(m => m.kind === "relay.hello",
    "hello ohne LAN");
  assert.equal(helloD.pairing.enabled, false);
  assert.deepEqual(helloD.pairing.lan, []);
  ok("--no-launch/--port/--app-file kompatibel, ohne LAN kein Pairing-Ziel");

  // --- Heartbeat: toter Client (kein Pong) faellt nach ~12 s ---
  const deadStart = Date.now();
  const deadClosed = await new Promise((resolve) => {
    const sock = net.connect(PORT_D, "127.0.0.1", () => {
      const key = Buffer.from("0123456789abcdef").toString("base64");
      sock.write(
        "GET /ws?role=phone&id=phone-dead&label=phone-dead HTTP/1.1\r\n" +
        "Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n\r\n");
    });
    sock.on("data", () => {}); // Pings ignorieren, nie Pong senden
    sock.on("close", () => resolve(Date.now() - deadStart));
    sock.on("error", () => resolve(Date.now() - deadStart));
    setTimeout(() => { sock.destroy(); resolve(-1); }, 20000);
  });
  assert.ok(deadClosed >= 8000 && deadClosed <= 18000,
    "toter Client muss nach ~12 s fallen, war: " + deadClosed + " ms");
  ok("Heartbeat: toter Client ohne Pong nach " +
    Math.round(deadClosed / 1000) + " s geschlossen");
  phoneD.close(); deskD.close();
  await stopRelay(relayD);

  // --- Phase 1.2 „Alles schließen“: nur Desktop darf ---
  // Relay im Handy-Modus startet nur den (Test-)SpoutBrowser-
  // Child, kein Chrome. Test-Child schreibt seine PID und
  // haelt einen eigenen Sleep-Child (Prozessbaum).
  const PORT_E = 18769;
  const stateE = mkdtempSync(tmpdir() + "/fol-relay-e-");
  const childPidFile = stateE + "/child.pid";
  const childScript = stateE + "/fake-spoutbrowser.sh";
  writeFileSync(childScript,
    "#!/bin/sh\necho $$ > " + childPidFile + "\nsleep 60 &\nwait\n",
    { mode: 0o755 });
  const relayE = spawn(BIN,
    ["-mode", "handy", "-lan", "-port", String(PORT_E),
     "-state-dir", stateE, "-app-file", APP_FILE,
     "-token", TOKEN, "-code", CODE,
     "-spoutbrowser", childScript, "-presentation", "black"],
    { stdio: ["ignore", "pipe", "pipe"] });
  procs.push(relayE);
  relayE.out = "";
  relayE.stdout.on("data", d => { relayE.out += d; });
  relayE.stderr.on("data", d => { relayE.out += d; });
  await waitHealth(PORT_E);
  for (let i = 0; i < 40 && !existsSync(childPidFile); i++)
    await sleep(150);
  assert.ok(existsSync(childPidFile), "Test-Child muss laufen");
  const childPid = Number(readFileSync(childPidFile, "utf8").trim());
  assert.ok(childPid > 0);
  const baseE = `http://127.0.0.1:${PORT_E}`;
  const deskE = client(baseE, "desktop", "desktop-e");
  const outE = client(baseE, "output", "output-e");
  const phoneE = client(baseE, "phone", "phone-e",
    "&token=" + TOKEN);
  await Promise.all([deskE.open(), outE.open(), phoneE.open()]);
  await deskE.waitFor(m => m.kind === "relay.hello", "hello E");
  // Handy darf Shutdown NICHT ausloesen.
  const mE = deskE.mark();
  phoneE.send({ kind: "relay.cmd", type: "relay.shutdown",
    cmd: { type: "relay.shutdown" } });
  await deskE.expectNone(m => m.kind === "relay.shutdown",
    "Handy-Shutdown darf nichts ausloesen", mE, 500);
  assert.ok((await fetch(baseE + "/healthz")).ok,
    "Relay muss nach Handy-Shutdown-Versuch weiterlaufen");
  ok("Alles schließen: Handy-Rolle kann Shutdown nicht auslösen, Relay läuft weiter");
  // Desktop loest aus: alle benachrichtigt, Child-Baum tot,
  // Listener zu, Relay-Exit 0.
  deskE.send({ kind: "relay.cmd", type: "relay.shutdown",
    cmd: { type: "relay.shutdown" } });
  const shut = await deskE.waitFor(
    m => m.kind === "relay.shutdown", "Shutdown-Bestaetigung");
  assert.equal(shut.address, "/fol/relay/shutdown");
  await phoneE.waitFor(m => m.kind === "relay.shutdown",
    "Handy wird benachrichtigt");
  await outE.waitFor(m => m.kind === "relay.shutdown",
    "Output wird benachrichtigt");
  const relayExit = await Promise.race([
    new Promise(r => relayE.once("exit", r)),
    sleep(6000).then(() => "timeout"),
  ]);
  assert.equal(relayExit, 0, "Relay muss mit Exit 0 enden");
  let childAlive = true;
  try { process.kill(childPid, 0); } catch { childAlive = false; }
  assert.equal(childAlive, false,
    "eigener SpoutBrowser-Test-Child muss beendet sein");
  let listenerOpen = true;
  try { await fetch(baseE + "/healthz"); }
  catch { listenerOpen = false; }
  assert.equal(listenerOpen, false, "Listener muss geschlossen sein");
  ok("Alles schließen: Desktop-Shutdown benachrichtigt alle, beendet eigenen Child-Baum + Relay (Exit 0), Listener zu");


  // --- Test 2 „SpoutBrowser-Output öffnen“ + Hello-Dedupe ---
  // Relay ohne Auto-Launch, Fake-SpoutBrowser per
  // -spoutbrowser: Handy darf nicht, Desktop startet,
  // Doppelstart abgelehnt, nach Child-Tod Neustart ok,
  // Alles schließen beendet auch den neu gestarteten.
  const PORT_F = 18770;
  const stateF = mkdtempSync(tmpdir() + "/fol-relay-f-");
  const childPidFileF = stateF + "/child.pid";
  const childScriptF = stateF + "/fake-spoutbrowser.sh";
  writeFileSync(childScriptF,
    "#!/bin/sh\necho $$ > " + childPidFileF + "\nsleep 60 &\nwait\n",
    { mode: 0o755 });
  const relayF = startRelay(PORT_F,
    ["-token", TOKEN, "-code", CODE,
     "-spoutbrowser", childScriptF, "-presentation", "black"],
    stateF);
  await waitHealth(PORT_F);
  const baseF = `http://127.0.0.1:${PORT_F}`;
  const deskF = client(baseF, "desktop", "desktop-f");
  const phoneF = client(baseF, "phone", "phone-f",
    "&token=" + TOKEN);
  await Promise.all([deskF.open(), phoneF.open()]);
  await deskF.waitFor(m => m.kind === "relay.hello", "hello F");
  // Hello-Dedupe: 6x hello schnell hintereinander darf
  // hoechstens eine relay.hello-Antwort geben (vorher
  // Endlosschleife Output<->Relay, Preset-Klick-Bug).
  const markHello = deskF.mark();
  for (let i = 0; i < 6; i++) deskF.send({ kind: "hello" });
  await sleep(600);
  const helloReplies = deskF.inbox.slice(markHello)
    .filter(m => m.kind === "relay.hello").length;
  assert.ok(helloReplies <= 1,
    "Hello-Dedupe: max. 1 relay.hello/s, waren " + helloReplies);
  ok("Hello-Dedupe: keine relay.hello-Flut (Preset-Klick-Schleife gekappt)");
  // Handy darf SpoutBrowser nicht oeffnen.
  const markPhone = phoneF.mark();
  phoneF.send({ kind: "relay.cmd", type: "spout.open",
    cmd: { type: "spout.open" } });
  await phoneF.expectNone(m => m.kind === "relay.spout",
    "Handy-spout.open darf keine Antwort/Start ausloesen",
    markPhone, 500);
  assert.equal(existsSync(childPidFileF), false,
    "Handy-spout.open darf keinen Child starten");
  ok("SpoutBrowser-Output öffnen: Handy-Rolle abgelehnt, kein Start");
  // Desktop startet.
  deskF.send({ kind: "relay.cmd", type: "spout.open",
    cmd: { type: "spout.open" } });
  const open1 = await deskF.waitFor(
    m => m.kind === "relay.spout", "relay.spout Antwort");
  assert.equal(open1.ok, true, "Desktop-spout.open muss ok sein");
  assert.equal(open1.address, "/fol/relay/spout/open");
  for (let i = 0; i < 40 && !existsSync(childPidFileF); i++)
    await sleep(150);
  assert.ok(existsSync(childPidFileF), "Child muss laufen");
  const childPidF1 = Number(
    readFileSync(childPidFileF, "utf8").trim());
  assert.ok(childPidF1 > 0);
  ok("SpoutBrowser-Output öffnen: Desktop startet eigenen Child");
  // Doppelstart ehrlich abgelehnt.
  const markDup = deskF.mark();
  deskF.send({ kind: "relay.cmd", type: "spout.open",
    cmd: { type: "spout.open" } });
  const open2 = await deskF.waitFor(
    m => m.kind === "relay.spout", "Doppelstart-Antwort", markDup);
  assert.equal(open2.ok, false,
    "Doppelstart muss abgelehnt werden");
  assert.ok(String(open2.error || "").length > 0);
  ok("SpoutBrowser-Output öffnen: Doppelstart abgelehnt (kein zweiter Sender)");
  // Child von Hand schliessen (wie Fenster zu), dann Neustart.
  process.kill(childPidF1, "SIGKILL");
  await sleep(700);
  const markRe = deskF.mark();
  deskF.send({ kind: "relay.cmd", type: "spout.open",
    cmd: { type: "spout.open" } });
  const open3 = await deskF.waitFor(
    m => m.kind === "relay.spout", "Neustart-Antwort", markRe);
  assert.equal(open3.ok, true,
    "Neustart nach Child-Tod muss ok sein: " +
    JSON.stringify(open3));
  await sleep(400);
  const childPidF2 = Number(
    readFileSync(childPidFileF, "utf8").trim());
  assert.ok(childPidF2 > 0 && childPidF2 !== childPidF1,
    "Neuer Child mit neuer PID erwartet");
  ok("SpoutBrowser-Output öffnen: Neustart nach Schließen geht");
  // Alles schließen beendet auch den neu gestarteten Child.
  deskF.send({ kind: "relay.cmd", type: "relay.shutdown",
    cmd: { type: "relay.shutdown" } });
  await deskF.waitFor(m => m.kind === "relay.shutdown",
    "Shutdown F");
  const relayExitF = await Promise.race([
    new Promise(r => relayF.once("exit", r)),
    sleep(8000).then(() => "timeout"),
  ]);
  assert.equal(relayExitF, 0, "Relay F muss mit Exit 0 enden");
  let childAliveF = true;
  try { process.kill(childPidF2, 0); }
  catch { childAliveF = false; }
  assert.equal(childAliveF, false,
    "Neu gestarteter Child muss mit beendet sein");
  ok("Alles schließen beendet auch den per Button neu gestarteten SpoutBrowser");

  // --- Test 2 Flashwave + Audio-Hauptschalter ---
  // Handy darf beides (Live-Befehle wie Presetwechsel),
  // Output bekommt sie mit OSC-Adresse; gefaelschte
  // relay.*-Kinds werden abgelehnt (kein Routing).
  const PORT_G = 18771;
  const stateG = mkdtempSync(tmpdir() + "/fol-relay-g-");
  const relayG = startRelay(PORT_G,
    ["-token", TOKEN, "-code", CODE], stateG);
  await waitHealth(PORT_G);
  const baseG = `http://127.0.0.1:${PORT_G}`;
  const outG = client(baseG, "output", "output-g");
  const phoneG = client(baseG, "phone", "phone-g",
    "&token=" + TOKEN);
  const deskG = client(baseG, "desktop", "desktop-g");
  await Promise.all([outG.open(), phoneG.open(), deskG.open()]);
  await sleep(300);
  let markG = outG.mark();
  phoneG.send({ kind: "cmd",
    cmd: { type: "trigger", kind: "radio" } });
  const trigG = await outG.waitFor(
    m => m.kind === "cmd" && m.cmd &&
      m.cmd.type === "trigger",
    "Handy-Flashwave an Output", markG);
  assert.equal(trigG.address, "/fol/trigger");
  assert.equal(trigG.origin.role, "phone");
  ok("Flashwave: Handy-Trigger erreicht Output (/fol/trigger)");
  markG = outG.mark();
  phoneG.send({ kind: "cmd",
    cmd: { type: "audioMaster.set", on: false } });
  const amG = await outG.waitFor(
    m => m.kind === "cmd" && m.cmd &&
      m.cmd.type === "audioMaster.set",
    "Handy-Audio-Hauptschalter an Output", markG);
  assert.equal(amG.address, "/fol/audio/master");
  assert.equal(amG.cmd.on, false);
  ok("Audio-Hauptschalter: Handy darf schalten (/fol/audio/master)");
  markG = outG.mark();
  deskG.send({ kind: "cmd",
    cmd: { type: "audioMaster.set", on: true } });
  const amG2 = await outG.waitFor(
    m => m.kind === "cmd" && m.cmd &&
      m.cmd.type === "audioMaster.set" && m.cmd.on === true,
    "Desktop-Audio-Hauptschalter an Output", markG);
  assert.equal(amG2.origin.role, "desktop");
  ok("Audio-Hauptschalter: Desktop darf schalten (letzter Befehl gewinnt)");
  markG = outG.mark();
  phoneG.send({ kind: "relay.shutdown",
    cmd: { type: "relay.shutdown" } });
  await outG.expectNone(
    m => m.kind === "relay.shutdown",
    "gefaelschtes relay.shutdown darf nicht routen",
    markG, 500);
  ok("Ungueltig: gefaelschtes relay.*-Kind wird nicht geroutet");
  await stopRelay(relayG);

  // OSC-Tabellen in Go und Doku muessen gleich sein.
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

  console.log(`\n${passed} Tests bestanden, ${skipped} uebersprungen`);
} finally {
  for (const p of procs) {
    if (p.exitCode === null) p.kill("SIGKILL");
  }
}
