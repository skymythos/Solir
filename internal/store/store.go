package store

import (
	"os"
	"path/filepath"
)

func ResolveHome() (string, error) {
	if env := os.Getenv("SOLIR_HOME"); env != "" {
		return env, nil
	}
	if env := os.Getenv("SKYBOT_HOME"); env != "" {
		return env, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	legacy := filepath.Join(home, ".skybot")
	if _, err := os.Stat(legacy); err == nil {
		return legacy, nil
	}
	return filepath.Join(home, ".solir"), nil
}
