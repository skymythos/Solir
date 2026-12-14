package clef

import (
	"bytes"
	"maps"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

// PeerContext carries verified transport-level identity for a connected Clef stream.
type PeerContext struct {
	Principal       auth.Principal
	DevicePubKeyHex string
	Transport       string // "unix-socket" | "named-pipe" | "websocket" | "iroh-p2p"
	PeerPID         int
}

// SecretScrubber masks known secret values before bytes leave solird or hit disk logs.
type SecretScrubber struct {
	mu      sync.RWMutex
	secrets []string
}

// NewSecretScrubber creates an empty scrubber.
func NewSecretScrubber() *SecretScrubber {
	return &SecretScrubber{}
}

// SetSecrets replaces the active list of secret values to scrub (ignores short <6 char tokens).
func (s *SecretScrubber) SetSecrets(values []string) {
	cleaned := make([]string, 0, len(values))
	for _, v := range values {
		t := strings.TrimSpace(v)
		if len(t) >= 6 {
			cleaned = append(cleaned, t)
		}
	}
	s.mu.Lock()
	s.secrets = cleaned
	s.mu.Unlock()
}

func (s *SecretScrubber) SnapshotSecrets() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return append([]string(nil), s.secrets...)
}

// ScrubString replaces any known secret occurrences with "[REDACTED]".
func (s *SecretScrubber) ScrubString(input string) string {
	s.mu.RLock()
	list := s.secrets
	s.mu.RUnlock()
	out := input
	for _, sec := range list {
		out = strings.ReplaceAll(out, sec, "[REDACTED]")
	}
	return out
}

// ScrubBytes replaces any known secret byte sequences with "[REDACTED]" in UTF-8 text logs.
// Never pass already-marshaled Protobuf wire bytes here; use ScrubProto prior to proto.Marshal.
func (s *SecretScrubber) ScrubBytes(input []byte) []byte {
	s.mu.RLock()
	list := s.secrets
	s.mu.RUnlock()
	if len(list) == 0 || len(input) == 0 {
		return input
	}
	out := input
	for _, sec := range list {
		sb := []byte(sec)
		if bytes.Contains(out, sb) {
			out = bytes.ReplaceAll(out, sb, []byte("[REDACTED]"))
		}
	}
	return out
}

// ScrubProto returns a deep-cloned Protobuf message with all string fields scrubbed
// and normalized to valid UTF-8 before marshaling.
// Scrubbing via protoreflect preserves valid Protobuf varint length prefixes for secrets of any length.
func (s *SecretScrubber) ScrubProto(msg proto.Message) proto.Message {
	if msg == nil {
		return nil
	}
	s.mu.RLock()
	list := s.secrets
	s.mu.RUnlock()
	cloned := proto.Clone(msg)
	if cloned == nil {
		return msg
	}
	scrubReflectMessage(cloned.ProtoReflect(), list)
	return cloned
}

func scrubReflectMessage(m protoreflect.Message, secrets []string) {
	m.Range(func(fd protoreflect.FieldDescriptor, v protoreflect.Value) bool {
		switch {
		case fd.IsList():
			scrubReflectList(fd, v.List(), secrets)
		case fd.IsMap():
			scrubReflectMap(fd, v.Map(), secrets)
		case fd.Kind() == protoreflect.StringKind:
			if scrubbed, changed := scrubStringWithList(v.String(), secrets); changed {
				m.Set(fd, protoreflect.ValueOfString(scrubbed))
			}
		case fd.Kind() == protoreflect.MessageKind:
			scrubReflectMessage(v.Message(), secrets)
		}
		return true
	})
}

func scrubReflectList(fd protoreflect.FieldDescriptor, list protoreflect.List, secrets []string) {
	for i := 0; i < list.Len(); i++ {
		switch fd.Kind() {
		case protoreflect.StringKind:
			if scrubbed, changed := scrubStringWithList(list.Get(i).String(), secrets); changed {
				list.Set(i, protoreflect.ValueOfString(scrubbed))
			}
		case protoreflect.MessageKind:
			scrubReflectMessage(list.Get(i).Message(), secrets)
		}
	}
}

type mapKeyRename struct {
	oldKey protoreflect.MapKey
	newKey protoreflect.MapKey
	val    protoreflect.Value
}

func scrubReflectMap(fd protoreflect.FieldDescriptor, mp protoreflect.Map, secrets []string) {
	keyIsString := fd.MapKey().Kind() == protoreflect.StringKind
	valKind := fd.MapValue().Kind()
	var renames []mapKeyRename

	mp.Range(func(k protoreflect.MapKey, v protoreflect.Value) bool {
		scrubbedVal, valChanged := scrubReflectMapValue(valKind, v, secrets)
		if keyIsString {
			if scrubbedKey, keyChanged := scrubStringWithList(k.String(), secrets); keyChanged {
				renames = append(renames, mapKeyRename{
					oldKey: k,
					newKey: protoreflect.ValueOfString(scrubbedKey).MapKey(),
					val:    scrubbedVal,
				})
				return true
			}
		}
		if valChanged {
			mp.Set(k, scrubbedVal)
		}
		return true
	})

	for _, r := range renames {
		mp.Clear(r.oldKey)
	}
	for _, r := range renames {
		mp.Set(r.newKey, r.val)
	}
}

func scrubReflectMapValue(valKind protoreflect.Kind, v protoreflect.Value, secrets []string) (protoreflect.Value, bool) {
	switch valKind {
	case protoreflect.StringKind:
		if scrubbed, changed := scrubStringWithList(v.String(), secrets); changed {
			return protoreflect.ValueOfString(scrubbed), true
		}
	case protoreflect.MessageKind:
		scrubReflectMessage(v.Message(), secrets)
	}
	return v, false
}

func scrubStringWithList(input string, secrets []string) (string, bool) {
	out := input
	changed := false
	for _, sec := range secrets {
		if strings.Contains(out, sec) {
			out = strings.ReplaceAll(out, sec, "[REDACTED]")
			changed = true
		}
	}
	valid := strings.ToValidUTF8(out, "\uFFFD")
	if valid != out {
		out = valid
		changed = true
	}
	return out, changed
}

// IdempotencyStore caches completed RPC response payloads by idempotency key (INV-05).
type IdempotencyStore struct {
	mu    sync.RWMutex
	cache map[string][]byte
	order []string
	cap   int
}

// NewIdempotencyStore creates a bounded FIFO idempotency response cache.
func NewIdempotencyStore(maxEntries int) *IdempotencyStore {
	if maxEntries <= 0 {
		maxEntries = 512
	}
	return &IdempotencyStore{
		cache: make(map[string][]byte, maxEntries),
		cap:   maxEntries,
	}
}

// Get returns a cached serialized response payload if key was already processed.
func (s *IdempotencyStore) Get(key string) ([]byte, bool) {
	if strings.TrimSpace(key) == "" {
		return nil, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	val, ok := s.cache[key]
	return val, ok
}

// Put stores a serialized response payload under key.
func (s *IdempotencyStore) Put(key string, payload []byte) {
	if strings.TrimSpace(key) == "" {
		return
	}
	cp := make([]byte, len(payload))
	copy(cp, payload)
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.cache[key]; exists {
		s.cache[key] = cp
		return
	}
	if len(s.order) >= s.cap {
		evict := s.order[0]
		s.order = s.order[1:]
		delete(s.cache, evict)
	}
	s.order = append(s.order, key)
	s.cache[key] = cp
}

// RuntimeSecretStore holds host-Keychain secrets strictly in RAM (never written to disk by solird).
// Updated exclusively via the OS-private Native Host -> solird stdin pipe.
type RuntimeSecretStore struct {
	mu      sync.RWMutex
	secrets map[string]string
}

// NewRuntimeSecretStore creates an empty RAM-only secret map.
func NewRuntimeSecretStore() *RuntimeSecretStore {
	return &RuntimeSecretStore{
		secrets: make(map[string]string),
	}
}

// Apply updates or removes secret key/value entries atomically.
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
		r.secrets[cleanKey] = v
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
	if cleanKey == "" {
		return "", false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	val, ok := r.secrets[cleanKey]
	return val, ok
}

func (r *RuntimeSecretStore) Snapshot() map[string]string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	cp := make(map[string]string, len(r.secrets))
	maps.Copy(cp, r.secrets)
	return cp
}

// Values returns all active secret values so SecretScrubber masks them from outbound frames.
func (r *RuntimeSecretStore) Values() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	vals := make([]string, 0, len(r.secrets))
	for _, v := range r.secrets {
		vals = append(vals, v)
	}
	return vals
}
