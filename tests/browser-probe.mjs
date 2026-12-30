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
  const output = await outCtx.newPage();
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
  const grid = await control.evaluate(() =>
    document.getElementById("outputGrid")?.textContent || "");
  assert.match(grid, /Relay/);
  assert.match(grid, /verbunden/);
  ok("Steuerung + Output ueber Relay verbunden, Panel 11 zeigt Relay");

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
  await waitFor(control, () =>
    document.getElementById("outputGrid").textContent
      .includes("geändert, nicht gespeichert"),
    "geaendert-Anzeige in Steuerung");
  ok("Parameter -> Output, 'geaendert, nicht gespeichert' sichtbar");

  // Abbau/Aufbau + Uebergangszeit
  await control.evaluate(() => {
    FOL_CMD.dispatch({ type: "transition.length", value: 0.5 });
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

  // Vorschau optional: echte Output-Bilder in der Steuerung
  await control.evaluate(() =>
    document.getElementById("outputPreviewBtn").click());
  await waitFor(control, () => {
    const img = document.getElementById("folPreviewImg");
    return img && !img.hidden && img.src.startsWith("data:image/jpeg");
  }, "Vorschau-Bild vom Output", 10000);
  const grid2 = await control.evaluate(() =>
    document.getElementById("outputGrid").textContent);
  assert.match(grid2, /Sender\/Viewport/);
  assert.match(grid2, /1280 × 800/);
  await control.evaluate(() =>
    document.getElementById("outputPreviewBtn").click());
  ok("Vorschau optional an/aus, Sender/Viewport im Panel 11");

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
    speed: cw.speed, live: FOL_OUTPUT.live(),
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
    "Neue Steuerung hat Output-Zustand uebernommen");
  const adopted = await control.evaluate(() => ({
    preset: activePresetName, speed: cw.speed,
    live: FOL_OUTPUT.live(),
  }));
  const outNow = await output.evaluate(() => ({
    preset: FOL_OUTPUT.status().preset, speed: cw.speed,
  }));
  assert.equal(adopted.preset, outNow.preset);
  assert.ok(Math.abs(adopted.speed-outNow.speed)<2);
  assert.ok(Math.abs(outNow.speed-before.speed)<2);
  assert.equal(adopted.live.dirty, before.live.dirty);
  ok("Reconnect uebernimmt Output-Zustand, kein stale Push " +
     `(Preset ${outNow.preset}, Tempo ${outNow.speed})`);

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

  console.log(`\n${passed} Browser-Probe-Tests bestanden`);
} finally {
  await browser.close().catch(() => {});
  staticSrv.close();
  relay.kill();
}
