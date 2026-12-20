package plugins

import (
	"errors"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"net/http"
	"time"
)

type imTransport struct {
	transport *http.Transport
}

func (t imTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme != "https" || req.URL.User != nil {
		return nil, errors.New("messaging service requires HTTPS and a URL without credentials")
	}
	return t.transport.RoundTrip(req)
}

func NewIMClient() *http.Client {
	return &http.Client{
		Transport:     imTransport{transport: &http.Transport{DialContext: sandbox.DialPublicTCP}},
		Timeout:       20 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}
