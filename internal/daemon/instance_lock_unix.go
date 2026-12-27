//go:build !windows

package daemon

import (
	"errors"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const bootTimeFields = 2

const (
	openLockNoFollowFlag       = syscall.O_NOFOLLOW
	linuxClockTicksPerSec      = 100
	linuxStartTimeTolerance    = int64(2 * time.Second)
	linuxProcStatStartFieldIdx = 19
)

func processStartTimeUnixNano(pid int) (int64, bool) {
	if pid <= 0 {
		return 0, false
	}
	if runtime.GOOS == "linux" {
		_, startNano, ok := linuxProcStateAndStartNano(pid)
		if ok {
			return startNano, true
		}
	}
	if pid == os.Getpid() {
		return currentProcessIncarnationNano, true
	}
	return 0, false
}

func processAliveAndMatches(pid int, expectedStartUnixNano int64) bool {
	if pid <= 0 {
		return false
	}
	if err := syscall.Kill(pid, 0); err != nil && !errors.Is(err, syscall.EPERM) {
		return false
	}
	if runtime.GOOS == "linux" {
		return linuxProcessMatches(pid, expectedStartUnixNano)
	}
	if pid == os.Getpid() {
		return expectedStartUnixNano == 0 || expectedStartUnixNano == currentProcessIncarnationNano
	}
	return true
}

func linuxProcessMatches(pid int, expectedStartUnixNano int64) bool {
	state, startNano, ok := linuxProcStateAndStartNano(pid)
	if !ok || state == 'Z' || state == 'X' {
		return false
	}
	if expectedStartUnixNano <= 0 {
		return true
	}
	diff := startNano - expectedStartUnixNano
	if diff < 0 {
		diff = -diff
	}
	return diff <= linuxStartTimeTolerance
}

func linuxProcStateAndStartNano(pid int) (byte, int64, bool) {
	raw, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0, 0, false
	}
	content := string(raw)
	closeIdx := strings.LastIndexByte(content, ')')
	if closeIdx < 0 || closeIdx+1 >= len(content) {
		return 0, 0, false
	}
	fields := strings.Fields(content[closeIdx+1:])
	if len(fields) <= linuxProcStatStartFieldIdx || len(fields[0]) == 0 {
		return 0, 0, false
	}
	startTicks, err := strconv.ParseInt(fields[linuxProcStatStartFieldIdx], 10, 64)
	if err != nil || startTicks < 0 {
		return 0, 0, false
	}
	bootSec, ok := linuxBootTimeSeconds()
	if !ok {
		return fields[0][0], 0, false
	}
	sec := bootSec + startTicks/linuxClockTicksPerSec
	remTicks := startTicks % linuxClockTicksPerSec
	startNano := sec*int64(time.Second) + remTicks*(int64(time.Second)/linuxClockTicksPerSec)
	return fields[0][0], startNano, true
}

func linuxBootTimeSeconds() (int64, bool) {
	raw, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0, false
	}
	for line := range strings.SplitSeq(string(raw), "\n") {
		if !strings.HasPrefix(line, "btime ") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < bootTimeFields {
			return 0, false
		}
		v, parseErr := strconv.ParseInt(fields[1], 10, 64)
		if parseErr != nil {
			return 0, false
		}
		return v, true
	}
	return 0, false
}
