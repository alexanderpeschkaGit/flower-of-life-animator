# Flower of Life Animator

Live-VJ visual tool by VJ Sikanda. The app is a single self-contained
`index.html`, published with GitHub Pages.

- Control: open the Pages address and use Panel 11 "Output" on desktop.
- Output window: `?output=1`, fullscreen with F or double-click.
- Default output resolution: 1280x800, optionally 1920x1200.

Presets are stored locally in the browser and are not part of this repository.

## Branch `remote-fernbedienung` (Phase 1+2; `/remote/` on main unchanged)

Desktop and phone remote: a small local relay (`relay/`, one
Windows EXE, stdlib-only Go) connects the desktop control in
Chrome and the phone control (`?handy=1`, LAN only, QR
pairing; 6-digit code only as emergency fallback in the
relay window for phone-only mode) with the clean output in SpoutBrowser (exactly
1280x800) over WebSocket, using OSC-compatible `/fol/...`
addresses. The output is the live truth (origin and "changed,
not saved" reporting); both controls mirror each other, last
command wins, and a reconnecting control adopts the output
state and never pushes stale state. The phone renders no stage
and writes no presets; saving runs through the desktop.

- Protocol: `docs/fernbedienung-protokoll.md`
- Relay build: `relay/build-windows.sh` (Go needed on the build
  machine only, nothing to install on the VJ PC)
- Slim standalone shell from the same core: open `index.html`
  with `?slim=1` (playback, few live sliders, preset saving;
  no editor/export, no relay needed, works offline as one file)
- Tests: `tests/relay-protocol.test.mjs`,
  `tests/browser-probe.mjs`, `tests/two-controllers-probe.mjs`
- Package start files and test guide: `relay/package/`
  (`TESTANLEITUNG-PHASE1.txt`)
- Repack modules into `index.html`: `tools/repack.py`

Phase 1.2 (local only, 2026-12-30) adds small top buttons
"● Schwarz" (opaque black cover) and "α0" (fully
transparent cover) on the desktop control and in the phone
status row: output-owned state `cover=none|black|alpha0`,
toggle, fixed 2000 ms premultiplied fade, animation/AutoPlay
keep running behind it, never stored in presets. It also
adds "⏻ Alles schließen" top-right on the desktop control
only (small in-app yes/no confirmation, no = default/Esc/
click-away; the relay confirms, ends only its own
SpoutBrowser child and itself, phone is disconnected,
Resolume stays open) and phone swipe up/down on the fixed
preview window (up = surprise, down = teardown → build-up
by auto-build mode incl. lead, mode applies even with the
auto-build switch off; vertical scrolls normally elsewhere),
5 warm mini color palettes (AO, no green) under the phone
preview window and at the top of the desktop control, and
the desktop preview on by default in small 384x240 (relay
mode; phone preview stays off by default).
It is NOT published: `/remote/` stays Phase 1.1 without
these controls until the local test package is approved on
the target PC.

Nothing from this branch is merged or published until it has
been tested on the target PC and approved.

FPS-Optimierung Test 2 (local only, 2026-12-30, on the
Test 1 base): fixes the preset-click bug (output/relay
hello loop rebuilt the preset list ~24x/s and ate clicks;
loop capped in output, relay hello dedupe, signature-
guarded preset rendering, click on a slotted preset takes
the exact number-key path), fixes "Alles schließen"
(start .bat pauses only on error, taskkill timeout,
6 s shutdown watchdog), drops `--always-on-top` (anti-
occlusion flags kept, covered measured 34 fps) with an
output-only timer watchdog in the render loop, and adds
Panel 11 "SpoutBrowser-Output öffnen" (relay relaunches
its own SpoutBrowser, loopback-desktop only, double start
rejected; the browser-window button is now labelled
"Output-Fenster im Browser öffnen") plus a compact
preview toggle directly above the stage/preview window
(syncs with the Panel 11 small/full buttons, remembers
the mode). Manual build/teardown during a preset
transition now wins over the transition target. Phone: vertical
scrolling works everywhere except the preview window
(range sliders and status row no longer block it:
touch-action pan-y), transient drag/popup state resets
on wake/reconnect, and a Wake Lock is requested while
connected+visible (honestly reported; usually
unavailable over LAN http, phone settings are the
fallback; status row no longer rebuilt on preview
frames). Flashwave button + audio-reactivity master
switch on desktop and phone (AO, output executes,
manual flashwave fires while audio is off, settings/
presets untouched). Preset list/slots/Load-Preset
menus rebuild only on signature change with focus
restore (hover/save/unslotted presets work during
state reports). Test guide:
`TESTANLEITUNG-FPS-OPTIMIERUNG-TEST2.txt`. Not published;
Test 1 package stays the fallback.

FPS-Optimierung Test 3 (2026-12-30, on the Test 2 base):
the global transition time slider lives only at the top
("Übergang global", right-click = 2.0 s) plus the
fullscreen panel on desktop (Panel 01/02, live bar and
expert duplicates removed); on the phone dwell time,
"Übergang global" and speed sit above the presets
("Mehr" duplicates removed, radio tempo/audio/stagger
unchanged below); Aufbau long-press-drag for the
transition time removed (AO); dice (surprise + auto-build
dice) may roll up to two of seed/centre/wave strength/
breath/pulse/grain/nodes to exactly 0 (~12 % each,
status names "ohne …"; speed/line never 0).

FPS-Optimierung Test 4 (2026-12-30, on the Test 3 base):
"Reset Standard" (Panel 11 remote presets) loads
"Standard" softly like Load: a locally saved remote
preset named exactly "Standard" wins, otherwise the
bundled embedded "Standard" (Alexander's export
2026-12-30: yellowPink, transition 17.6 s, stagger
50 %, AutoPlay on, dwell 28 s; volatile fields
removed), otherwise the factory setting. Deleting the
local "Standard" reveals the bundled one again. The
bundled preset shows as "mitgeliefert" in the Panel 11
list and is included in the phone list/cache. General
Reset buttons stay the factory rescue. Test guide:
`TESTANLEITUNG-FPS-OPTIMIERUNG-TEST4.txt`.
