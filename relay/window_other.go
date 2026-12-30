//go:build !windows

package main

// Fenstergröße setzen gibt es nur auf Windows (Ziel-PC).
func fitSpoutWindow(pid, w, h int) {}
