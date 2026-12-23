//go:build !windows

package sandbox

import "syscall"

func isolateOfflineProcess(prepared *PreparedCmd) {
	prepared.Cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}
