// Browser-Probe Phase 0: Relay + Steuerung + Output + Slim +
// oeffentliche Route in echtem Headless-Chrome.
// Voraussetzungen: Relay-Binary (RELAY_BIN), puppeteer-core
// (PUPPETEER_CORE=/pfad/node_modules/puppeteer-core oder
// installiert), Chrome (CHROME_BIN).
// Aufruf: RELAY_BIN=/tmp/flower-relay-linux \
//   PUPPETEER_CORE=/tmp/fol-test/node_modules/puppeteer-core \
//   CHROME_BIN=/opt/meta-chromium/chrome \
//   node tests/browser-probe.mjs
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert";

import { createRequire } from "node:module";
const require_ = createRequire(
  (process.env.PUPPETEER_CORE || process.cwd()) + "/");
const puppeteer = require_("puppeteer-core");
const PORT = 18766, STATIC = 18767;
const BASE = `http://127.0.0.1:${PORT}`;
const root = new URL("..", import.meta.url).pathname;
const shotDir = process.env.SHOT_DIR || "/tmp/fol-test";
mkdirSync(shotDir, { recursive: true });

const relay = spawn(process.env.RELAY_BIN,
  ["--no-launch", "--port", String(PORT),
   "--app-file", root + "index.html"],
  { stdio: ["ignore", "pipe", "pipe"] });
const indexHtml = readFileSync(root + "index.html");
const staticSrv = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(indexHtml);
});
await new Promise(r => staticSrv.listen(STATIC, "127.0.0.1", r));

const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const ok = n => { passed++; console.log("ok -", n); };
async function waitFor(page, fn, what, timeout = 15000) {
  try {
    await page.waitForFunction(fn, { timeout, polling: 200 });
  } catch {
    throw new Error("Timeout: " + what);
  }
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_BIN || "/opt/meta-chromium/chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required"],
});

try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + "/healthz")).ok) break; }
    catch { await sleep(200); }
  }

  // Output in eigenem Browser-Kontext (wie SpoutBrowser/CEF:
  // eigener Speicher, getrennt von Chrome-Steuerung).
  const outCtx = await browser.createBrowserContext();
  let output = await outCtx.newPage();
  await output.setViewport({ width: 1280, height: 800 });
  await output.evaluateOnNewDocument(() => {
    window.__gumCalls = 0;
    if (navigator.mediaDevices?.getUserMedia) {
      const orig = navigator.mediaDevices.getUserMedia
        .bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (...a) => {
        window.__gumCalls++;
        return orig(...a);
      };
    }
  });
  await output.goto(BASE + "/status");
  await output.evaluate(() =>
    localStorage.setItem("sentinel", "nicht-anfassen"));
  const storageBefore = await output.evaluate(() =>
    JSON.stringify(Object.entries(localStorage).sort()));
  await output.goto(BASE +
    "/?output=1&relay=1&w=1280&h=800&alpha=1&bg=none");
  await waitFor(output, () =>
    window.FOL_OUTPUT?.relayConnected(), "Output Relay verbunden");
  const canvasSize = await output.evaluate(() => {
    const c = document.getElementById("canvas");
    return [c.width, c.height];
  });
  assert.deepEqual(canvasSize, [1280, 800]);
  ok("Output Canvas exakt 1280x800, Relay verbunden");

  const ctlCtx = await browser.createBrowserContext();
  let control = await ctlCtx.newPage();
  await control.setViewport({ width: 1500, height: 950 });
  await control.goto(BASE + "/?steuerung=1&relay=1");
  await waitFor(control, () =>
    window.FOL_OUTPUT?.isConnected() &&
    window.FOL_OUTPUT?.relayConnected(), "Steuerung verbunden");
  await waitFor(output, () =>
    window.FOL_OUTPUT?.isConnected(), "Output sieht Steuerung");
  // Diagnose startet eingeklappt/inaktiv: kein Grid, keine
  // Vorschau, Deaktivieren-Button gesperrt.
  await control.evaluate(() => {
    const panel = document.querySelector(
      "section.panel[aria-labelledby='h-output']");
    if (panel?.classList.contains("collapsed"))
      panel.querySelector(".panel-toggle")?.click();
    panel?.scrollIntoView();
  });
  await sleep(300);
  const diag0 = await control.evaluate(() => ({
    state: window.FOL_OUTPUT?.diagState?.(),
    bodyHidden: document.getElementById("outputDiagBody")?.hidden,
    expanded: document.getElementById(
      "outputDiagToggle")?.getAttribute("aria-expanded"),
    stateText: document.getElementById(
      "outputDiagState")?.textContent,
    offDisabled: document.getElementById(
      "outputDiagOffBtn")?.disabled,
    grid: document.getElementById("outputGrid")?.textContent || "",
    imgHidden: document.getElementById("folPreviewImg")?.hidden,
    previewBtnVisible: (() => {
      const b = document.getElementById("outputPreviewBtn");
      return !!b && b.getBoundingClientRect().height > 0 &&
        !document.getElementById("outputDiagBody")
          .contains(b);
    })(),
    topStatus: document.getElementById("handyTopStatus")
      ?.textContent || "",
  }));
  assert.equal(diag0.state, "inactive");
  assert.equal(diag0.bodyHidden, true);
  assert.equal(diag0.expanded, "false");
  assert.equal(diag0.stateText, "inaktiv");
  assert.equal(diag0.offDisabled, true);
  assert.equal(diag0.grid, "");
  assert.equal(diag0.imgHidden, true);
  assert.equal(diag0.previewBtnVisible, true,
    "Vorschau-Button ausserhalb/sichtbar ohne Diagnose");
  assert.match(diag0.topStatus, /Handy nicht verbunden/);
  const outPreview0 = await output.evaluate(() =>
    window.FOL_OUTPUT.status().preview);
  assert.equal(outPreview0, false);
  ok("Steuerung + Output verbunden, Diagnose eingeklappt/inaktiv");

  // Tempo-Sperre: Start 50/50 gesperrt, Preset/Wuerfel
  // aendern nichts, manuell geht, entsperrt darf Preset.
  const lock0 = await control.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed,
    locked: SPEED_LOCK.locked,
    btn: document.getElementById("speedLockBtn")?.textContent,
    btnHidden: document.getElementById("speedLockBtn")?.hidden,
    label: document.querySelector(
      'label[for="cwSpeed"]')?.textContent,
  }));
  assert.deepEqual([lock0.speed, lock0.wave, lock0.locked],
    [50, 50, true]);
  assert.match(lock0.btn, /🔒/);
  assert.equal(lock0.btnHidden, false);
  assert.match(lock0.label, /🔒/);
  const lockOut0 = await output.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed,
    locked: SPEED_LOCK.locked,
    st: FOL_OUTPUT.status(),
  }));
  assert.deepEqual([lockOut0.speed, lockOut0.wave,
    lockOut0.locked], [50, 50, true]);
  assert.equal(lockOut0.st.speedLocked, true);
  await control.evaluate(() => {
    setTransitionLength(50);
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 3 });
  });
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "red" && !presetTransition,
    "red geladen (Tempo-Sperre)", 10000);
  let lockNow = await output.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed, lw: cw.lineWidth }));
  assert.deepEqual([lockNow.speed, lockNow.wave], [50, 50]);
  assert.equal(lockNow.lw, 91); // Rest laedt normal
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "surprise" }));
  await waitFor(output, () => !presetTransition,
    "Wuerfel fertig (Tempo-Sperre)", 10000);
  lockNow = await output.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed }));
  assert.deepEqual([lockNow.speed, lockNow.wave], [50, 50]);
  // Manuell verstellen geht gesperrt und friert ein
  await control.evaluate(() => {
    const a = document.getElementById("cwSpeed");
    a.value = 80;
    a.dispatchEvent(new Event("input", { bubbles: true }));
    const b = document.getElementById("cwWaveSpeed");
    b.value = 120;
    b.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(output, () =>
    cw.speed === 80 && cw.waveSpeed === 120,
    "manuelle Tempi im Output", 8000);
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 2 }));
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "standard" &&
    !presetTransition, "standard geladen (gesperrt)", 10000);
  lockNow = await output.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed }));
  assert.deepEqual([lockNow.speed, lockNow.wave], [80, 120]);
  // Entsperren: Preset darf Tempi aendern (red 54/121)
  await control.evaluate(() =>
    document.getElementById("speedLockBtn").click());
  await waitFor(output, () => SPEED_LOCK.locked === false,
    "Tempo-Sperre offen im Output", 8000);
  const lockOrigin = await output.evaluate(() =>
    FOL_OUTPUT.status().speedLockOrigin);
  assert.equal(lockOrigin, "desktop");
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 3 }));
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "red" && !presetTransition &&
    cw.speed === 54 && cw.waveSpeed === 121,
    "red-Tempi entsperrt im Output", 10000);
  // Wieder sperren friert aktuellen Wert ein (54/121)
  await control.evaluate(() =>
    document.getElementById("speedLockBtn").click());
  await waitFor(output, () => SPEED_LOCK.locked === true,
    "Tempo-Sperre wieder zu im Output", 8000);
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 2 }));
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "standard" &&
    !presetTransition, "standard geladen (wieder gesperrt)",
    10000);
  lockNow = await output.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed }));
  assert.deepEqual([lockNow.speed, lockNow.wave], [54, 121]);
  ok("Tempo-Sperre: Start 50/50, Preset/Wuerfel eingefroren, " +
     "manuell geht, entsperrt darf Preset, Re-Sperre friert ein");

  // Wuerfel AO: kein Radio-Burst/Kick, waveSpeed 30..100
  await control.evaluate(() => {
    document.getElementById("speedLockBtn").click();
    setTransitionLength(0);
  });
  await waitFor(output, () => SPEED_LOCK.locked === false &&
    transitionLengthSec() === 0,
    "Sperre offen + Uebergang 0 fuer Wuerfel-Test", 8000);
  const diceWaves = [];
  for (let i = 0; i < 12; i++) {
    await output.evaluate(() => {
      triggerAt = -1e9; grainTriggerAt = -1e9;
      seedPulseAt = -1e9; bassWaveAt = -1e9;
    });
    await control.evaluate(() =>
      FOL_CMD.dispatch({ type: "surprise" }));
    await waitFor(output, () => !presetTransition,
      "Wuerfel-Uebergang fertig", 8000);
    await sleep(250);
    const d = await output.evaluate(() => ({
      wave: cw.waveSpeed, trig: triggerAt,
      grainTrig: grainTriggerAt }));
    assert.equal(d.trig, -1e9,
      "Wuerfel ohne Radio-Trigger, Lauf " + i);
    assert.equal(d.grainTrig, -1e9,
      "Wuerfel ohne Kick/Partikel-Trigger, Lauf " + i);
    assert.ok(d.wave >= 30 && d.wave <= 100,
      "waveSpeed gewuerfelt 30..100: " + d.wave);
    diceWaves.push(d.wave);
  }
  ok("Wuerfel AO: 12x kein Burst, Radiowellen-Tempo " +
     Math.min(...diceWaves) + ".." + Math.max(...diceWaves) +
     " (max 100)");
  // Zustand fuer Folgetests wiederherstellen: red 54/121,
  // gesperrt, Uebergang 0,5 s
  await control.evaluate(() => {
    setTransitionLength(50);
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 3 });
  });
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "red" && !presetTransition &&
    cw.speed === 54 && cw.waveSpeed === 121,
    "red wiederhergestellt nach Wuerfel-Test", 10000);
  await control.evaluate(() =>
    document.getElementById("speedLockBtn").click());
  await waitFor(output, () => SPEED_LOCK.locked === true,
    "Sperre wieder zu nach Wuerfel-Test", 8000);

  // Preset laden (Slot 3 = red, Bundle)
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 3 }));
  await waitFor(output, () =>
    window.FOL_OUTPUT.status().preset === "red" &&
    window.FOL_OUTPUT.live().dirty === false, "Preset red im Output");
  let live = await output.evaluate(() => FOL_OUTPUT.live());
  assert.equal(live.lastOrigin, "desktop");
  ok("Preset-Wechsel Desktop -> Output, Herkunft Desktop, sauber");

  // Parameter aendern -> geaendert, nicht gespeichert
  await control.evaluate(() => { cw.speed = 123; });
  await waitFor(output, () =>
    window.cw.speed === 123 && FOL_OUTPUT.live().dirty === true,
    "Parameter + dirty im Output");
  live = await output.evaluate(() => FOL_OUTPUT.live());
  assert.equal(live.lastAddress, "/fol/param/batch");
  // Anzeige steht in der (noch inaktiven) Diagnose; der
  // Live-Zustand der Steuerung spiegelt dirty trotzdem.
  await waitFor(control, () =>
    window.FOL_OUTPUT.live()?.dirty === true,
    "geaendert-Zustand in Steuerung gespiegelt");
  const gridInactive = await control.evaluate(() =>
    document.getElementById("outputGrid").textContent);
  assert.equal(gridInactive, "");
  ok("Parameter -> Output, dirty gespiegelt, Diagnose noch inaktiv");

  // Abbau/Aufbau + Uebergangszeit
  await control.evaluate(() => {
    // Auto-Aufbau aus: sonst ist Abbau die entschiedene
    // Abbau->Aufbau-Sequenz und buildTarget kehrt auf 1 zurueck.
    FOL_CMD.dispatch({ type: "autobuild.enabled", value: false });
    FOL_CMD.dispatch({ type: "transition.length", value: 50 }); // 0,5 s (x0,01)
    FOL_CMD.dispatch({ type: "teardown" });
  });
  await waitFor(output, () =>
    FOL_OUTPUT.status().buildTarget === 0, "Abbau im Output");
  await sleep(900);
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "build" }));
  await waitFor(output, () =>
    FOL_OUTPUT.status().buildTarget === 1, "Aufbau im Output");
  ok("Abbau/Aufbau + Uebergangszeit steuern Output");
  await control.evaluate(() => setTransitionLength(2000));
  await waitFor(output, () => transitionLengthSec() === 20,
    "Uebergangszeit 20 s im Output");
  await control.evaluate(() => setTransitionLength(500));
  await waitFor(output, () => transitionLengthSec() === 5,
    "Uebergangszeit zurueck auf 5 s");
  ok("Uebergangszeit verdoppelt: 0-20 s (vorher 0-10 s)");

  // AutoPlay
  await control.evaluate(() => {
    AUTOPLAY.dwellSec = 60;
    FOL_CMD.dispatch({ type: "autoplay.start" });
  });
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true, "AutoPlay laeuft");
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "autoplay.pause" }));
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.paused === true, "AutoPlay pausiert");
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "autoplay.stop" }));
  await waitFor(output, () =>
    !FOL_OUTPUT.status().autoPlay.playing &&
    !FOL_OUTPUT.status().autoPlay.paused, "AutoPlay aus");
  ok("AutoPlay Start/Pause/Stopp im Output");

  // AutoPlay-Schnellregler + Taste A + Zeitregler
  const quick = await control.evaluate(() => ({
    btn: !!document.getElementById("autoPlayQuickBtn"),
    slider: !!document.getElementById("autoPlayQuickDwell"),
  }));
  assert.deepEqual(quick, { btn: true, slider: true });
  await control.keyboard.press("a");
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true,
    "Taste A startet AutoPlay im Output");
  await control.evaluate(() => {
    const sl = document.getElementById("autoPlayQuickDwell");
    sl.value = 25;
    sl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.dwellSec === 25,
    "Zeitregler wirkt im Output");
  await control.keyboard.press("a");
  await waitFor(output, () =>
    !FOL_OUTPUT.status().autoPlay.playing,
    "Taste A stoppt AutoPlay im Output");
  const quick2 = await control.evaluate(() => ({
    trans: !!document.getElementById("transitionQuick"),
    prev: !!document.getElementById("presetPrevBtn"),
    next: !!document.getElementById("presetNextBtn"),
  }));
  assert.deepEqual(quick2, { trans: true, prev: true, next: true });
  await control.evaluate(() => {
    const sl = document.getElementById("transitionQuick");
    sl.value = 7.5;
    sl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(output, () => transitionLengthSec() === 7.5,
    "Uebergangs-Schnellregler wirkt im Output");
  await control.evaluate(() => {
    savePresetByName("Probe Pfeil");
    assignSavedPresetToSlot("Probe Pfeil", 4);
  });
  const slotBefore = await output.evaluate(() =>
    FOL_OUTPUT.status().slot);
  await control.evaluate(() =>
    document.getElementById("presetNextBtn").click());
  await sleep(1200);
  const slotAfter = await output.evaluate(() =>
    (typeof presetTransition !== "undefined" &&
     presetTransition && presetTransition.slotNo) ||
    FOL_OUTPUT.status().slot);
  console.log("ARROW", slotBefore, slotAfter,
    await control.evaluate(() => [
      activeSlot, JSON.stringify(effectivePresetSlots())]));
  assert.notEqual(slotAfter, slotBefore);
  ok("AutoPlay-Taste A + Schnellregler/Zeitregler neben Info");

  // Vorschau zweigeteilt: klein 384x240, dann Vollaufloesung
  // 1280x800; Bild fuellt das Overlay, Titel/Text aus,
  // Caption klein unten, aktiver Modus markiert.
  const previewState = () => control.evaluate(() => {
    const img = document.getElementById("folPreviewImg");
    const ov = document.getElementById("folOutputOverlay");
    const cap = document.getElementById("folPreviewCap");
    const title = ov?.querySelector(".fol-oo-title");
    const sub = ov?.querySelector(".fol-oo-sub");
    const ir = img?.getBoundingClientRect();
    const or_ = ov?.getBoundingClientRect();
    return {
      hidden: img?.hidden, natural: [img?.naturalWidth,
        img?.naturalHeight],
      srcJpeg: img?.src.startsWith("data:image/jpeg"),
      active: ov?.classList.contains("preview-active"),
      titleDisplay: title && getComputedStyle(title).display,
      subDisplay: sub && getComputedStyle(sub).display,
      cap: cap?.textContent || "",
      imgRect: ir && [ir.width, ir.height],
      ovRect: or_ && [or_.width, or_.height],
      smallPressed: document.getElementById(
        "outputPreviewBtn")?.getAttribute("aria-pressed"),
      fullPressed: document.getElementById(
        "outputPreviewFullBtn")?.getAttribute("aria-pressed"),
      smallLabel: document.getElementById(
        "outputPreviewBtn")?.textContent,
      fullLabel: document.getElementById(
        "outputPreviewFullBtn")?.textContent,
      mode: window.FOL_OUTPUT?.previewMode?.(),
    };
  });
  // Erst Ausklappen aktiviert die Diagnose.
  await control.evaluate(() =>
    document.getElementById("outputDiagToggle").click());
  const diag1 = await control.evaluate(() => ({
    state: window.FOL_OUTPUT?.diagState?.(),
    bodyHidden: document.getElementById("outputDiagBody")?.hidden,
    stateText: document.getElementById(
      "outputDiagState")?.textContent,
    offDisabled: document.getElementById(
      "outputDiagOffBtn")?.disabled,
    grid: document.getElementById("outputGrid")?.textContent || "",
  }));
  assert.equal(diag1.state, "active");
  assert.equal(diag1.bodyHidden, false);
  assert.equal(diag1.stateText, "aktiv");
  assert.equal(diag1.offDisabled, false);
  assert.match(diag1.grid, /Relay/);
  assert.match(diag1.grid, /verbunden/);
  ok("Diagnose erst nach Ausklappen aktiv, Werte sichtbar");
  await control.evaluate(() =>
    document.getElementById("outputPreviewBtn").click());
  await waitFor(control, () => {
    const img = document.getElementById("folPreviewImg");
    return img && !img.hidden &&
      img.src.startsWith("data:image/jpeg") &&
      img.naturalWidth === 384 && img.naturalHeight === 240;
  }, "Vorschau klein 384x240 vom Output", 10000);
  let pv = await previewState();
  assert.equal(pv.smallLabel, "Vorschau");
  assert.equal(pv.fullLabel, "Vollauflösung");
  assert.equal(pv.smallPressed, "true");
  assert.equal(pv.fullPressed, "false");
  assert.equal(pv.mode, "small");
  assert.equal(pv.active, true);
  assert.equal(pv.titleDisplay, "none");
  assert.equal(pv.subDisplay, "none");
  assert.match(pv.cap, /384 × 240/);
  assert.ok(Math.abs(pv.imgRect[0] - pv.ovRect[0]) < 2 &&
    Math.abs(pv.imgRect[1] - pv.ovRect[1]) < 2,
    "Bild fuellt Overlay: " + JSON.stringify(pv));
  const grid2 = await control.evaluate(() =>
    document.getElementById("outputGrid").textContent);
  assert.match(grid2, /Sender\/Viewport/);
  assert.match(grid2, /1280 × 800/);
  ok("Vorschau klein 384x240 fuellt Buehne, Titel/Text aus");

  await control.evaluate(() =>
    document.getElementById("outputPreviewFullBtn").click());
  await waitFor(control, () => {
    const img = document.getElementById("folPreviewImg");
    return img && !img.hidden &&
      img.src.startsWith("data:image/jpeg") &&
      img.naturalWidth === 1280 && img.naturalHeight === 800;
  }, "Vorschau Vollaufloesung 1280x800 vom Output", 15000);
  pv = await previewState();
  assert.equal(pv.smallPressed, "false");
  assert.equal(pv.fullPressed, "true");
  assert.equal(pv.mode, "full");
  assert.equal(pv.active, true);
  assert.equal(pv.titleDisplay, "none");
  assert.match(pv.cap, /Vollauflösung 1280 × 800/);
  assert.ok(Math.abs(pv.imgRect[0] - pv.ovRect[0]) < 2 &&
    Math.abs(pv.imgRect[1] - pv.ovRect[1]) < 2,
    "Vollaufloesung fuellt Overlay: " + JSON.stringify(pv));
  await control.screenshot(
    { path: shotDir + "/probe-preview-full.png" });
  // Erneuter Klick auf aktiven Modus schaltet aus.
  await control.evaluate(() =>
    document.getElementById("outputPreviewFullBtn").click());
  pv = await previewState();
  assert.equal(pv.hidden, true);
  assert.equal(pv.active, false);
  assert.notEqual(pv.titleDisplay, "none");
  assert.equal(pv.smallPressed, "false");
  assert.equal(pv.fullPressed, "false");
  assert.equal(pv.mode, "off");
  assert.equal(pv.cap, "");
  ok("Vorschau Vollaufloesung 1280x800, Modus-Wechsel + Aus");

  // Diagnose entkoppelt: Einklappen/Deaktivieren stoppt
  // eine laufende Vorschau NICHT; nur der Vorschau-Button
  // selbst schaltet sie aus.
  await control.evaluate(() =>
    document.getElementById("outputPreviewBtn").click());
  await waitFor(control, () => {
    const img = document.getElementById("folPreviewImg");
    return img && !img.hidden && img.naturalWidth === 384;
  }, "Vorschau klein wieder an", 10000);
  await control.evaluate(() =>
    document.getElementById("outputDiagToggle").click());
  let diag2 = await control.evaluate(() => ({
    state: window.FOL_OUTPUT?.diagState?.(),
    bodyHidden: document.getElementById("outputDiagBody")?.hidden,
    stateText: document.getElementById(
      "outputDiagState")?.textContent,
    imgHidden: document.getElementById("folPreviewImg")?.hidden,
    mode: window.FOL_OUTPUT?.previewMode?.(),
  }));
  assert.equal(diag2.state, "paused");
  assert.equal(diag2.bodyHidden, true);
  assert.equal(diag2.stateText, "pausiert");
  assert.equal(diag2.imgHidden, false,
    "Vorschau laeuft trotz eingeklappter Diagnose");
  assert.equal(diag2.mode, "small");
  await sleep(1600);
  const outPrevPaused = await output.evaluate(() =>
    window.FOL_OUTPUT.status().preview);
  assert.equal(outPrevPaused, true,
    "Output sendet weiter Frames bei Diagnose-Pause");
  ok("Diagnose Einklappen pausiert nur Werte, Vorschau laeuft");
  await control.evaluate(() =>
    document.getElementById("outputDiagToggle").click());
  await sleep(400);
  await control.evaluate(() =>
    document.getElementById("outputDiagOffBtn").click());
  diag2 = await control.evaluate(() => ({
    state: window.FOL_OUTPUT?.diagState?.(),
    bodyHidden: document.getElementById("outputDiagBody")?.hidden,
    stateText: document.getElementById(
      "outputDiagState")?.textContent,
    offDisabled: document.getElementById(
      "outputDiagOffBtn")?.disabled,
    imgHidden: document.getElementById("folPreviewImg")?.hidden,
    mode: window.FOL_OUTPUT?.previewMode?.(),
    grid: document.getElementById("outputGrid")?.textContent || "",
  }));
  assert.equal(diag2.state, "inactive");
  assert.equal(diag2.bodyHidden, true);
  assert.equal(diag2.stateText, "inaktiv");
  assert.equal(diag2.offDisabled, true);
  assert.equal(diag2.imgHidden, false,
    "Vorschau laeuft trotz deaktivierter Diagnose");
  assert.equal(diag2.mode, "small");
  assert.equal(diag2.grid, "");
  ok("Diagnose Deaktivieren laesst Vorschau an, eingeklappt/inaktiv");
  await control.evaluate(() =>
    document.getElementById("outputPreviewBtn").click());
  await waitFor(output, () =>
    window.FOL_OUTPUT.status().preview === false,
    "Vorschau-Button schaltet Frames aus", 10000);
  await sleep(800);
  const imgAfterOff = await control.evaluate(() =>
    document.getElementById("folPreviewImg")?.hidden);
  assert.equal(imgAfterOff, true);
  ok("Vorschau aus nur ueber Vorschau-Button");

  // Tastenbelegung im Hover-Tooltip (Stichprobe, nur
  // vorhandene Tasten, keine erfundenen).
  const titles = await control.evaluate(() => {
    const t = id => document.getElementById(id)?.title || "";
    return {
      quick: t("autoPlayQuickBtn"), play: t("playBtn"),
      auto: t("autoPlayToggleBtn"),
      fsAuto: t("fsAutoPlayToggleBtn"),
      fsTop: t("fsAutoPlayTopBtn"),
      radio: t("radioTriggerBtn"), fsRadio: t("fsTriggerBtn"),
      build: t("buildBtn"), teardown: t("teardownBtn"),
      fs: t("fsBtn"), fsExit: t("fsExitBtn"),
      undo: t("undoBtn"), redo: t("redoBtn"),
      fsUndo: t("fsUndoBtn"), fsRedo: t("fsRedoBtn"),
      prev: t("presetPrevBtn"), next: t("presetNextBtn"),
      buildmode: document.querySelector(
        "[data-buildmode='fly']")?.title || "",
      slot: document.querySelector(
        "#presetSlots .slot-btn")?.title || "",
    };
  });
  assert.match(titles.quick, /Taste A/);
  assert.match(titles.play, /Taste P oder Leertaste/);
  assert.match(titles.auto, /Taste A/);
  assert.match(titles.fsAuto, /Taste A/);
  assert.match(titles.fsTop, /Taste A/);
  assert.match(titles.radio, /Taste T/);
  assert.match(titles.fsRadio, /Taste T/);
  assert.match(titles.build, /\(B\)/);
  assert.match(titles.teardown, /\(X\)/);
  assert.match(titles.fs, /Alt\+Enter oder Taste V/);
  assert.match(titles.fsExit, /Esc, Alt\+Enter oder Taste V/);
  assert.match(titles.undo, /Strg\+Z/);
  assert.match(titles.redo, /Strg\+Shift\+Z oder Strg\+Y/);
  assert.match(titles.fsUndo, /Strg\+Z/);
  assert.match(titles.fsRedo, /Strg\+Shift\+Z oder Strg\+Y/);
  assert.match(titles.buildmode, /Taste F/);
  assert.match(titles.slot, /Taste 1/);
  assert.doesNotMatch(titles.prev, /Taste/);
  assert.doesNotMatch(titles.next, /Taste/);
  ok("Tasten-Toololtips: A/P/T/F/V/B/X/Strg+Z, Pfeile ohne Taste");

  // Stagger-Standard 50 + Fernbedienungs-Preset + Pause P
  const staggerStart = await control.evaluate(() =>
    STAGGER_START_PCT);
  assert.equal(staggerStart, 50);
  await control.evaluate(() => {
    setTransitionLength(1200);
    setTransitionStagger(50);
    document.getElementById("rpName").value = "Probe Langsam";
    document.getElementById("rpSave").click();
  });
  await control.evaluate(() => {
    setTransitionLength(200);
    setTransitionStagger(0);
  });
  await control.evaluate(() => {
    const btns = [...document.querySelectorAll("#rpList button")];
    btns.find(b => b.textContent === "Laden").click();
  });
  await waitFor(output, () =>
    transitionLengthSec() === 12 &&
    TRANSITION.staggerPct === 50,
    "Fernbedienungs-Preset im Output (12 s, Stagger 50)");
  await waitFor(control, () =>
    document.getElementById("transitionQuick")?.value === "12",
    "globale Uebergangszeit am Desktop sichtbar 12 s", 15000);
  const rpHint = await control.evaluate(() => ({
    status: document.getElementById("rpStatus")?.textContent,
    top: document.getElementById("transitionQuick")?.value,
    topOut: document.getElementById(
      "transitionQuickOut")?.textContent,
  }));
  assert.match(rpHint.status,
    /gesperrt, nicht übernommen/);
  assert.equal(rpHint.top, "12");
  assert.equal(rpHint.topOut, "12,0 s");
  await control.keyboard.press("a");
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true,
    "AutoPlay an fuer Pause-Test");
  await control.keyboard.press("p");
  await waitFor(output, () =>
    playing === false &&
    FOL_OUTPUT.status().autoPlay.paused === true,
    "Taste P pausiert Animation + AutoPlay im Output");
  await control.keyboard.press("p");
  await waitFor(output, () =>
    playing === true &&
    FOL_OUTPUT.status().autoPlay.playing === true,
    "Taste P setzt beides fort");
  await control.keyboard.press("a");
  ok("Stagger-Standard 50, Fernbedienungs-Preset, Pause P");

  // Globale Uebergangszeit: oberer Regler gilt fuer alle
  // Ausloeser (Pfeil/Aufbau/Abbau/AutoPlay/Art), gemessen
  // im Output mit 0,5 s und 12 s.
  await control.evaluate(() => {
    setAutoBuildEnabled(false);
    const t = document.getElementById("transitionQuick");
    t.value = 0.5;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    // Sofort Pfeil: Kommando traegt die Zeit selbst, kein
    // Warten auf den 50-ms-Parameter-Batch.
    document.getElementById("presetNextBtn").click();
  });
  await waitFor(output, () =>
    typeof presetTransition !== "undefined" &&
    presetTransition && presetTransition.durationMs === 500,
    "Pfeil-Uebergang 0,5 s im Output", 8000);
  const tArrow0 = Date.now();
  await waitFor(output, () => !presetTransition,
    "Pfeil-Uebergang 0,5 s fertig", 8000);
  const arrowMs = Date.now() - tArrow0;
  assert.ok(arrowMs < 2500, "Pfeil 0,5 s dauerte " + arrowMs);
  // Abbau/Aufbau messen (Auto-Aufbau aus)
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "teardown" }));
  const tDown0 = Date.now();
  try {
    await waitFor(output, () => buildProgress <= 0.01,
      "Abbau 0,5 s fertig", 8000);
  } catch (e) {
    console.log("DIAG Abbau", await output.evaluate(() => ({
      bp: buildProgress, bt: buildTarget,
      ab: AUTO_BUILD.enabled, tl: transitionLengthSec(),
      pt: presetTransition && {
        dur: presetTransition.durationMs,
        el: presetTransition.elapsedMs,
        auto: presetTransition.autoBuild,
        src: presetTransition.source },
      ap: { playing: AUTOPLAY.playing,
        paused: AUTOPLAY.paused, dwell: AUTOPLAY.dwellSec },
      preset: activePresetName, live: FOL_OUTPUT.live(),
    })));
    console.log("DIAG Abbau ctl", await control.evaluate(() => ({
      bt: buildTarget, ab: AUTO_BUILD.enabled,
      tl: transitionLengthSec(),
      ap: { playing: AUTOPLAY.playing,
        paused: AUTOPLAY.paused },
    })));
    throw e;
  }
  assert.ok(Date.now() - tDown0 < 2500, "Abbau zu lang");
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "build" }));
  await waitFor(output, () => buildProgress >= 0.99,
    "Aufbau 0,5 s fertig", 8000);
  // Oberer Regler 12 s: alle anderen Regler synchron,
  // Pfeil + Art Fliegen + AutoPlay exakt 12000 ms.
  const sync12 = await control.evaluate(() => {
    const t = document.getElementById("transitionQuick");
    t.value = 12;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    setTransitionType("fly");
    return {
      len: transitionLengthSec(),
      panel: document.getElementById("cwBuildDuration")?.value,
      panel2: document.getElementById(
        "cwPresetTransition")?.value,
      fs: document.getElementById("fsBuildDuration")?.value,
      out: document.getElementById(
        "transitionQuickOut")?.textContent,
    };
  });
  assert.equal(sync12.len, 12);
  assert.equal(sync12.panel, "1200");
  assert.equal(sync12.panel2, "1200");
  assert.equal(sync12.fs, "1200");
  assert.equal(sync12.out, "12,0 s");
  await control.evaluate(() =>
    document.getElementById("presetNextBtn").click());
  await waitFor(output, () =>
    presetTransition && presetTransition.durationMs === 12000 &&
    presetTransition.fadeOut === "fly",
    "Pfeil Fliegen 12 s im Output", 8000);
  await sleep(1100);
  const still12 = await output.evaluate(() => ({
    running: !!presetTransition,
    elapsed: presetTransition?.elapsedMs || 0,
    len: transitionLengthSec(),
  }));
  assert.equal(still12.running, true);
  assert.ok(still12.elapsed > 400 && still12.elapsed < 3000,
    "12-s-Uebergang Fortschritt " + still12.elapsed);
  assert.equal(still12.len, 12);
  // AutoPlay-Wechsel mit derselben Zeit (Vorlauf 0 fuer
  // exakte Messung; Vorlauf ueberlappt sonst die Phasen).
  await control.evaluate(() => {
    setTransitionType("alternate");
    setAutoBuildLead(0);
    setAutoPlayDwell(3);
    const t = document.getElementById("transitionQuick");
    t.value = 0.5;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("presetNextBtn").click();
  });
  await waitFor(output, () => !presetTransition,
    "12-s-Uebergang durch 0,5 s abgeloest", 8000);
  await control.evaluate(() => {
    const t = document.getElementById("transitionQuick");
    t.value = 12;
    t.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "autoplay.stop" }));
  await sleep(400);
  await control.evaluate(() =>
    document.getElementById("autoPlayQuickBtn").click());
  await waitFor(output, () =>
    presetTransition && presetTransition.autoBuild &&
    presetTransition.durationMs === 12000,
    "AutoPlay-Wechsel 12 s im Output", 15000);
  await control.evaluate(() =>
    document.getElementById("autoPlayQuickBtn").click());
  await control.evaluate(() => {
    setAutoBuildLead(50);
    setAutoBuildEnabled(true);
    const t = document.getElementById("transitionQuick");
    t.value = 0.5;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("presetNextBtn").click();
  });
  await waitFor(output, () => !presetTransition,
    "AutoPlay-12-s-Uebergang abgeloest", 8000);
  ok("Globale Uebergangszeit gemessen: Pfeil/Abbau/Aufbau " +
     "0,5 s, Pfeil Fliegen + AutoPlay 12 s, Regler synchron");

  // Audio: Steuerung analysiert (Fake-Mikrofon), Output nur Pegel
  await control.evaluate(() => toggleMic());
  await waitFor(control, () => audioLevels.active === true,
    "Audio in Steuerung aktiv", 10000);
  await waitFor(output, () =>
    FOL_OUTPUT.status().audioActive === true,
    "Audio-Pegel im Output", 10000);
  const gum = await output.evaluate(() => window.__gumCalls);
  assert.equal(gum, 0);
  await control.evaluate(() => toggleMic());
  ok("Audio-Besitzer Steuerung, Output oeffnet kein Mikrofon");

  // Output-Storage byte-identisch, kein Hinweis im Bild
  const storageAfter = await output.evaluate(() =>
    JSON.stringify(Object.entries(localStorage).sort()));
  assert.equal(storageAfter, storageBefore);
  const hintShown = await output.evaluate(() =>
    !!document.querySelector(".fol-output-hint.show"));
  assert.equal(hintShown, false);
  ok("Output-Storage byte-identisch, kein Hinweis im Spout-Bild");
  await output.screenshot({ path: shotDir + "/probe-output.png" });
  await control.screenshot({ path: shotDir + "/probe-control.png" });

  // Reconnect: Steuerung weg -> Output AutoPlay-Fallback,
  // neue Steuerung uebernimmt Output-Zustand, pusht nie stale.
  const before = await output.evaluate(() => ({
    preset: FOL_OUTPUT.status().preset,
    speed: cw.speed, wave: cw.waveSpeed,
    locked: SPEED_LOCK.locked, lw: cw.lineWidth,
    live: FOL_OUTPUT.live(),
  }));
  await control.close();
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true,
    "AutoPlay-Fallback nach Steuerungsabbruch", 12000);
  ok("Steuerung weg -> Output haelt Stand + AutoPlay-Fallback");

  control = await ctlCtx.newPage();
  await control.setViewport({ width: 1500, height: 950 });
  await control.goto(BASE + "/?steuerung=1&relay=1");
  await waitFor(control, () =>
    window.FOL_OUTPUT?.isConnected() &&
    !window.FOL_OUTPUT?.awaitingAdopt() &&
    window.FOL_OUTPUT?.live()?.hasLive,
    "Neue Steuerung hat Output-Zustand uebernommen", 15000);
  // Reconnect adoptiert Tempi + Schloss (kein Reset)
  for (let i = 0; i < 40; i++) {
    const a = await control.evaluate(() => ({
      p: activePresetName, s: cw.speed, w: cw.waveSpeed,
      l: SPEED_LOCK.locked }));
    const b = await output.evaluate(() => ({
      p: FOL_OUTPUT.status().preset, s: cw.speed,
      w: cw.waveSpeed, l: SPEED_LOCK.locked }));
    if (a.p === b.p && a.s === b.s && a.w === b.w &&
        a.l === b.l) break;
    await sleep(300);
  }
  const adopted = await control.evaluate(() => ({
    preset: activePresetName, speed: cw.speed,
    wave: cw.waveSpeed, locked: SPEED_LOCK.locked,
    lw: cw.lineWidth, live: FOL_OUTPUT.live(),
  }));
  const outNow = await output.evaluate(() => ({
    preset: FOL_OUTPUT.status().preset, speed: cw.speed,
    wave: cw.waveSpeed, locked: SPEED_LOCK.locked,
    lw: cw.lineWidth,
  }));
  assert.equal(adopted.preset, outNow.preset);
  // Reconnect (Handy-Grill 4a): laufende Tempi + Schloss
  // adoptiert, kein Reset auf 50/50, kein stale Push.
  assert.deepEqual([adopted.speed, adopted.wave,
    adopted.locked],
    [before.speed, before.wave, before.locked]);
  assert.deepEqual([outNow.speed, outNow.wave,
    outNow.locked],
    [before.speed, before.wave, before.locked]);
  // lineWidth darf sich durch AutoPlay-Fallback geaendert haben
  assert.equal(adopted.live.dirty, before.live.dirty);
  ok("Reconnect uebernimmt Output-Zustand, kein stale Push " +
     `(Preset ${outNow.preset}, Tempi/Schloss adoptiert)`);

  // Oeffentliche Route: kein Output-/Remote-Code, kein Panel 11
  const pubCtx = await browser.createBrowserContext();
  const pub = await pubCtx.newPage();
  await pub.setViewport({ width: 1280, height: 800 });
  await pub.goto(`http://127.0.0.1:${STATIC}/s/flower/` +
    `?relay=${encodeURIComponent("ws://127.0.0.1:" + PORT + "/ws")}`);
  await sleep(2500);
  const pubInfo = await pub.evaluate(() => ({
    loaded: document.documentElement.getAttribute("data-fol-loaded"),
    hasOutputBtn: !!document.getElementById("outputOpenBtn"),
    hasFolOutput: typeof window.FOL_OUTPUT !== "undefined",
    hasSlim: typeof window.FOL_SLIM !== "undefined",
  }));
  assert.ok(!String(pubInfo.loaded).includes("output"), pubInfo.loaded);
  assert.equal(pubInfo.hasOutputBtn, false);
  assert.equal(pubInfo.hasFolOutput, false);
  assert.equal(pubInfo.hasSlim, false);
  ok("Oeffentliche Route laedt keinen Remote-/Output-Code: " +
     pubInfo.loaded);

  // Schlanke Standalone
  const slimCtx = await browser.createBrowserContext();
  const slim = await slimCtx.newPage();
  await slim.setViewport({ width: 1280, height: 800 });
  await slim.goto(BASE + "/?slim=1");
  await waitFor(slim, () => !!window.FOL_SLIM, "Slim geladen");
  const slimInfo = await slim.evaluate(() => ({
    slots: document.querySelectorAll(".fol-slim-slot").length,
    loaded: document.documentElement.getAttribute("data-fol-loaded"),
    bootSlim: !!window.FOL?.boot?.slim,
    hasDesktopPanel: !!document.querySelector(".controls"),
  }));
  assert.equal(slimInfo.slots, 10);
  assert.equal(slimInfo.bootSlim, true);
  assert.equal(slimInfo.hasDesktopPanel, false);
  await slim.evaluate(() => {
    document.querySelectorAll(".fol-slim-slot")[1].click();
  });
  await waitFor(slim, () => activePresetName === "standard",
    "Slim Preset Slot 2");
  await slim.evaluate(() => {
    const t = document.getElementById("slimTempo");
    t.value = 90;
    t.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("slimPresetName").value = "Probe Slim";
    document.getElementById("slimSave").click();
  });
  await waitFor(slim, () =>
    !!savedPresets()["Probe Slim"] && !FOL_SLIM.isDirty(),
    "Slim Preset gespeichert");
  await slim.reload();
  await waitFor(slim, () =>
    !!window.FOL_SLIM && !!savedPresets()["Probe Slim"],
    "Slim Preset nach Reload da");
  await slim.screenshot({ path: shotDir + "/probe-slim.png" });
  ok("Schlanke Standalone: Presets/Regler/Speichern/Reload, " +
     "kein Desktop-Code");

  // Reset/Werkseinstellung: 50/50 + gesperrt
  await control.evaluate(() => {
    setTransitionLength(50);
    FOL_CMD.dispatch({ type: "speedLock.set", locked: false });
    cw.speed = 90; cw.waveSpeed = 200;
  });
  await waitFor(output, () =>
    cw.speed === 90 && cw.waveSpeed === 200,
    "Manuelle Tempi vor Reset im Output", 8000);
  await sleep(600); // Parameter-Batch ausspuelen
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "reset" }));
  try {
    await waitFor(output, () =>
      cw.speed === 50 && cw.waveSpeed === 50 &&
      SPEED_LOCK.locked === true && !presetTransition,
      "Reset 50/50 gesperrt im Output", 12000);
  } catch (e) {
    console.log("DIAG Reset out", await output.evaluate(() => ({
      sp: cw.speed, ws: cw.waveSpeed, locked: SPEED_LOCK.locked,
      pt: !!presetTransition, tl: transitionLengthSec(),
      preset: activePresetName })));
    console.log("DIAG Reset ctl", await control.evaluate(() => ({
      sp: cw.speed, ws: cw.waveSpeed, locked: SPEED_LOCK.locked,
      tl: transitionLengthSec() })));
    throw e;
  }
  const resetCtl = await control.evaluate(() => ({
    speed: cw.speed, wave: cw.waveSpeed,
    locked: SPEED_LOCK.locked }));
  assert.deepEqual([resetCtl.speed, resetCtl.wave,
    resetCtl.locked], [50, 50, true]);
  ok("Reset/Werkseinstellung Standard: Tempi 50/50 + gesperrt");

  // Frischer Show-Start: Output neu -> 50/50 gesperrt,
  // auch wenn Steuerung vorher manuell/entsperrt war.
  await control.evaluate(() => {
    FOL_CMD.dispatch({ type: "speedLock.set", locked: false });
    const a = document.getElementById("cwSpeed");
    a.value = 90;
    a.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitFor(output, () =>
    cw.speed === 90 && SPEED_LOCK.locked === false,
    "manuell/entsperrt vor Output-Neustart", 8000);
  await output.close();
  await sleep(500);
  output = await outCtx.newPage();
  await output.setViewport({ width: 1280, height: 800 });
  await output.goto(BASE +
    "/?output=1&relay=1&w=1280&h=800&alpha=1&bg=none");
  await waitFor(output, () =>
    window.FOL_OUTPUT?.isConnected() &&
    cw.speed === 50 && cw.waveSpeed === 50 &&
    SPEED_LOCK.locked === true,
    "Frischer Output 50/50 gesperrt", 15000);
  await waitFor(control, () =>
    cw.speed === 50 && cw.waveSpeed === 50 &&
    SPEED_LOCK.locked === true,
    "Steuerung 50/50 gesperrt nach Output-Neustart", 10000);
  ok("Frischer Show-Start (Output neu): Tempi 50/50 gesperrt");

  console.log(`\n${passed} Browser-Probe-Tests bestanden`);
} finally {
  await browser.close().catch(() => {});
  staticSrv.close();
  relay.kill();
}
