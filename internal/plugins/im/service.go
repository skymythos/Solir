package im

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func ValidateBaseURL(raw, defaultBase string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return defaultBase, nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return "", fmt.Errorf("invalid base URL %q", raw)
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("unsupported base URL scheme %q", u.Scheme)
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func Endpoint(set func(string), defaultBase string) func(string) {
	return func(raw string) {
		if base, err := ValidateBaseURL(raw, defaultBase); err == nil {
			set(base)
		}
	}
}

type Client struct {
	HTTPClient *http.Client
	Service
}

func NewClient(base string) *Client {
	return &Client{HTTPClient: plugins.NewIMClient(), Service: NewService(base)}
}

type Service struct {
	mu         sync.Mutex
	base       string
	generation uint64
	cached     tokenEntry
}

type tokenEntry struct {
	id, secret, token string
	expires           time.Time
}

func NewService(base string) Service {
	return Service{base: strings.TrimRight(strings.TrimSpace(base), "/")}
}

func (s *Service) SetBaseURL(base string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.generation++
	s.base = strings.TrimRight(strings.TrimSpace(base), "/")
	s.cached = tokenEntry{}
}

func (s *Service) Base() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.base
}

func (s *Service) DoJSON(ctx context.Context, client *http.Client, method, path, token string, body, out any) error {
	return plugins.DoIMJSON(ctx, client, s.Base(), method, path, token, body, out)
}

func (s *Service) Token(ctx context.Context, id, secret string, fetch func(context.Context, string, string, string) (string, time.Duration, error)) (string, error) {
	s.mu.Lock()
	cached, base, generation := s.cached, s.base, s.generation
	s.mu.Unlock()
	if cached.id == id && cached.secret == secret && cached.token != "" && time.Now().Before(cached.expires) {
		return cached.token, nil
	}
	token, ttl, err := fetch(ctx, base, id, secret)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if generation != s.generation {
		return "", errors.New("messaging endpoint changed during token request")
	}
	s.cached = tokenEntry{id: id, secret: secret, token: token, expires: time.Now().Add(ttl)}
	return token, nil
}
