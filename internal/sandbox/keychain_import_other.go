//go:build !darwin

package sandbox

func (l *SandboxLayout) CheckProfileKeychain(string) error {
	return nil
}

func hasKeychainAuthForTool(string) bool {
	return false
}

func hasIsolatedKeychainAuth(string, string) bool {
	return false
}

func importHostKeychainAuth(string, string, string) ([]string, error) {
	return nil, nil
}
