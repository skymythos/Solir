package plugins

import (
	"context"
	"strings"
)

type workerEnvContextKey struct{}

func WithWorkerEnv(ctx context.Context, env map[string]string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(env) == 0 {
		return ctx
	}
	cloned := make(map[string]string, len(env))
	for k, v := range env {
		cleanKey := strings.TrimSpace(k)
		if !isAllowedPluginEnvKey(cleanKey) || containsControlChars(v) {
			continue
		}
		cloned[cleanKey] = v
	}
	if len(cloned) == 0 {
		return ctx
	}
	return context.WithValue(ctx, workerEnvContextKey{}, cloned)
}

func isAllowedPluginEnvKey(key string) bool {
	if !strings.HasPrefix(key, "SOLIR_PLUGIN_") {
		return false
	}
	return key != "SOLIR_PLUGIN_ID" && key != "SOLIR_PLUGIN_VERSION"
}
