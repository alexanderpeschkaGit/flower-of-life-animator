//go:build windows

package main

import (
	"fmt"
	"os/exec"
	"strconv"
	"time"
)

// prepareChild: auf Windows nichts nötig; der Prozessbaum
// wird beim Beenden über die eigene PID geschlossen.
func prepareChild(cmd *exec.Cmd) {}

// killChildTree beendet nur den Prozessbaum des von diesem
// Relay gestarteten SpoutBrowser-Childs (eigene PID mit
// /T = Baum). Niemals pauschal nach Prozessname: fremde
// Chrome-/SpoutBrowser-Fenster und Resolume bleiben offen.
func killChildTree(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	pid := cmd.Process.Pid
	kill := exec.Command("taskkill", "/PID",
		strconv.Itoa(pid), "/T", "/F")
	if out, err := kill.CombinedOutput(); err != nil {
		fmt.Printf("SpoutBrowser-Child (PID %d) per taskkill nicht beendet (%v, %s) – direkter Kill als Rückfall.\n",
			pid, err, string(out))
		_ = cmd.Process.Kill()
	} else {
		fmt.Printf("SpoutBrowser-Child (PID %d, eigener Prozessbaum) beendet.\n", pid)
	}
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
	}
}
