# Flower of Life Animator

Live-VJ visual tool by VJ Sikanda. The app is a single self-contained
`index.html`, published with GitHub Pages.

- Control: open the Pages address and use Panel 11 "Output" on desktop.
- Output window: `?output=1`, fullscreen with F or double-click.
- Default output resolution: 1280x800, optionally 1920x1200.

Presets are stored locally in the browser and are not part of this repository.

## Branch `remote-fernbedienung` (Phase 1+2, not published to `main`)

Desktop and phone remote: a small local relay (`relay/`, one
Windows EXE, stdlib-only Go) connects the desktop control in
Chrome and the phone control (`?handy=1`, LAN only, token/QR
pairing) with the clean output in SpoutBrowser (exactly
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

Nothing from this branch is merged or published until it has
been tested on the target PC and approved.
