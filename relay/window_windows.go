//go:build windows

package main

// SpoutBrowser sendet seine Viewport-/Fenstergröße. Die Flags
// allein (--force-device-scale-factor=1 --hide-controls)
// machen aus einem beliebig großen Hauptfenster kein
// 1280x800 — exakt war es früher nur, weil das Output-
// Fenster aus Panel 11 mit 1280x800 geöffnet wurde.
// Darum setzt das Relay das gestartete SpoutBrowser-Fenster
// selbst auf exakt 1280x800 Client-Bereich (Sendergröße)
// und prüft das Ergebnis nach.

import (
	"fmt"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32                       = syscall.NewLazyDLL("user32.dll")
	procEnumWindows              = user32.NewProc("EnumWindows")
	procGetWindowThreadProcessId = user32.NewProc("GetWindowThreadProcessId")
	procIsWindowVisible          = user32.NewProc("IsWindowVisible")
	procGetClientRect            = user32.NewProc("GetClientRect")
	procGetWindowRect            = user32.NewProc("GetWindowRect")
	procSetWindowPos             = user32.NewProc("SetWindowPos")
	procShowWindow               = user32.NewProc("ShowWindow")
	procIsZoomed                 = user32.NewProc("IsZoomed")
	procSetProcessDpiAwareness   = user32.NewProc("SetProcessDpiAwarenessContext")
)

type rect struct{ Left, Top, Right, Bottom int32 }

const (
	swRestore     = 9
	swpNoZOrder   = 0x0004
	swpNoActivate = 0x0010
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
	dpiPerMonitorV2 = ^uintptr(3)
)

func findWindowByPid(pid int) uintptr {
	var found uintptr
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		var wpid uint32
		procGetWindowThreadProcessId.Call(hwnd,
			uintptr(unsafe.Pointer(&wpid)))
		if int(wpid) != pid {
			return 1
		}
		if vis, _, _ := procIsWindowVisible.Call(hwnd); vis == 0 {
			return 1
		}
		var cr rect
		procGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&cr)))
		if cr.Right-cr.Left < 100 || cr.Bottom-cr.Top < 100 {
			return 1
		}
		found = hwnd
		return 0
	})
	procEnumWindows.Call(cb, 0)
	return found
}

func clientSize(hwnd uintptr) (int, int) {
	var cr rect
	procGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&cr)))
	return int(cr.Right - cr.Left), int(cr.Bottom - cr.Top)
}

// fitSpoutWindow setzt den Client-Bereich des Fensters des
// Prozesses pid exakt auf w x h und meldet das Ergebnis.
func fitSpoutWindow(pid, w, h int) {
	// Eigene Koordinaten in Geräte-Pixeln, unabhängig von
	// der Windows-Skalierung des Bildschirms.
	procSetProcessDpiAwareness.Call(dpiPerMonitorV2)
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		hwnd := findWindowByPid(pid)
		if hwnd == 0 {
			time.Sleep(400 * time.Millisecond)
			continue
		}
		if zoomed, _, _ := procIsZoomed.Call(hwnd); zoomed != 0 {
			procShowWindow.Call(hwnd, swRestore)
			time.Sleep(300 * time.Millisecond)
		}
		for attempt := 0; attempt < 6; attempt++ {
			cw, ch := clientSize(hwnd)
			if cw == w && ch == h {
				fmt.Printf("SpoutBrowser-Fenster exakt %dx%d "+
					"(Sendergröße).\n", w, h)
				return
			}
			var wr rect
			procGetWindowRect.Call(hwnd,
				uintptr(unsafe.Pointer(&wr)))
			winW := int(wr.Right-wr.Left) + (w - cw)
			winH := int(wr.Bottom-wr.Top) + (h - ch)
			procSetWindowPos.Call(hwnd, 0,
				uintptr(wr.Left), uintptr(wr.Top),
				uintptr(winW), uintptr(winH),
				swpNoZOrder|swpNoActivate)
			time.Sleep(350 * time.Millisecond)
		}
		cw, ch := clientSize(hwnd)
		fmt.Printf("WARNUNG: SpoutBrowser-Fenster ist %dx%d "+
			"statt %dx%d. Sendergröße in Resolume prüfen; "+
			"Fenster nicht maximiert lassen und Relay neu "+
			"starten.\n", cw, ch, w, h)
		return
	}
	fmt.Println("WARNUNG: SpoutBrowser-Fenster nicht " +
		"gefunden, Größe konnte nicht gesetzt werden.")
}
