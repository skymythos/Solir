package connector

import (
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"slices"
	"strings"
)

func NormalizeEndpointURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", ErrInvalidRequest
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", ErrInvalidRequest
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	return u.String(), nil
}

func TunnelURLForEndpoint(endpointURL, tunnelPath string) (string, error) {
	u, err := url.Parse(endpointURL)
	if err != nil || u.Host == "" {
		return "", ErrInvalidRequest
	}
	if u.Scheme == "https" {
		u.Scheme = "wss"
	} else {
		u.Scheme = "ws"
	}
	p := strings.TrimSpace(tunnelPath)
	if p == "" {
		p = "/connector/v1/tunnel"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u.Path = strings.TrimRight(u.Path, "/") + p
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func DeriveClusterID(endpointURL string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(endpointURL))))
	return "cluster-" + hex.EncodeToString(sum[:6])
}

func defaultClusterLabel(endpointURL, requestedLabel string) string {
	trimmed := strings.TrimSpace(requestedLabel)
	if trimmed != "" {
		return trimmed
	}
	u, err := url.Parse(endpointURL)
	if err == nil && u.Host != "" {
		return u.Host
	}
	return "SkyMythos Cloud"
}

func cloneDirectories(dirs []DispatchedDirectory) []DispatchedDirectory {
	if len(dirs) == 0 {
		return nil
	}
	out := make([]DispatchedDirectory, len(dirs))
	copy(out, dirs)
	return out
}

func cloneProfile(p ClusterProfile) ClusterProfile {
	p.Directories = cloneDirectories(p.Directories)
	return p
}

func sortedProfileSlice(m map[string]ClusterProfile) []ClusterProfile {
	ids := make([]string, 0, len(m))
	for id := range m {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	out := make([]ClusterProfile, 0, len(ids))
	for _, id := range ids {
		out = append(out, cloneProfile(m[id]))
	}
	return out
}
