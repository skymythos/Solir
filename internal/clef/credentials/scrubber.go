package credentials

import (
	"bytes"
	"strings"
	"sync"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

const minScrubLength = 6

type SecretScrubber struct {
	mu      sync.RWMutex
	secrets []string
}

func NewSecretScrubber() *SecretScrubber {
	return &SecretScrubber{}
}

func (s *SecretScrubber) SetSecrets(values []string) {
	cleaned := make([]string, 0, len(values))
	for _, v := range values {
		t := strings.TrimSpace(v)
		if len(t) >= minScrubLength {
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
