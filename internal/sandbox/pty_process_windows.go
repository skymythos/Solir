//go:build windows

package sandbox

import "github.com/SkyMythos-ai/skybot/internal/sandbox/internal/retirement"

func ptyProcessTree() retirement.Tree {
	return retirement.Tree{}
}

func killProcessGroup(_ int) {}
