#!/usr/bin/env python3
"""Module aus einer Arbeitskopie in index.html einpacken.

index.html bleibt die eine auslieferbare Datei (Module als
base64-Daten-URIs, strikte Code-Trennung im Boot-Manager).
Dieses Skript ersetzt nur die Daten-URIs in fester Reihenfolge
und prueft danach, dass jedes Modul byte-genau wieder
herauskommt. Aufruf:

    python3 tools/repack.py <modul-verzeichnis> [index.html]

Modul-Dateien: core.css/js, desktop.css/js, mobile.css/js,
preview.css/js, output.css/js, handy.css/js, slim.css/js
"""
import base64
import pathlib
import re
import sys

NAMES = [
    "core.css", "core.js", "desktop.css", "desktop.js",
    "mobile.css", "mobile.js", "preview.css", "preview.js",
    "output.css", "output.js", "handy.css", "handy.js",
    "slim.css", "slim.js",
]
PATTERN = re.compile(
    r"data:(text/css|application/javascript);base64,([A-Za-z0-9+/=]*)")


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    moddir = pathlib.Path(sys.argv[1])
    index = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else \
        pathlib.Path(__file__).resolve().parent.parent / "index.html"
    html = index.read_text()
    found = list(PATTERN.finditer(html))
    if len(found) != len(NAMES):
        print(f"FEHLER: {len(found)} Daten-URIs, erwartet {len(NAMES)}")
        return 1
    parts, last = [], 0
    for name, match in zip(NAMES, found):
        raw = (moddir / name).read_bytes()
        mime = "text/css" if name.endswith(".css") else \
            "application/javascript"
        if match.group(1) != mime:
            print(f"FEHLER: {name} MIME {match.group(1)} != {mime}")
            return 1
        parts.append(html[last:match.start()])
        parts.append(f"data:{mime};base64," +
                     base64.b64encode(raw).decode())
        last = match.end()
        print(f"{name}: {len(raw)} Bytes")
    parts.append(html[last:])
    out = "".join(parts)
    # Gegenprüfung: wieder herauslesen, byte-genau vergleichen.
    again = list(PATTERN.finditer(out))
    for name, match in zip(NAMES, again):
        if base64.b64decode(match.group(2)) != (moddir / name).read_bytes():
            print(f"FEHLER: {name} kommt nicht byte-genau heraus")
            return 1
    index.write_text(out)
    print(f"OK: {index} ({len(out)} Bytes), alle Module byte-genau")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
