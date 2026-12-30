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
/* Echte Touch-Emulation per CDP (kein synthetisches
   Pointer-Event): touchStart/Move/End wie Finger. */
async function touchSwipe(page, x1, y1, x2, y2) {
  const cdp = await page.createCDPSession();
  const pt = (x, y) => [{ x, y, id: 1, radiusX: 8,
    radiusY: 8, force: 1 }];
  await cdp.send("Input.dispatchTouchEvent",
    { type: "touchStart", touchPoints: pt(x1, y1) });
  for (let i = 1; i <= 5; i++) {
    await cdp.send("Input.dispatchTouchEvent",
      { type: "touchMove",
        touchPoints: pt(x1 + (x2 - x1) * i / 5,
          y1 + (y2 - y1) * i / 5) });
    await sleep(30);
  }
  await cdp.send("Input.dispatchTouchEvent",
    { type: "touchEnd", touchPoints: [] });
  await cdp.detach().catch(() => {});
}
async function boxCenter(page, selector) {
  return page.evaluate(sel => {
    const e = document.querySelector(sel);
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2,
      w: r.width, h: r.height, top: r.top, left: r.left };
  }, selector);
}
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_BIN || "/opt/meta-chromium/chrome",
  headless: true,
  pipe: process.env.CHROME_PIPE === "1",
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
  await control.evaluate(() => {
    const panel = document.querySelector(
      "section.panel[aria-labelledby='h-output']");
    if (panel?.classList.contains("collapsed"))
      panel.querySelector(".panel-toggle")?.click();
    panel?.scrollIntoView();
  });
  await sleep(300);
  const qr = await control.evaluate(() => ({
    box: !!document.getElementById("handyQrBox"),
    canvases: document.querySelectorAll(
      "#handyQrBox canvas").length,
    codeEl: !!document.getElementById("handyCode"),
    clients: document.getElementById("handyClients")?.textContent,
    top: document.getElementById("handyTopStatus")?.textContent,
    previewVisible: (() => {
      const b = document.getElementById("outputPreviewBtn");
      const f = document.getElementById("outputPreviewFullBtn");
      const vis = e => !!e && e.getBoundingClientRect().height > 0 &&
        getComputedStyle(e).display !== "none";
      return vis(b) && vis(f) &&
        document.getElementById("outputDiagBody").hidden;
    })(),
  }));
  assert.equal(qr.box, true);
  assert.equal(qr.codeEl, false, "keine Code-Anzeige in Panel 11");
  assert.match(qr.top, /Handy nicht verbunden/);
  assert.equal(qr.previewVisible, true,
    "Vorschau-Buttons ohne Diagnose sichtbar");
  ok("Desktop: nur QR (kein Code), Handy-Status oben, " +
     "Vorschau-Buttons direkt sichtbar (QR-Canvas: " +
     qr.canvases + ")");
  await control.screenshot({ path: shotDir + "/desktop-panel11.png" });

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
  const codeCardState = await phone.evaluate(() => {
    const c = document.getElementById("handy-code");
    return { hidden: c.hidden,
      display: getComputedStyle(c).display,
      frames: FOL_HANDY.state().previewFrames,
      previewOpen: FOL_HANDY.state().previewOpen };
  });
  assert.equal(codeCardState.hidden, true);
  assert.equal(codeCardState.display, "none",
    "Code-Karte bei Verbindung eingeklappt/unsichtbar");
  assert.equal(codeCardState.frames, 0,
    "keine Vorschau-Frames in Bereitschaft");
  assert.equal(codeCardState.previewOpen, false);
  ok("Code-Karte verbunden unsichtbar, Vorschau Bereitschaft " +
     "ohne Frames");
  await phone.screenshot({ path: shotDir + "/handy-start.png" });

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
  await waitFor(control, () =>
    /Handy aktiv/.test(document.getElementById(
      "handyTopStatus")?.textContent || "") &&
    /zuletzt:/.test(document.getElementById(
      "handyTopStatus")?.textContent || ""),
    "Handy-Status oben aktiv + letzter Befehl");
  const topTxt = await control.evaluate(() =>
    document.getElementById("handyTopStatus").textContent);
  ok("Desktop-Status oben: " + topTxt);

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


  // Phase 1.2 Cover: Desktop-Klick -> Handy synchron,
  // Handy-Klick -> Desktop synchron, direkt umschalten,
  // Toggle aus, Handy-Status oben nennt die Aktion
  const coverUi = await phone.evaluate(() => {
    const b = document.getElementById("handy-cover-black");
    const a = document.getElementById("handy-cover-alpha0");
    const r = b?.getBoundingClientRect();
    return { black: b?.textContent, alpha0: a?.textContent,
      h: r?.height, top: r?.top,
      inStatus: !!b?.closest("#handy-status") };
  });
  assert.equal(coverUi.black, "● Schwarz");
  assert.equal(coverUi.alpha0, "α0");
  assert.ok(coverUi.h <= 48, "Handy-Button klein: " + coverUi.h);
  assert.equal(coverUi.inStatus, true);
  await control.evaluate(() => {
    document.querySelector(".live-bar")
      ?.scrollIntoView({ block: "start" });
    document.getElementById("coverBlackBtn").click();
  });
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "black",
    "Desktop-Cover Schwarz im Output");
  await waitFor(phone, () =>
    FOL_HANDY.state().cover === "black" &&
    document.getElementById("handy-cover-black")
      .getAttribute("aria-pressed") === "true",
    "Handy synchron Schwarz aktiv");
  await sleep(300);
  await control.screenshot(
    { path: shotDir + "/desktop-cover.png" });
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0); });
  await sleep(250);
  await phone.screenshot(
    { path: shotDir + "/handy-cover.png" });
  // Handy schaltet direkt auf Alpha0 um
  await phone.evaluate(() =>
    document.getElementById("handy-cover-alpha0").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "alpha0",
    "Handy-Cover Alpha0 im Output");
  await waitFor(control, () =>
    document.getElementById("coverAlpha0Btn")
      .getAttribute("aria-pressed") === "true" &&
    document.getElementById("coverBlackBtn")
      .getAttribute("aria-pressed") === "false" &&
    /α0/.test(document.getElementById("handyTopStatus")
      ?.textContent || ""),
    "Desktop synchron Alpha0 + Handy-Status nennt Aktion");
  const coverTop = await control.evaluate(() =>
    document.getElementById("handyTopStatus").textContent);
  // Handy Toggle aus
  await phone.evaluate(() =>
    document.getElementById("handy-cover-alpha0").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "none",
    "Handy-Cover Toggle aus im Output");
  await waitFor(control, () =>
    document.getElementById("coverAlpha0Btn")
      .getAttribute("aria-pressed") === "false",
    "Desktop synchron Cover aus");
  await waitFor(phone, () =>
    FOL_HANDY.state().cover === "none",
    "Handy synchron Cover aus");
  ok("Cover Sync: Desktop->Handy Schwarz, Handy->Desktop " +
     "Alpha0 direkt, Toggle aus (" + coverTop + ")");

  // Phase 1.2 „⏻ Alles schließen“: nur Desktop oben
  // rechts abgesetzt, nicht am Handy; Rueckfrage
  // Nein/Esc/Aussen schliesst nichts.
  const shutUi = await control.evaluate(() => {
    const b = document.getElementById("shutdownAllBtn");
    const cov = document.getElementById("coverAlpha0Btn");
    const r = b.getBoundingClientRect();
    const rc = cov.getBoundingClientRect();
    return { text: b.textContent, h: r.height,
      gap: r.left - rc.right,
      right: window.innerWidth - r.right,
      title: b.title,
      confirmHidden: document.getElementById(
        "shutdownConfirm").hidden };
  });
  assert.equal(shutUi.text, "⏻ Alles schließen");
  assert.ok(shutUi.h <= 48, "Shutdown-Button klein: " + shutUi.h);
  assert.ok(shutUi.gap > 60,
    "deutlich abgesetzt von Cover: gap " + shutUi.gap);
  assert.match(shutUi.title, /Resolume bleibt offen/);
  assert.equal(shutUi.confirmHidden, true);
  assert.equal(await phone.evaluate(() =>
    !!document.getElementById("shutdownAllBtn")), false,
    "kein Shutdown-Button am Handy");
  await control.evaluate(() => {
    document.getElementById("shutdownAllBtn")
      .scrollIntoView({ block: "center" });
    document.getElementById("shutdownAllBtn").click();
  });
  await sleep(300);
  const confirm1 = await control.evaluate(() => ({
    hidden: document.getElementById("shutdownConfirm").hidden,
    text: document.getElementById("shutdownConfirmText")
      .textContent,
    focus: document.activeElement?.id,
  }));
  assert.equal(confirm1.hidden, false);
  assert.match(confirm1.text, /SpoutBrowser-Output/);
  assert.match(confirm1.text, /Relay-Fenster/);
  assert.match(confirm1.text, /Resolume bleibt offen/);
  assert.equal(confirm1.focus, "shutdownNoBtn",
    "Nein ist Default-Fokus");
  await control.screenshot(
    { path: shotDir + "/desktop-shutdown-confirm.png" });
  await control.evaluate(() =>
    document.getElementById("shutdownNoBtn").click());
  await sleep(400);
  assert.equal(await control.evaluate(() =>
    document.getElementById("shutdownConfirm").hidden), true);
  assert.ok((await fetch(BASE + "/healthz")).ok,
    "Nein schliesst nichts (Relay laeuft)");
  // Esc = Nein
  await control.evaluate(() =>
    document.getElementById("shutdownAllBtn").click());
  await sleep(250);
  await control.keyboard.press("Escape");
  await sleep(400);
  assert.equal(await control.evaluate(() =>
    document.getElementById("shutdownConfirm").hidden), true,
    "Esc schliesst die Rueckfrage");
  assert.ok((await fetch(BASE + "/healthz")).ok,
    "Esc schliesst nichts (Relay laeuft)");
  // Klick daneben = Nein
  await control.evaluate(() =>
    document.getElementById("shutdownAllBtn").click());
  await sleep(250);
  await control.mouse.click(30, 30);
  await sleep(400);
  assert.equal(await control.evaluate(() =>
    document.getElementById("shutdownConfirm").hidden), true,
    "Klick daneben schliesst die Rueckfrage");
  assert.ok((await fetch(BASE + "/healthz")).ok,
    "Klick daneben schliesst nichts (Relay laeuft)");
  ok("Alles schließen UI: oben rechts abgesetzt, fehlt " +
     "am Handy, Rueckfrage Nein-Fokus, Nein/Esc/Aussen " +
     "schliesst nichts");

  // Mini-Farbpaletten AO-Sync: Handy tippt -> Desktop
  // markiert + Output-Farben; Desktop tippt -> Handy
  // markiert. Preset-Speichern/Laden erhaelt Farben.
  const palUi = await phone.evaluate(() => ({
    count: document.querySelectorAll(
      "#handy-palette-row [data-palette]").length,
    underPreview: !!document.getElementById(
      "handy-palette-row")?.closest("#handy-preview-card"),
    dots: document.querySelectorAll(
      "#handy-palette-bernstein-rose .handy-palette-dot").length,
  }));
  assert.equal(palUi.count, 5);
  assert.equal(palUi.underPreview, true);
  assert.equal(palUi.dots, 3);
  await phone.evaluate(() =>
    document.getElementById("handy-palette-abendrot").click());
  await waitFor(phone, () =>
    FOL_HANDY.state().colorPalette === "abendrot" &&
    document.getElementById("handy-palette-abendrot")
      .getAttribute("aria-pressed") === "true",
    "Handy Palette Abendrot markiert", 10000);
  await waitFor(control, () =>
    document.querySelector('[data-palette="abendrot"]')
      ?.getAttribute("aria-pressed") === "true",
    "Desktop Palette Abendrot synchron markiert", 10000);
  await waitFor(output, () =>
    FOL_OUTPUT.status().colorPalette === "abendrot" &&
    cw.colC.toUpperCase() === "#FF6B35",
    "Output Abendrot-Farben", 10000);
  await phone.screenshot(
    { path: shotDir + "/handy-palettes.png" });
  await control.evaluate(() => {
    document.querySelector(".live-bar")
      ?.scrollIntoView({ block: "start" });
    document.querySelector('[data-palette="mond-gold"]')
      .click();
  });
  await waitFor(phone, () =>
    FOL_HANDY.state().colorPalette === "mond-gold" &&
    document.getElementById("handy-palette-mond-gold")
      .getAttribute("aria-pressed") === "true" &&
    document.getElementById("handy-palette-abendrot")
      .getAttribute("aria-pressed") === "false",
    "Handy Palette Mond & Gold synchron", 10000);
  await sleep(2600); // Uebergang auslaufen lassen
  // Preset mit Palette speichern, andere Palette, laden:
  // Farben + Markierung kommen zurueck.
  await control.evaluate(() => {
    savePresetByName("Probe Palette");
  });
  await phone.evaluate(() =>
    document.getElementById("handy-palette-kerzenlicht")
      .click());
  await waitFor(phone, () =>
    FOL_HANDY.state().colorPalette === "kerzenlicht",
    "Palette Kerzenlicht vor Laden", 10000);
  await sleep(2600);
  await control.evaluate(() => {
    startPresetTransition(effectivePresets()["Probe Palette"], null, {});
  });
  await waitFor(phone, () =>
    FOL_HANDY.state().colorPalette === "mond-gold",
    "Preset-Laden stellt Palette Mond & Gold her", 15000);
  await waitFor(output, () =>
    cw.colC.toUpperCase() === "#FFC65C",
    "Output Farben aus Preset", 10000);
  ok("Farbpaletten AO-Sync Handy<->Desktop, Markierung " +
     "synchron, Preset erhaelt Farben");

  // Handy-Vorschau kompakt: keine Hinweiszeile, ⓘ-Popup.
  const compact = await phone.evaluate(() => ({
    hint: !!document.querySelector(".handy-preview-hint"),
    infoBtn: !!document.getElementById("handy-preview-info"),
    popHidden: document.getElementById(
      "handy-preview-info-pop").hidden,
    toggle: document.getElementById(
      "handy-preview-toggle").textContent,
    headH: document.querySelector(".handy-preview-head")
      .getBoundingClientRect().height,
  }));
  assert.equal(compact.hint, false, "keine Hinweiszeile");
  assert.equal(compact.infoBtn, true);
  assert.equal(compact.popHidden, true);
  assert.match(compact.toggle, /👁 (Ein|Aus)/);
  assert.ok(compact.headH <= 56,
    "Kopfzeile schlank: " + compact.headH);
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0);
    document.getElementById("handy-preview-info").click();
  });
  await sleep(300);
  const pop = await phone.evaluate(() => ({
    hidden: document.getElementById(
      "handy-preview-info-pop").hidden,
    text: document.getElementById(
      "handy-preview-info-pop").textContent,
  }));
  assert.equal(pop.hidden, false);
  assert.match(pop.text, /rauf = Überrasch mich/);
  assert.match(pop.text, /Batterieverbrauch/);
  await phone.screenshot(
    { path: shotDir + "/handy-preview-info-open.png" });
  await phone.evaluate(() =>
    document.getElementById("handy-preview-info-close")
      .click());
  await sleep(250);
  assert.equal(await phone.evaluate(() =>
    document.getElementById("handy-preview-info-pop")
      .hidden), true, "Popup schliesst per X");
  await phone.screenshot(
    { path: shotDir + "/handy-preview-compact.png" });
  ok("Handy-Vorschau kompakt: keine Hinweiszeile, " +
     "Info-Popup oeffnet/schliesst, Kopfzeile " +
     Math.round(compact.headH) + "px");

  // Status-Ampeln Handy: Verbunden + Desktop, Chips weg,
  // Popup Inhalt + Schliessen.
  const ampH = await phone.evaluate(() => ({
    conn: document.getElementById("handy-conn-chip")
      .textContent,
    desk: document.getElementById("handy-desktop-ampel")
      .textContent,
    deskDot: document.querySelector(
      "#handy-desktop-ampel .handy-dot").className,
    statusText: document.getElementById("handy-status")
      .textContent,
  }));
  assert.match(ampH.conn, /Verbunden/);
  assert.equal(ampH.desk, "Desktop");
  assert.match(ampH.deskDot, /on/, "Desktop-Ampel gruen");
  assert.doesNotMatch(ampH.statusText, /Output da|Output weg/);
  assert.doesNotMatch(ampH.statusText, /Audio: Desktop/);
  await phone.evaluate(() =>
    document.getElementById("handy-desktop-ampel").click());
  await sleep(400);
  const popH = await phone.evaluate(() => ({
    hidden: document.getElementById(
      "handy-status-info-pop").hidden,
    text: document.getElementById(
      "handy-status-info-pop").textContent,
  }));
  assert.equal(popH.hidden, false);
  assert.match(popH.text, /Relay: da/);
  assert.match(popH.text, /Output: da/);
  assert.match(popH.text, /Desktop: da/);
  assert.match(popH.text, /Audio: da/);
  await phone.screenshot(
    { path: shotDir + "/handy-ampeln-popup.png" });
  await phone.evaluate(() =>
    document.getElementById("handy-status-info-close")
      .click());
  await sleep(300);
  assert.equal(await phone.evaluate(() =>
    document.getElementById("handy-status-info-pop")
      .hidden), true);
  await phone.screenshot(
    { path: shotDir + "/handy-ampeln.png" });
  ok("Handy-Ampeln Verbunden+Desktop, Chips weg, Popup ok");

  // Aufbau-/AutoPlay-Chips sind Trigger (Handy).
  const chip0 = await phone.evaluate(() => ({
    build: document.getElementById("handy-build-chip")
      .textContent,
    buildPressed: document.getElementById(
      "handy-build-chip").getAttribute("aria-pressed"),
    ap: document.getElementById("handy-autoplay-chip")
      .textContent,
  }));
  await phone.evaluate(() =>
    document.getElementById("handy-build-chip").click());
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    const cur = await phone.evaluate(() =>
      document.getElementById("handy-build-chip")
        .textContent);
    if (cur !== chip0.build) break;
    if (i === 4) await phone.evaluate(() =>
      document.getElementById("handy-build-chip").click());
  }
  const chip1 = await phone.evaluate(() => ({
    build: document.getElementById("handy-build-chip")
      .textContent,
    buildPressed: document.getElementById(
      "handy-build-chip").getAttribute("aria-pressed"),
  }));
  assert.notEqual(chip1.build, chip0.build,
    "Aufbau-Chip Label wechselt");
  assert.notEqual(chip1.buildPressed, chip0.buildPressed);
  // Fremdaenderung Desktop -> Chip folgt ohne Tipp.
  await control.evaluate((pressed) =>
    FOL_CMD.dispatch({ type: pressed === "true"
      ? "teardown" : "build" }), chip1.buildPressed);
  await sleep(1200);
  const chip2 = await phone.evaluate(() =>
    document.getElementById("handy-build-chip")
      .textContent);
  assert.equal(chip2, chip0.build,
    "Chip folgt Fremdaenderung");
  await phone.evaluate(() =>
    document.getElementById("handy-autoplay-chip").click());
  // Resume kann mit laufendem Aufbau-Uebergang
  // kollidieren (manueller Eingriff pausiert erneut):
  // bis 6 s auf Labelwechsel warten, ggf. erneut tippen.
  for (let i = 0; i < 12; i++) {
    await sleep(500);
    const cur = await phone.evaluate(() =>
      document.getElementById("handy-autoplay-chip")
        .textContent);
    if (cur !== chip0.ap) break;
    if (i === 5) await phone.evaluate(() =>
      document.getElementById("handy-autoplay-chip")
        .click());
  }
  const ap1 = await phone.evaluate(() => ({
    ap: document.getElementById("handy-autoplay-chip")
      .textContent,
    pressed: document.getElementById(
      "handy-autoplay-chip").getAttribute("aria-pressed"),
  }));
  assert.notEqual(ap1.ap, chip0.ap,
    "AutoPlay-Chip Label wechselt: " + chip0.ap +
    " -> " + ap1.ap);
  await phone.evaluate(() =>
    document.getElementById("handy-autoplay-chip").click());
  await sleep(1200);
  ok("Aufbau-/AutoPlay-Chips Trigger, Label/aria + " +
     "Fremdaenderung synchron");




  // Vorschau-Fenster fest im Startbildschirm: aus =
  // Platzhalter ohne Frames, Toggle an = Frames,
  // Toggle aus = Frames stoppen, Wischen auf Fenster
  // (echte Touch-Emulation) wechselt Presets ohne Slide.
  const win0 = await phone.evaluate(() => {
    const w = document.getElementById("handy-preview-window");
    const r = w.getBoundingClientRect();
    return { w: r.width, h: r.height,
      ratio: r.width / r.height,
      placeholder: !document.getElementById(
        "handy-preview-placeholder").hidden,
      imgHidden: document.getElementById(
        "handy-preview-img").hidden,
      touchAction: getComputedStyle(w).touchAction,
      toggle: document.getElementById(
        "handy-preview-toggle").textContent };
  });
  assert.ok(win0.w > 200 && Math.abs(win0.ratio - 1.6) < 0.05,
    "Vorschau-Fenster sichtbar 16:10: " + JSON.stringify(win0));
  assert.equal(win0.placeholder, true);
  assert.equal(win0.imgHidden, true);
  assert.equal(win0.touchAction, "none",
    "Interface slidet nicht (touch-action none)");
  assert.match(win0.toggle, /👁 Ein/);
  const frames0 = await phone.evaluate(() =>
    FOL_HANDY.state().previewFrames);
  await sleep(1600);
  assert.equal(await phone.evaluate(() =>
    FOL_HANDY.state().previewFrames), frames0,
    "aus kommen keine Frames");
  await phone.evaluate(() =>
    document.getElementById("handy-preview-toggle").click());
  await waitFor(phone, () =>
    FOL_HANDY.state().previewOn &&
    FOL_HANDY.state().previewSubscribed &&
    !document.getElementById("handy-preview-img").hidden &&
    document.getElementById("handy-preview-img").src
      .startsWith("data:image") &&
    FOL_HANDY.state().previewFrames > 0,
    "Vorschau-Fenster ein mit Frames", 10000);
  // Desktop-Vorschau Standard klein an (Phase 1.2),
  // Handy-Default bleibt aus (oben geprueft).
  const deskPrev = await control.evaluate(() => ({
    hidden: document.getElementById("folPreviewImg")?.hidden,
    mode: window.FOL_OUTPUT?.previewMode?.(),
  }));
  assert.equal(deskPrev.mode, "small");
  assert.equal(deskPrev.hidden, false);
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0); });
  await sleep(250);
  await phone.screenshot({ path: shotDir + "/handy-vorschau.png" });
  await phone.evaluate(() =>
    document.getElementById("handy-preview-toggle").click());
  await waitFor(phone, () =>
    !FOL_HANDY.state().previewOn &&
    !FOL_HANDY.state().previewSubscribed &&
    !document.getElementById(
      "handy-preview-placeholder").hidden,
    "Vorschau-Fenster aus, Platzhalter");
  await sleep(600);
  const framesClosed1 = await phone.evaluate(() =>
    FOL_HANDY.state().previewFrames);
  await sleep(1600);
  assert.equal(await phone.evaluate(() =>
    FOL_HANDY.state().previewFrames), framesClosed1,
    "nach Aus keine weiteren Frames (Abo aus)");
  // Echte Touch-Wischgesten auf dem Fenster (Vorschau AUS)
  const slotWin = await phone.evaluate(() =>
    FOL_HANDY.state().activeSlot);
  let c = await boxCenter(phone, "#handy-preview-window");
  await sleep(250);
  const scroll0 = await phone.evaluate(() => {
    const r = document.getElementById("handy-root");
    return [r.scrollLeft, r.scrollTop]; });
  await touchSwipe(phone, c.x - 110, c.y, c.x + 110, c.y + 4);
  try {
    await phone.waitForFunction(v =>
      FOL_HANDY.state().activeSlot !== v,
      { timeout: 6000, polling: 150 }, slotWin);
  } catch {
    c = await boxCenter(phone, "#handy-preview-window");
    await touchSwipe(phone, c.x - 110, c.y, c.x + 110, c.y + 4);
    await phone.waitForFunction(v =>
      FOL_HANDY.state().activeSlot !== v,
      { timeout: 10000, polling: 150 }, slotWin);
  }
  const scroll1 = await phone.evaluate(() => {
    const r = document.getElementById("handy-root");
    return [r.scrollLeft, r.scrollTop]; });
  assert.deepEqual(scroll1, scroll0,
    "Seite scrollt/slidet nicht beim Fenster-Wischen");
  const feedback = await phone.evaluate(() =>
    document.getElementById("handy-message").textContent);
  assert.match(feedback, /Nächstes Preset/);
  c = await boxCenter(phone, "#handy-preview-window");
  await touchSwipe(phone, c.x + 110, c.y, c.x - 110, c.y + 4);
  await phone.waitForFunction(v =>
    FOL_HANDY.state().activeSlot === v,
    { timeout: 10000, polling: 150 }, slotWin);
  // Touch-Wischen auf Kartenflaeche (Preset-Hinweis)
  c = await boxCenter(phone, "#handy-preset-hint");
  await touchSwipe(phone, c.x - 110, c.y, c.x + 110, c.y + 3);
  await phone.waitForFunction(v =>
    FOL_HANDY.state().activeSlot !== v,
    { timeout: 10000, polling: 150 }, slotWin);
  c = await boxCenter(phone, "#handy-preset-hint");
  await touchSwipe(phone, c.x + 110, c.y, c.x - 110, c.y + 3);
  await phone.waitForFunction(v =>
    FOL_HANDY.state().activeSlot === v,
    { timeout: 10000, polling: 150 }, slotWin);
  ok("Vorschau-Fenster: Platzhalter ohne Frames, Toggle " +
     "an/aus mit Frames-Stopp, Touch-Wischen Fenster+" +
     "Karte wechselt Preset ohne Slide, Feedback sichtbar");

  // Phase 1.2 Handy-Wischen rauf/runter NUR auf dem
  // Vorschau-Fenster (wie Original-Handyversion):
  // rauf = Ueberrasch mich, runter = Abbau -> Aufbau
  // nach Modus, auch bei Auto-Aufbau-Kippschalter aus.
  // Vorschau ist hier AUS; danach auch mit Vorschau AN.
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0); });
  await sleep(250);
  c = await boxCenter(phone, "#handy-preview-window");
  await touchSwipe(phone, c.x, c.y + 55, c.x + 3, c.y - 55);
  await waitFor(phone, () =>
    /Überrasch mich/.test(
      document.getElementById("handy-message").textContent) &&
    FOL_HANDY.state().dirty === true,
    "Wischen rauf auf Fenster: Ueberrasch mich", 10000);
  // Kippschalter aus (echter Param-Weg), Spiegel abwarten.
  await phone.evaluate(() => FOL_HANDY.send(
    { type: "param.batch",
      changes: [{ key: "autoBuild.enabled", value: false }] }));
  await waitFor(phone, () =>
    FOL_HANDY.state().autoBuild.enabled === false,
    "Auto-Aufbau-Kippschalter aus am Handy gespiegelt", 10000);
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0); });
  await sleep(250);
  c = await boxCenter(phone, "#handy-preview-window");
  await touchSwipe(phone, c.x, c.y - 55, c.x + 3, c.y + 55);
  await waitFor(phone, () =>
    /Abbau → Aufbau nach Modus/.test(
      document.getElementById("handy-message").textContent),
    "Wischen runter auf Fenster: Abbau-Aufbau-Meldung", 10000);
  // Sequenz laeuft im Output: Aufbau-Ziel kommt zurueck
  // auf 1 (Modus gilt trotz Kippschalter aus), Schalter
  // bleibt aus.
  await phone.waitForFunction(() =>
    FOL_HANDY.state().buildTarget === 1 &&
    FOL_HANDY.state().autoBuild.enabled === false,
    { timeout: 20000, polling: 200 });
  // Sequenz (Modus "Naechstes Preset") voll auslaufen
  // lassen, sonst wechselt der Slot noch waehrend der
  // Folge-Checks.
  await sleep(4500);
  // Vertikal AUSSERHALB des Fensters loest nichts aus
  // (Seite scrollt normal).
  const slotBeforeOut = await phone.evaluate(() =>
    FOL_HANDY.state().activeSlot);
  c = await boxCenter(phone, "#handy-preset-hint");
  await touchSwipe(phone, c.x, c.y + 55, c.x + 3, c.y - 55);
  await sleep(700);
  assert.equal(await phone.evaluate(() =>
    FOL_HANDY.state().activeSlot), slotBeforeOut,
    "vertikal ausserhalb: kein Presetwechsel");
  assert.match(await phone.evaluate(() =>
    document.getElementById("handy-message").textContent),
    /Abbau → Aufbau nach Modus/,
    "vertikal ausserhalb: keine neue Aktion");
  // Diagonal auf dem Fenster: nichts Doppeltes.
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0); });
  await sleep(250);
  c = await boxCenter(phone, "#handy-preview-window");
  await touchSwipe(phone, c.x - 50, c.y + 50, c.x + 50, c.y - 50);
  await sleep(700);
  assert.equal(await phone.evaluate(() =>
    FOL_HANDY.state().activeSlot), slotBeforeOut,
    "diagonal: kein Presetwechsel");
  assert.match(await phone.evaluate(() =>
    document.getElementById("handy-message").textContent),
    /Abbau → Aufbau nach Modus/,
    "diagonal: keine Doppel-Aktion");
  // Vorschau AN: rauf geht auch dann.
  await phone.evaluate(() =>
    document.getElementById("handy-preview-toggle").click());
  await waitFor(phone, () => FOL_HANDY.state().previewOn &&
    FOL_HANDY.state().previewFrames > 0,
    "Vorschau wieder an", 10000);
  await phone.evaluate(() => {
    document.getElementById("handy-root").scrollTo(0, 0); });
  await sleep(250);
  c = await boxCenter(phone, "#handy-preview-window");
  await touchSwipe(phone, c.x, c.y + 55, c.x + 3, c.y - 55);
  await waitFor(phone, () =>
    /Überrasch mich/.test(
      document.getElementById("handy-message").textContent),
    "Wischen rauf bei Vorschau AN: Ueberrasch mich", 10000);
  await phone.evaluate(() =>
    document.getElementById("handy-preview-toggle").click());
  // Kippschalter fuer Folgetests wieder an.
  await phone.evaluate(() => FOL_HANDY.send(
    { type: "param.batch",
      changes: [{ key: "autoBuild.enabled", value: true }] }));
  await waitFor(phone, () =>
    FOL_HANDY.state().autoBuild.enabled === true,
    "Auto-Aufbau wieder an", 10000);
  ok("Handy-Wischen rauf/runter nur Vorschau-Fenster " +
     "(an+aus): Surprise, Abbau->Aufbau nach Modus auch " +
     "bei Kippschalter aus, vertikal aussen/diagonal ohne Aktion");

  // Mehr-Gruppen einklappbar, Standardzustaende, kein Overlay
  await phone.evaluate(() =>
    document.getElementById("handy-more").click());
  await sleep(300);
  const mehr = await phone.evaluate(() => {
    const secs = [...document.querySelectorAll(
      ".handy-section")].map(sec => ({
        title: sec.querySelector(".handy-section-name")
          ?.textContent,
        open: sec.querySelector(".handy-section-head")
          ?.getAttribute("aria-expanded") === "true",
        bodyHidden: sec.querySelector(".handy-section-body")
          ?.hidden,
      }));
    return { secs,
      overlay: document.getElementById(
        "handy-mehr-param-cw-overlayOpacity") !== null ||
        /Overlay-Deckkraft/.test(
          document.getElementById("handy-more-sheet")
            .textContent),
      bildCount: secs.filter(x => x.title === "Bild").length };
  });
  const titles = mehr.secs.map(x => x.title);
  for (const t of ["Tempo-Sperre", "Bild", "Farben",
      "Partikel", "Radiowellen", "Bewegung", "Audio-Trigger",
      "Fernbedienungs-Presets", "Info / Bedienung"])
    assert.ok(titles.includes(t), "Mehr-Gruppe fehlt: " + t);
  assert.equal(mehr.bildCount, 1, "Bild nur einmal");
  assert.equal(mehr.overlay, false, "kein Overlay im Handy-Mehr");
  assert.equal(mehr.secs.find(x => x.title === "Tempo-Sperre").open,
    true, "Tempo-Sperre standardmaessig offen");
  assert.ok(mehr.secs.filter(x => x.title !== "Tempo-Sperre")
    .every(x => !x.open && x.bodyHidden),
    "alle anderen Gruppen standardmaessig zu");
  await phone.screenshot({ path: shotDir + "/handy-mehr.png" });
  await phone.evaluate(() =>
    document.getElementById("handy-section-partikel").click());
  await sleep(250);
  const partikelOpen = await phone.evaluate(() =>
    document.getElementById("handy-section-partikel")
      .getAttribute("aria-expanded") === "true" &&
    !!document.getElementById("handy-mehr-param-cw-grain"));
  assert.equal(partikelOpen, true, "Partikel-Gruppe oeffnet");
  await phone.evaluate(() =>
    document.getElementById("handy-more-close").click());
  ok("Mehr-Gruppen einklappbar (" + titles.join(", ") +
     "), Bild einmal, kein Overlay");

  // Speichern vom Handy ueber Desktop
  await phone.evaluate(() => {
    document.getElementById("handy-more").click();
    document.getElementById("handy-section-speichern").click();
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
  await waitFor(phone, () =>
    !document.getElementById("handy-save").disabled,
    "Speichern wieder bereit", 10000);
  await phone.evaluate(() =>
    document.getElementById("handy-save").click());
  await waitFor(phone, () =>
    !document.getElementById("handy-save-confirm").hidden,
    "Ueberschreiben-Bestaetigung sichtbar", 10000);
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
    document.getElementById(
      "handy-section-fernbedienungs-presets").click();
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
  // (inkl. aktivem Cover: Button nach Reload markiert)
  await control.evaluate(() =>
    document.getElementById("coverBlackBtn").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "black",
    "Cover Schwarz vor Desktop-Reload");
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
  await waitFor(control, () =>
    document.getElementById("coverBlackBtn")
      ?.getAttribute("aria-pressed") === "true",
    "Desktop-Reload uebernimmt Cover Schwarz", 10000);
  await control.evaluate(() =>
    document.getElementById("coverBlackBtn").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "none",
    "Cover nach Reload wieder aus");
  ok("Desktop-Reload: Output-Zustand + Cover uebernommen, " +
     "kein stale Push");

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
  // Edge Phase 1.2: aktives Cover + Karenz abgelaufen
  // -> AutoPlay startet UND Cover geht mit Fade aus
  await phone.evaluate(() =>
    document.getElementById("handy-cover-black").click());
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "black",
    "Cover Schwarz vor Handy-Wegfall");
  await phone.close();
  await waitFor(output, () =>
    FOL_OUTPUT.status().autoPlay.playing === true,
    "AutoPlay nach Karenz (Test 3 s statt 30 s)", 15000);
  await waitFor(output, () =>
    FOL_OUTPUT.status().cover === "none",
    "Cover geht bei Karenz-Ablauf aus", 10000);
  ok("Handy Reconnect adoptiert; Wegfall -> AutoPlay nach " +
     "Karenz + Cover aus (Edge)");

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
  // Desktop weg: Ampel gelb (kein Rot), Audio ehrlich
  // im Info-Popup statt Chip.
  const deskWeg = await phone.evaluate(() => {
    document.getElementById("handy-desktop-ampel").click();
    return {
      dot: document.querySelector(
        "#handy-desktop-ampel .handy-dot").className,
      pop: document.getElementById(
        "handy-status-info-pop").textContent,
    };
  });
  assert.match(deskWeg.dot, /wait/);
  assert.match(deskWeg.pop, /Desktop: weg/);
  assert.match(deskWeg.pop, /Audio: weg/);
  assert.match(deskWeg.pop, /kein PC-Audio/);
  await phone.evaluate(() =>
    document.getElementById("handy-status-info-close")
      .click());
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
  assert.equal(await output.evaluate(() =>
    FOL_OUTPUT.status().cover), "none",
    "Frischer Output ohne Cover (Handy-Modus)");
  ok("Handy-Modus: Cache-Namen + Slot laden ohne Desktop, Cover aus");

  // Wischen rechts = naechstes, links = vorheriges
  // (echte Touch-Emulation auf der Statuszeile)
  const slotBefore = await phone.evaluate(() =>
    FOL_HANDY.state().activeSlot);
  // Statuszeile hat jetzt Ampel-/Chip-Buttons (vom
  // Wischen ausgenommen): auf Kartenflaeche wischen.
  let sc = await boxCenter(phone, "#handy-preset-hint");
  await touchSwipe(phone, 60, sc.y, 300, sc.y + 5);
  await waitFor(phone, () =>
    FOL_HANDY.state().activeSlot !== null &&
    FOL_HANDY.state().activePreset !== "red",
    "Touch-Wischen rechts = naechstes Preset", 10000);
  sc = await boxCenter(phone, "#handy-preset-hint");
  await touchSwipe(phone, 320, sc.y, 70, sc.y + 4);
  await phone.waitForFunction(
    v => FOL_HANDY.state().activeSlot === v,
    { timeout: 10000, polling: 150 }, slotBefore);
  ok("Touch-Wischen rechts/links wie in allen Apps");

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

  // Status-Semantik: Output weg = gelb "Relay verbunden
  // · Output weg", nicht gruen; Output zurueck = gruen.
  await output.close();
  await waitFor(phone, () =>
    FOL_HANDY.state().connected &&
    FOL_HANDY.state().outputPresent === false,
    "Handy sieht Output weg, Relay da", 15000);
  const stAmber = await phone.evaluate(() => ({
    chip: document.getElementById("handy-conn-chip")
      ?.textContent,
    chipCls: document.getElementById("handy-conn-chip")
      ?.className,
    dotCls: document.getElementById("handy-conn-dot")
      ?.className,
    banner: document.getElementById("handy-banner")
      ?.textContent,
  }));
  assert.match(stAmber.chip, /Relay verbunden · Output weg/);
  assert.match(stAmber.chipCls, /amber/);
  assert.match(stAmber.dotCls, /wait/);
  assert.doesNotMatch(stAmber.dotCls, /\bon\b/);
  assert.match(stAmber.banner,
    /Relay verbunden, aber Output weg/);
  const coverBeforeAway = await phone.evaluate(() =>
    FOL_HANDY.state().cover);
  await phone.evaluate(() =>
    document.getElementById("handy-cover-black").click());
  await sleep(400);
  const coverAway = await phone.evaluate(() => ({
    cover: FOL_HANDY.state().cover,
    msg: document.getElementById("handy-message")
      ?.textContent || "",
    pressed: document.getElementById("handy-cover-black")
      .getAttribute("aria-pressed"),
  }));
  assert.equal(coverAway.cover, coverBeforeAway,
    "Output weg: Cover nicht markiert");
  assert.match(coverAway.msg, /nicht gesendet/);
  await phone.screenshot(
    { path: shotDir + "/handy-output-weg.png" });
  output = await outCtx.newPage();
  await output.setViewport({ width: 1280, height: 800 });
  await output.goto(BASE +
    "/?output=1&relay=1&w=1280&h=800&alpha=1&bg=none&graceSec=3");
  await waitFor(phone, () =>
    FOL_HANDY.state().outputPresent === true,
    "Output zurueck am Handy", 15000);
  const stGreen = await phone.evaluate(() => ({
    chip: document.getElementById("handy-conn-chip")
      ?.textContent,
    dotCls: document.getElementById("handy-conn-dot")
      ?.className,
  }));
  assert.match(stGreen.chip, /^Verbunden/);
  assert.match(stGreen.dotCls, /\bon\b/);
  ok("Status-Semantik: Output weg gelb ehrlich, " +
     "Output zurueck wieder gruen Verbunden");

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
  const badCard = await bad.evaluate(() => ({
    display: getComputedStyle(
      document.getElementById("handy-code")).display,
    value: document.getElementById("handy-code-input").value,
  }));
  assert.notEqual(badCard.display, "none",
    "Code-Karte bei Code-Bedarf sichtbar");
  assert.equal(badCard.value, "000000",
    "Code aus Adresse vorausgefuellt");
  ok("Falscher Code: Stopp + Karte sichtbar, Code " +
     "vorausgefuellt, kein Endlos-Loop");

  // Oeffentliche Route: kein Remote-/Handy-Code
  const pubCtx = await browser.createBrowserContext();
  const pub = await pubCtx.newPage();
  await pub.setViewport({ width: 1280, height: 800 });
  await pub.goto(BASE + "/s/"); // oeffentliche Route
  await sleep(2500);
  const loaded = await pub.evaluate(() =>
    document.documentElement.getAttribute("data-fol-loaded"));
  assert.ok(!/handy|output/.test(loaded || ""),
    "public loaded=" + loaded);
  const pubRemote = await pub.evaluate(() => ({
    top: !!document.getElementById("handyTopStatus"),
    cover: !!document.getElementById("coverBlackBtn"),
    shutdown: !!document.getElementById("shutdownAllBtn"),
    preview: !!document.getElementById("outputPreviewBtn"),
    panel: !!document.getElementById("handyBox"),
  }));
  assert.deepEqual(pubRemote,
    { top: false, preview: false, panel: false,
      cover: false, shutdown: false });
  ok("Oeffentliche Route laedt keinen Handy-/Output-Code: " +
     loaded);

  // Output-Storage unveraendert
  const outStorageAfter = await output.evaluate(() =>
    JSON.stringify(Object.entries(localStorage).sort()));
  assert.equal(outStorageAfter, outStorageBefore);
  ok("Output-Storage byte-identisch");


  if (control.isClosed()) {
    control = await ctlCtx.newPage();
    await control.setViewport({ width: 1500, height: 950 });
    await control.goto(BASE + "/?steuerung=1&relay=1");
    await sleep(2500);
  }
  // Phase 1.2 Ja-End-to-End (ganz am Ende, Relay endet):
  // Desktop Ja -> Handy-Meldung, Relay-Exit 0.
  await control.evaluate(() => {
    document.getElementById("shutdownAllBtn")
      .scrollIntoView({ block: "center" });
    document.getElementById("shutdownAllBtn").click();
  });
  await sleep(300);
  const relayExitP = new Promise(r => relay.once("exit", r));
  await control.evaluate(() =>
    document.getElementById("shutdownYesBtn").click());
  await waitFor(phone, () =>
    /Desktop hat alles geschlossen/.test(
      document.getElementById("handy-message").textContent),
    "Handy-Meldung Alles geschlossen", 10000);
  const relayExit = await Promise.race([
    relayExitP, sleep(8000).then(() => "timeout")]);
  assert.equal(relayExit, 0,
    "Relay muss nach Ja mit Exit 0 enden");
  ok("Alles schließen Ja: Handy benachrichtigt, Relay Exit 0");

  console.log(`\n${passed} Zwei-Steuerungen-Tests bestanden`);
} catch (e) {
  console.log("RELAY-LOG (Auszug):\n" +
    relayLog.split("\n").slice(-25).join("\n"));
  throw e;
} finally {
  await browser.close().catch(() => {});
  relay.kill();
}
