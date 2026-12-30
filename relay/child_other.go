//go:build !windows

package main

import (
	"fmt"
	"os/exec"
	"syscall"
	"time"
)

// prepareChild startet den Child in eigener Prozessgruppe,
// damit beim „Alles schließen“ genau dieser Baum endet.
func prepareChild(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// killChildTree beendet nur die Prozessgruppe des von
// diesem Relay gestarteten Childs (Tests/Linux).
func killChildTree(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	pid := cmd.Process.Pid
	if err := syscall.Kill(-pid, syscall.SIGKILL); err != nil {
		_ = cmd.Process.Kill()
	}
	fmt.Printf("Child-Prozessbaum (PID %d) beendet.\n", pid)
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
	}
}
