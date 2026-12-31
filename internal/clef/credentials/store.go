package credentials

import (
	"strings"
	"sync"
)

const decisionSecretPrefix = MaasSecretKeyPrefix + "decision-"

type RuntimeSecretStore struct {
	mu       sync.RWMutex
	secrets  map[string]runtimeSecret
	revision uint64
}

type runtimeSecret struct {
	value   string
	version uint64
}

func NewRuntimeSecretStore() *RuntimeSecretStore {
	return &RuntimeSecretStore{
		secrets: make(map[string]runtimeSecret),
	}
}

func (r *RuntimeSecretStore) Apply(set map[string]string, del []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, v := range set {
		cleanKey := strings.TrimSpace(k)
		if cleanKey == "" {
			continue
		}
		if v == "" {
			delete(r.secrets, cleanKey)
			continue
		}
		if r.secrets[cleanKey].value != v {
			r.revision++
			r.secrets[cleanKey] = runtimeSecret{value: v, version: r.revision}
		}
	}
	for _, k := range del {
		if cleanKey := strings.TrimSpace(k); cleanKey != "" {
			delete(r.secrets, cleanKey)
		}
	}
}

const (
	MaasSecretKeyPrefix     = "maas:"
	RelaySecretKeyPrefix    = "relay:"
	RelayTargetURLKeyPrefix = "relay_url:"
)

func MaasSecretKey(providerID string) string {
	return MaasSecretKeyPrefix + strings.TrimSpace(providerID)
}

func (r *RuntimeSecretStore) Get(key string) (string, bool) {
	cleanKey := strings.TrimSpace(key)
	if cleanKey == "" || strings.HasPrefix(cleanKey, decisionSecretPrefix) {
		return "", false
	}
	secret := r.lookup(cleanKey)
	return secret.value, secret.version != 0
}

func (r *RuntimeSecretStore) lookup(cleanKey string) runtimeSecret {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.secrets[cleanKey]
}

func (r *RuntimeSecretStore) Snapshot() map[string]string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	cp := make(map[string]string, len(r.secrets))
	for key, value := range r.secrets {
		if !strings.HasPrefix(key, decisionSecretPrefix) {
			cp[key] = value.value
		}
	}
	return cp
}

func (r *RuntimeSecretStore) Values() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	vals := make([]string, 0, len(r.secrets))
	for _, v := range r.secrets {
		vals = append(vals, v.value)
	}
	return vals
}

func (r *RuntimeSecretStore) Provider(id string) (string, uint64) {
	key := r.lookup(MaasSecretKey(id))
	value := strings.TrimSpace(key.value)
	if value == "" {
		return "", 0
	}
	return value, key.version
}

func (r *RuntimeSecretStore) ProviderKey(id string) string {
	value, _ := r.Provider(id)
	return value
}

func (r *RuntimeSecretStore) ProviderVersion(id string) uint64 {
	_, version := r.Provider(id)
	return version
}
