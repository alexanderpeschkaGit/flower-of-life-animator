// Zwei-Steuerungen-Probe Phase 1: Desktop + Handy + Output
// gleichzeitig ueber das Relay. Abnahmekriterium: jede
// Aenderung auf einem Geraet ist sofort und korrekt auf dem
// anderen sichtbar, letzter Befehl gewinnt ohne Flackern,
// Reconnect uebernimmt den Output-Zustand und pusht nie
// Altes, Wegfall eines Geraets laesst das andere
// handlungsfaehig, Relay ist aktiver Vermittler.
// Aufruf wie browser-probe.mjs (RELAY_BIN, PUPPETEER_CORE,
// CHROME_BIN).
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import assert from "node:assert";
import { createRequire } from "node:module";
const require_ = createRequire(
  (process.env.PUPPETEER_CORE || process.cwd()) + "/");
const puppeteer = require_("puppeteer-core");
const PORT = 18780;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "probe-token-1234567890";
const root = new URL("..", import.meta.url).pathname;
const shotDir = process.env.SHOT_DIR || "/tmp/fol-phase1";
mkdirSync(shotDir, { recursive: true });
const stateDir = "/tmp/fol-phase1-state";
rmSync(stateDir, { recursive: true, force: true });
mkdirSync(stateDir, { recursive: true });

const relay = spawn(process.env.RELAY_BIN,
  ["-mode", "none", "-lan", "-port", String(PORT),
   "-token", TOKEN, "-code", "123456",
   "-state-dir", stateDir,
   "--app-file", root + "index.html"],
  { stdio: ["ignore", "pipe", "pipe"] });
let relayLog = "";
relay.stdout.on("data", d => { relayLog += d; });
relay.stderr.on("data", d => { relayLog += d; });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const ok = n => { passed++; console.log("ok -", n); };
async function waitFor(page, fn, what, timeout = 15000) {
  try {
    await page.waitForFunction(fn, { timeout, polling: 150 });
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

  // Output (eigener Kontext wie SpoutBrowser), graceSec=3
  // nur fuer den Test der 30-s-Regel.
  const outCtx = await browser.createBrowserContext();
  let output = await outCtx.newPage();
  await output.setViewport({ width: 1280, height: 800 });
  await output.goto(BASE + "/status");
  await output.evaluate(() =>
    localStorage.setItem("sentinel", "nicht-anfassen"));
  const outStorageBefore = await output.evaluate(() =>
    JSON.stringify(Object.entries(localStorage).sort()));
  await output.goto(BASE +
    "/?output=1&relay=1&w=1280&h=800&alpha=1&bg=none&graceSec=3");
  await waitFor(output, () =>
    window.FOL_OUTPUT?.relayConnected(), "Output verbunden");

  // Desktop-Steuerung
  const ctlCtx = await browser.createBrowserContext();
  let control = await ctlCtx.newPage();
  await control.setViewport({ width: 1500, height: 950 });
  await control.goto(BASE + "/?steuerung=1&relay=1");
  await waitFor(control, () =>
    window.FOL_OUTPUT?.isConnected() &&
    window.FOL_DESKTOP_REMOTE?.state().pairingCode === "123456",
    "Desktop verbunden + Pairing-Code");
  const qr = await control.evaluate(() => ({
    box: !!document.getElementById("handyQrBox"),
    canvases: document.querySelectorAll(
      "#handyQrBox canvas").length,
    code: document.getElementById("handyCode")?.textContent,
    clients: document.getElementById("handyClients")?.textContent,
  }));
  assert.equal(qr.box, true);
  assert.match(qr.code, /123456/);
  ok("Desktop: Pairing-Code + QR-Bereich + Geraeteliste (" +
     "QR-Canvas: " + qr.canvases + ")");

  // Handy (eigener Kontext, Hochformat)
  const phoneCtx = await browser.createBrowserContext();
  let phone = await phoneCtx.newPage();
  await phone.setViewport({ width: 390, height: 844,
    isMobile: true, hasTouch: true });
  await phone.goto(BASE + "/?handy=1&token=" + TOKEN);
  await waitFor(phone, () =>
    window.FOL_HANDY?.state().connected &&
    window.FOL_HANDY?.state().slots.some(s => s.name),
    "Handy verbunden + Preset-Namen");
  let hs = await phone.evaluate(() => FOL_HANDY.state());
  assert.equal(hs.desktopPresent, true);
  assert.equal(hs.outputPresent, true);
  assert.equal(hs.locked, true);
  assert.equal(hs.speed, 50);
  const phoneStorage = await phone.evaluate(() =>
    Object.keys(localStorage));
  assert.deepEqual(phoneStorage.filter(
    k => k !== "fol.trust.v1"), []);
  const phoneRender = await phone.evaluate(() =>
    window.FOL_LINK ? FOL_LINK.renderFrames : -1);
  assert.equal(phoneRender, 0);
  const urlAfter = phone.url();
  assert.ok(!urlAfter.includes(TOKEN),
    "Token aus Adressleiste entfernt: " + urlAfter);
  ok("Handy Beitritt: Namen, Schloss 50/50, kein Rendern, " +
     "Storage leer, Token gestrippt");

  // Kurze Uebergaenge fuer den Test
  await control.evaluate(() => {
    setAutoBuildEnabled(false);
    setTransitionLength(50);
  });
  await waitFor(output, () => transitionLengthSec() === 0.5,
    "Uebergang 0,5 s im Output");
  await waitFor(phone, () =>
    FOL_HANDY.state().transitionSec === 0.5,
    "Uebergang 0,5 s am Handy gespiegelt");
  ok("Desktop-Uebergangszeit -> Handy sichtbar");

  // Handy Preset -> Output + Desktop
  await phone.evaluate(() =>
    document.getElementById("handy-slot-3").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "red" && !presetTransition,
    "Handy-Preset red im Output");
  await waitFor(control, () => activePresetName === "red",
    "Handy-Preset red am Desktop gespiegelt");
  let live = await output.evaluate(() => FOL_OUTPUT.live());
  assert.equal(live.lastOrigin, "phone");
  hs = await phone.evaluate(() => FOL_HANDY.state());
  assert.equal(hs.activePreset, "red");
  assert.equal(hs.speed, 50); // gesperrt eingefroren
  ok("Handy-Preset -> Output+Desktop, Herkunft Handy, " +
     "Tempo gesperrt eingefroren");

  // Desktop Preset -> Handy
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "preset.loadSlot", slot: 2 }));
  await waitFor(phone, () =>
    FOL_HANDY.state().activePreset === "standard",
    "Desktop-Preset am Handy");
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "standard" &&
    !presetTransition, "Desktop-Preset im Output fertig");
  live = await output.evaluate(() => FOL_OUTPUT.live());
  assert.equal(live.lastOrigin, "desktop");
  ok("Desktop-Preset -> Handy sichtbar, Herkunft Desktop");

  // Handy Regler (manuell, gesperrt erlaubt) -> Desktop
  await phone.evaluate(() =>
    FOL_HANDY.send({ type: "param.batch", changes: [
      { key: "cw.speed", value: 80 },
      { key: "cw.waveSpeed", value: 120 }] }));
  await waitFor(output, () =>
    cw.speed === 80 && cw.waveSpeed === 120,
    "Handy-Tempo im Output");
  await waitFor(control, () =>
    cw.speed === 80 && cw.waveSpeed === 120,
    "Handy-Tempo am Desktop gespiegelt");
  // Desktop Regler -> Handy
  await control.evaluate(() => { cw.grain = 177; });
  await waitFor(output, () => cw.grain === 177,
    "Desktop-Parameter im Output");
  await waitFor(phone, () =>
    document.getElementById("handy-status") &&
    FOL_HANDY.state().dirty === true,
    "dirty am Handy sichtbar");
  ok("Regler beidseitig + geaendert-Flag auf beiden");

  // Gleichzeitig gegenlaeufig: letzter gewinnt, kein Flackern
  await Promise.all([
    phone.evaluate(() => FOL_HANDY.send(
      { type: "param.batch", changes: [
        { key: "cw.speed", value: 90 }] })),
    control.evaluate(() => { cw.speed = 70; }),
  ]);
  await sleep(1500);
  const settle1 = await output.evaluate(() => cw.speed);
  await sleep(800);
  const settle2 = await output.evaluate(() => cw.speed);
  assert.equal(settle1, settle2);
  assert.ok([70, 90].includes(settle1),
    "einer der beiden Werte gewinnt: " + settle1);
  await waitFor(phone, (v) =>
    FOL_HANDY.state().speed === v, "Handy folgt Endwert",
    8000).catch(async () => {
      // waitForFunction-Arg-Form oben nicht genutzt; direkt:
      await phone.waitForFunction(
        v => FOL_HANDY.state().speed === v,
        { timeout: 8000, polling: 150 }, settle2);
    });
  ok("Gleichzeitige Regler: letzter gewinnt (" + settle2 +
     "), stabil ohne Flackern");

  // Schloss vom Handy oeffnen -> Desktop sieht es, Preset
  // darf Tempo aendern; Schloss vom Desktop -> Handy
  await phone.evaluate(() => {
    document.getElementById("handy-more").click();
    document.getElementById("handy-lock-toggle").click();
    document.getElementById("handy-more-close").click();
  });
  await waitFor(control, () => SPEED_LOCK.locked === false,
    "Handy-Schloss offen am Desktop");
  await phone.evaluate(() =>
    document.getElementById("handy-slot-3").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "red" &&
    !presetTransition && cw.speed === 54,
    "entsperrt: Preset-Tempo im Output");
  await control.evaluate(() =>
    document.getElementById("speedLockBtn").click());
  await waitFor(phone, () =>
    FOL_HANDY.state().locked === true &&
    FOL_HANDY.state().speed === 54,
    "Desktop-Schloss zu am Handy, Wert eingefroren");
  ok("Schloss beidseitig, Herkunft + eingefrorener Wert");

  // Aufbau/Abbau + Pause + AutoPlay vom Handy
  await phone.evaluate(() =>
    document.getElementById("handy-teardown").click());
  await waitFor(output, () => buildProgress <= 0.05,
    "Handy-Abbau im Output", 10000);
  await waitFor(control, () => buildTarget === 0,
    "Abbau am Desktop gespiegelt");
  await phone.evaluate(() =>
    document.getElementById("handy-build").click());
  await waitFor(output, () => buildProgress >= 0.95,
    "Handy-Aufbau im Output", 10000);
  await phone.evaluate(() =>
    document.getElementById("handy-autoplay").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true,
    "Handy-AutoPlay im Output");
  await waitFor(control, () => AUTOPLAY.playing === true,
    "AutoPlay am Desktop gespiegelt");
  const barW = await phone.evaluate(() =>
    document.getElementById("handy-autoplay-bar")
      ?.style.width || "");
  await phone.evaluate(() =>
    document.getElementById("handy-pause").click());
  await waitFor(output, () =>
    playing === false &&
    FOL_OUTPUT.status().autoPlay.paused === true,
    "Handy-Pause pausiert AutoPlay im Output");
  await phone.evaluate(() =>
    document.getElementById("handy-pause").click());
  await waitFor(output, () => playing === true,
    "Handy-Pause aufgehoben");
  await phone.evaluate(() =>
    document.getElementById("handy-autoplay").click());
  await waitFor(output, () =>
    !FOL_OUTPUT.status().autoPlay.playing,
    "AutoPlay aus");
  ok("Aufbau/Abbau/Pause/AutoPlay Handy -> Output+Desktop" +
     " (Balken: " + barW + ")");

  // Vorschau pro Geraet unabhaengig
  await phone.evaluate(() =>
    document.getElementById("handy-preview-toggle").click());
  await waitFor(phone, () =>
    FOL_HANDY.state().previewOn &&
    !document.getElementById("handy-preview-bg").hidden &&
    document.getElementById("handy-preview-img").src
      .startsWith("data:image"),
    "Handy-Vorschau-Bild als Hintergrund", 10000);
  const deskPrev = await control.evaluate(() =>
    document.getElementById("folPreviewImg")?.hidden);
  assert.equal(deskPrev, true);
  await phone.evaluate(() =>
    document.getElementById("handy-preview-toggle").click());
  await waitFor(phone, () => !FOL_HANDY.state().previewOn,
    "Handy-Vorschau aus");
  ok("Vorschau Handy unabhaengig, Desktop unveraendert");

  // Speichern vom Handy ueber Desktop
  await phone.evaluate(() => {
    document.getElementById("handy-more").click();
    document.getElementById("handy-save-name").value =
      "Probe Handy";
    document.getElementById("handy-save").click();
  });
  await waitFor(control, () =>
    !!savedPresets()["Probe Handy"],
    "Handy-Preset in Desktop-Bibliothek", 10000);
  await waitFor(phone, () =>
    /gespeichert|Probe Handy/.test(
      document.getElementById("handy-save-msg")?.textContent || ""),
    "saveResult am Handy", 10000);
  // Gleicher Name ohne Bestaetigung -> exists/Bestaetigung
  await phone.evaluate(() =>
    document.getElementById("handy-save").click());
  await sleep(1200);
  const confirmVisible = await phone.evaluate(() =>
    !document.getElementById("handy-save-confirm").hidden);
  assert.equal(confirmVisible, true);
  await phone.evaluate(() =>
    document.getElementById("handy-confirm-yes").click());
  await sleep(1200);
  await phone.evaluate(() =>
    document.getElementById("handy-more-close").click());
  ok("Speichern Handy->Desktop, Ueberschreiben nur mit " +
     "Bestaetigung auf dem Handy");

  // Fernbedienungs-Preset: Desktop erstellt, Handy laedt
  await control.evaluate(() => {
    setTransitionLength(300);
    document.getElementById("rpName").value = "Probe RP";
    document.getElementById("rpSave").click();
    setTransitionLength(50);
  });
  await waitFor(phone, () =>
    FOL_HANDY.state().remotePresets.includes("Probe RP"),
    "Fernbedienungs-Preset am Handy gelistet", 10000);
  await phone.evaluate(() => {
    document.getElementById("handy-more").click();
    const btns = [...document.querySelectorAll(
      "#handy-remote-presets button")];
    const b = btns.find(x => /Probe RP|Laden/.test(x.textContent));
    if (b) b.click();
    document.getElementById("handy-more-close").click();
  });
  await waitFor(output, () => transitionLengthSec() === 3,
    "RP-Uebergangszeit global im Output", 10000);
  await waitFor(control, () => transitionLengthSec() === 3,
    "RP-Uebergangszeit am Desktop sichtbar", 10000);
  await control.evaluate(() => setTransitionLength(50));
  ok("Fernbedienungs-Preset Handy laedt, Zeit global sichtbar");

  // Desktop-Reload uebernimmt, pusht nichts Altes
  const beforeReload = await output.evaluate(() => ({
    preset: activePresetName, sp: cw.speed,
    locked: SPEED_LOCK.locked }));
  await control.reload();
  await control.waitForFunction(
    name => window.FOL_OUTPUT?.isConnected() &&
      activePresetName === name,
    { timeout: 15000, polling: 150 }, beforeReload.preset)
    .catch(async e => {
      console.log("DIAG Reload", beforeReload,
        await control.evaluate(() => ({
          preset: activePresetName,
          conn: window.FOL_OUTPUT?.isConnected() })));
      throw e;
    });
  const afterReload = await output.evaluate(() => ({
    preset: activePresetName, sp: cw.speed,
    locked: SPEED_LOCK.locked }));
  assert.deepEqual(afterReload, beforeReload);
  ok("Desktop-Reload: Output-Zustand uebernommen, kein " +
     "stale Push");

  // Handy weg -> Countdown, Desktop-Befehl bricht ab
  await phone.close();
  await waitFor(control, () =>
    window.FOL_DESKTOP_REMOTE?.state().countdownSec > 0,
    "Countdown am Desktop sichtbar", 10000);
  await control.evaluate(() =>
    FOL_CMD.dispatch({ type: "preset.step", dir: 1 }));
  await waitFor(output, () =>
    FOL_OUTPUT.status().disconnectCountdownSec === 0,
    "Desktop-Befehl bricht Countdown ab", 10000);
  await sleep(3500);
  let ap = await output.evaluate(() =>
    FOL_OUTPUT.status().autoPlay.playing);
  assert.equal(ap, false);
  ok("Handy weg: Countdown, Desktop uebernimmt, kein AutoPlay");

  // Handy zurueck, dann weg ohne Desktop-Eingriff -> AutoPlay
  phone = await phoneCtx.newPage();
  await phone.setViewport({ width: 390, height: 844,
    isMobile: true, hasTouch: true });
  await phone.goto(BASE + "/?handy=1&token=" + TOKEN);
  await waitFor(phone, () =>
    FOL_HANDY.state().connected &&
    FOL_HANDY.state().activePreset,
    "Handy Reconnect adoptiert", 15000);
  const adoptedPreset = await phone.evaluate(() =>
    FOL_HANDY.state().activePreset);
  const outPreset = await output.evaluate(() => activePresetName);
  assert.equal(adoptedPreset, outPreset);
  await phone.close();
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true,
    "AutoPlay nach Karenz (Test 3 s statt 30 s)", 15000);
  ok("Handy Reconnect adoptiert; Wegfall -> AutoPlay nach Karenz");

  // Handy zurueck, Desktop weg: Handy allein handlungsfaehig
  phone = await phoneCtx.newPage();
  await phone.setViewport({ width: 390, height: 844,
    isMobile: true, hasTouch: true });
  await phone.goto(BASE + "/?handy=1&token=" + TOKEN);
  await waitFor(phone, () => FOL_HANDY.state().connected,
    "Handy wieder da", 15000);
  await phone.evaluate(() =>
    document.getElementById("handy-autoplay").click());
  await sleep(600);
  await control.close();
  await waitFor(phone, () =>
    FOL_HANDY.state().desktopPresent === false,
    "Desktop weg am Handy ehrlich", 10000);
  const audioText = await phone.evaluate(() =>
    document.getElementById("handy-status").textContent);
  assert.match(audioText, /Audio: Desktop fehlt/);
  await phone.evaluate(() =>
    document.getElementById("handy-slot-2").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "standard",
    "Handy ohne Desktop steuert Preset", 15000);
  const saveDisabled = await phone.evaluate(() => {
    document.getElementById("handy-more").click();
    const d = document.getElementById("handy-save").disabled;
    document.getElementById("handy-more-close").click();
    return d;
  });
  assert.equal(saveDisabled, true);
  ok("Ohne Desktop: Handy steuert, Audio ehrlich, " +
     "Speichern deaktiviert");

  // Handy-Modus: Output frisch, Cache versorgt Namen/Slots
  await output.reload();
  await waitFor(output, () =>
    window.FOL_OUTPUT?.relayConnected() &&
    cw.speed === 50 && cw.waveSpeed === 50 &&
    SPEED_LOCK.locked === true,
    "Frischer Output 50/50 gesperrt (Handy-Modus)", 15000);
  await waitFor(phone, () =>
    FOL_HANDY.state().slots.some(s => s.name === "red"),
    "Preset-Namen aus Relay-Cache", 15000);
  await phone.evaluate(() =>
    document.getElementById("handy-slot-3").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().preset === "red",
    "Slot aus Cache ohne Desktop ladbar", 15000);
  ok("Handy-Modus: Cache-Namen + Slot laden ohne Desktop");

  // Wischen rechts = naechstes, links = vorheriges
  const slotBefore = await phone.evaluate(() =>
    FOL_HANDY.state().activeSlot);
  await phone.evaluate(() => {
    const el = document.getElementById("handy-status");
    const opts = { bubbles: true, pointerId: 7,
      pointerType: "touch" };
    el.dispatchEvent(new PointerEvent("pointerdown",
      { ...opts, clientX: 60, clientY: 40 }));
    el.dispatchEvent(new PointerEvent("pointerup",
      { ...opts, clientX: 180, clientY: 46 }));
  });
  await waitFor(phone, () =>
    FOL_HANDY.state().activeSlot !== null &&
    FOL_HANDY.state().activePreset !== "red",
    "Wischen rechts = naechstes Preset", 10000);
  await phone.evaluate(() => {
    const el = document.getElementById("handy-status");
    const opts = { bubbles: true, pointerId: 8,
      pointerType: "touch" };
    el.dispatchEvent(new PointerEvent("pointerdown",
      { ...opts, clientX: 220, clientY: 40 }));
    el.dispatchEvent(new PointerEvent("pointerup",
      { ...opts, clientX: 90, clientY: 44 }));
  });
  await phone.waitForFunction(
    v => FOL_HANDY.state().activeSlot === v,
    { timeout: 10000, polling: 150 }, slotBefore);
  ok("Wischen rechts/links wie in allen Apps");

  // Kaputte Parameter + Uebergangszeit-Grenzen
  const spBefore = await output.evaluate(() => cw.speed);
  await phone.evaluate(() => FOL_HANDY.send(
    { type: "param.batch", changes: [
      { key: "cw.speed", value: "kaputt" },
      { key: "cw.waveSpeed", value: null },
      { key: "cw.grain", value: 99999 }] }));
  await sleep(900);
  const afterBad = await output.evaluate(() => ({
    sp: cw.speed, ws: cw.waveSpeed, grain: cw.grain }));
  assert.equal(afterBad.sp, spBefore);
  assert.ok(isFinite(afterBad.ws));
  assert.ok(afterBad.grain <= 250,
    "Handy-Wert geklemmt: " + afterBad.grain);
  await phone.evaluate(() => FOL_HANDY.send(
    { type: "transition.length", value: 0 }));
  await waitFor(output, () => transitionLengthSec() === 0,
    "Uebergangszeit 0 im Output");
  await phone.evaluate(() => FOL_HANDY.send(
    { type: "transition.length", value: 2000 }));
  await waitFor(output, () => transitionLengthSec() === 20,
    "Uebergangszeit 20 im Output");
  await phone.evaluate(() => FOL_HANDY.send(
    { type: "transition.length", value: 50 }));
  ok("Kaputte/Extreme Parameter geklemmt, Zeit 0 und 20 s");

  // Layout 360px + Querformat: nichts abgeschnitten
  await phone.setViewport({ width: 360, height: 800,
    isMobile: true, hasTouch: true });
  await sleep(400);
  const overflow = await phone.evaluate(() =>
    document.documentElement.scrollWidth -
    document.documentElement.clientWidth);
  assert.ok(overflow <= 1, "360px Overflow " + overflow);
  await phone.screenshot({ path: shotDir + "/probe-handy.png" });
  await phone.setViewport({ width: 844, height: 390,
    isMobile: true, hasTouch: true });
  await sleep(400);
  const overflowL = await phone.evaluate(() =>
    document.documentElement.scrollWidth -
    document.documentElement.clientWidth);
  assert.ok(overflowL <= 1, "Querformat Overflow " + overflowL);
  ok("Handy-Layout 360px + Querformat ohne Abschneiden");

  // Falscher Code: ehrlicher Stopp statt Endlos-Reconnect
  const badCtx = await browser.createBrowserContext();
  const bad = await badCtx.newPage();
  await bad.setViewport({ width: 390, height: 844,
    isMobile: true, hasTouch: true });
  await bad.goto(BASE + "/?handy=1&code=000000");
  await waitFor(bad, () =>
    window.FOL_HANDY?.state().needCode === true,
    "Falscher Code -> Eingabe/Stopp", 20000);
  ok("Falscher Code: Stopp + Code-Eingabe, kein Endlos-Loop");

  // Oeffentliche Route: kein Remote-/Handy-Code
  const pubCtx = await browser.createBrowserContext();
  const pub = await pubCtx.newPage();
  await pub.setViewport({ width: 1280, height: 800 });
  await pub.goto(BASE + "/");
  await sleep(2500);
  const loaded = await pub.evaluate(() =>
    document.documentElement.getAttribute("data-fol-loaded"));
  assert.ok(!/handy|output/.test(loaded || ""),
    "public loaded=" + loaded);
  ok("Oeffentliche Route laedt keinen Handy-/Output-Code: " +
     loaded);

  // Output-Storage unveraendert
  const outStorageAfter = await output.evaluate(() =>
    JSON.stringify(Object.entries(localStorage).sort()));
  assert.equal(outStorageAfter, outStorageBefore);
  ok("Output-Storage byte-identisch");

  console.log(`\n${passed} Zwei-Steuerungen-Tests bestanden`);
} catch (e) {
  console.log("RELAY-LOG (Auszug):\n" +
    relayLog.split("\n").slice(-25).join("\n"));
  throw e;
} finally {
  await browser.close().catch(() => {});
  relay.kill();
}
