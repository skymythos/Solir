package sandbox

import (
	"github.com/SkyMythos-ai/skybot/internal/sandbox/internal/toolchain"
)

var UserToolchainRelDirs = toolchain.UserRelDirs

func BuildCommandPath(extraFront []string, inheritedPath, userHome string, includeHostToolchains bool) string {
	return toolchain.BuildCommandPath(extraFront, inheritedPath, userHome, includeHostToolchains, ValidateGrantPath)
}

func BinaryCompanionBinDirs(binaryPath string) []string {
	return toolchain.BinaryCompanionBinDirs(binaryPath)
}

func HostUserToolchainBinDirs(userHome string) []string {
	return toolchain.HostUserBinDirs(userHome, ValidateGrantPath)
}

func HostSystemToolchainBinDirs() []string {
	return toolchain.HostSystemBinDirs()
}

func HostToolchainShimDirs(userHome string) []string {
	return toolchain.HostShimDirs(userHome, ValidateGrantPath)
}

func applyHostToolchainEnv(base map[string]string, spec ExecSpec, profileHome string) {
	toolchain.ApplyHostEnv(base, spec.offline, spec.UserHome, spec.WorkDir, profileHome, pathWithinRoot)
}
