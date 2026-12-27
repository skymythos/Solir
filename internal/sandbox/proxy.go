package sandbox

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
)

const maxRedirects = 5

// DomainApprovalFunc pauses an unknown outbound host request until the user grants ONCE/PROJECT or DENY.
type DomainApprovalFunc func(ctx context.Context, host, projectID string) (GrantScope, error)

// NetworkProxy is solird's embedded local HTTP/CONNECT proxy enforcing domain allowlists
// and live just-in-time approval capsules for sandboxed agent processes.
type NetworkProxy struct {
	policy    *PolicyStore
	approveFn DomainApprovalFunc
	listener  net.Listener
	server    *http.Server
	mu        sync.RWMutex
	projectID string
	conns     map[net.Conn]struct{}
	wg        sync.WaitGroup
	port      int
}

// StartNetworkProxy binds a loopback-only proxy on 127.0.0.1:0.
func StartNetworkProxy(policy *PolicyStore, approveFn DomainApprovalFunc) (*NetworkProxy, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen network proxy: %w", err)
	}
	tcpAddr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		if closeErr := ln.Close(); closeErr != nil {
			slog.Debug("close non-tcp proxy listener", "err", closeErr)
		}
		return nil, errors.New("network proxy listener did not bind TCP address")
	}
	p := &NetworkProxy{
		policy:    policy,
		approveFn: approveFn,
		listener:  ln,
		conns:     make(map[net.Conn]struct{}),
		port:      tcpAddr.Port,
	}
	p.server = &http.Server{
		Handler:           p,
		ReadHeaderTimeout: headerReadLimit,
	}
	p.wg.Go(func() {
		if err := p.server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Debug("network proxy serve ended", "err", err)
		}
	})
	return p, nil
}

// URL returns the loopback proxy URL injected into sandboxed child environments.
func (p *NetworkProxy) URL() string {
	return fmt.Sprintf("http://127.0.0.1:%d", p.port)
}

func (p *NetworkProxy) Port() int {
	return p.port
}

func (p *NetworkProxy) HTTPClient() *http.Client {
	if p == nil {
		return nil
	}
	proxyURL, err := url.Parse(p.URL())
	if err != nil {
		return nil
	}
	transport := &http.Transport{
		Proxy:             http.ProxyURL(proxyURL),
		DisableKeepAlives: true,
	}
	return &http.Client{
		Timeout:   proxyRequestLimit,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errors.New("stopped after 5 redirects")
			}
			return ValidatePublicURL(req.URL.String())
		},
	}
}

func ValidatePublicURL(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return errors.New("url is required")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return fmt.Errorf("invalid url: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return errors.New("url must use http or https scheme")
	}
	if u.User != nil {
		return errors.New("url must not embed credentials")
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return errors.New("url host is required")
	}
	return ValidatePublicHost(host)
}

func ValidatePublicHost(rawHost string) error {
	host := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(rawHost)), ".")
	if host == "" {
		return errors.New("host is required")
	}
	if isForbiddenSSRFHostName(host) {
		return fmt.Errorf("blocked private or internal host: %s", host)
	}
	addr, err := netip.ParseAddr(host)
	if err == nil {
		return ValidatePublicIP(addr)
	}
	return nil
}

func ValidatePublicIP(addr netip.Addr) error {
	unmapped := addr.Unmap()
	if !unmapped.IsValid() ||
		unmapped.IsLoopback() ||
		unmapped.IsPrivate() ||
		unmapped.IsLinkLocalUnicast() ||
		unmapped.IsLinkLocalMulticast() ||
		unmapped.IsInterfaceLocalMulticast() ||
		unmapped.IsMulticast() ||
		unmapped.IsUnspecified() ||
		!unmapped.IsGlobalUnicast() {
		return fmt.Errorf("blocked non-public IP address: %s", unmapped.String())
	}
	cgnat := netip.MustParsePrefix("100.64.0.0/10")
	if cgnat.Contains(unmapped) {
		return fmt.Errorf("blocked carrier-grade NAT IP address: %s", unmapped.String())
	}
	return nil
}

func isForbiddenSSRFHostName(host string) bool {
	if host == "localhost" ||
		host == "ip6-localhost" ||
		host == "ip6-loopback" ||
		host == "metadata" ||
		host == "metadata.google.internal" {
		return true
	}
	for _, suffix := range []string{".localhost", ".local", ".internal"} {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}

func isExplicitLoopbackHost(host string) bool {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

func dialUpstreamSafe(ctx context.Context, network, addr string) (net.Conn, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: upstreamDialLimit}
	if isExplicitLoopbackHost(host) {
		return dialer.DialContext(ctx, network, addr)
	}
	return DialPublicTCP(ctx, network, addr)
}
func DialPublicTCP(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: upstreamDialLimit}
	if err := ValidatePublicHost(host); err != nil {
		return nil, err
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	for _, ip := range ips {
		if err := ValidatePublicIP(ip); err != nil {
			return nil, err
		}
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("host %s resolved no IP addresses", host)
	}
	return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].String(), port))
}

// SetActiveProject scopes project-level domain grants.
func (p *NetworkProxy) SetActiveProject(projectID string) {
	p.mu.Lock()
	p.projectID = projectID
	p.mu.Unlock()
}

// Close shuts down the local network proxy and drains all active tunnel goroutines.
func (p *NetworkProxy) Close() error {
	ctx, cancel := shutdownBudget.bind(context.Background())
	defer cancel()
	err := p.server.Shutdown(ctx)
	p.closeTrackedConns()
	p.wg.Wait()
	return err
}

func (p *NetworkProxy) trackConn(c net.Conn) {
	p.mu.Lock()
	p.conns[c] = struct{}{}
	p.mu.Unlock()
}

func (p *NetworkProxy) untrackConn(c net.Conn) {
	p.mu.Lock()
	delete(p.conns, c)
	p.mu.Unlock()
}

func (p *NetworkProxy) closeTrackedConns() {
	p.mu.Lock()
	active := make([]net.Conn, 0, len(p.conns))
	for c := range p.conns {
		active = append(active, c)
	}
	p.conns = make(map[net.Conn]struct{})
	p.mu.Unlock()
	for _, c := range active {
		if err := c.Close(); err != nil {
			slog.Debug("close tracked proxy conn", "err", err)
		}
	}
}

func (p *NetworkProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host := normalizeHost(r.Host)
	if !p.authorizeHost(r.Context(), host) {
		http.Error(w, fmt.Sprintf("solir sandbox blocked outbound host: %s", host), http.StatusForbidden)
		return
	}
	if r.Method == http.MethodConnect {
		p.handleConnect(w, r)
		return
	}
	p.handleHTTP(w, r)
}

func (p *NetworkProxy) authorizeHost(ctx context.Context, host string) bool {
	p.mu.RLock()
	projID := p.projectID
	p.mu.RUnlock()
	if p.policy.IsDomainAllowed(host, projID) {
		return true
	}
	if p.approveFn == nil {
		return false
	}
	scope, err := p.approveFn(ctx, host, projID)
	if err != nil || scope == ScopeDeny || scope == "" {
		return false
	}
	if scope == ScopeProject {
		if _, err := p.policy.AllowDomain(DomainRule{Host: host, Scope: ScopeProject, ProjectID: projID}); err != nil {
			slog.Debug("persist approved domain failed", "host", host, "err", err)
		}
		return true
	}
	return scope == ScopeOnce
}

func (p *NetworkProxy) handleConnect(w http.ResponseWriter, r *http.Request) {
	upstream, err := dialUpstreamSafe(r.Context(), "tcp", r.Host)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		if closeErr := upstream.Close(); closeErr != nil {
			slog.Debug("close upstream conn", "err", closeErr)
		}
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return
	}
	clientConn, _, err := hj.Hijack()
	if err != nil {
		if closeErr := upstream.Close(); closeErr != nil {
			slog.Debug("close upstream conn", "err", closeErr)
		}
		return
	}
	if _, err := clientConn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); err != nil {
		if closeErr := clientConn.Close(); closeErr != nil {
			slog.Debug("close client conn after write error", "err", closeErr)
		}
		if closeErr := upstream.Close(); closeErr != nil {
			slog.Debug("close upstream conn after write error", "err", closeErr)
		}
		return
	}
	p.trackConn(clientConn)
	p.trackConn(upstream)
	p.wg.Add(2)
	go p.pipeAndClose(upstream, clientConn)
	go p.pipeAndClose(clientConn, upstream)
}

func upstreamResponse(w http.ResponseWriter, transport http.RoundTripper, req *http.Request) *http.Response {
	resp, err := transport.RoundTrip(req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return nil
	}
	if resp == nil {
		http.Error(w, "upstream returned empty response", http.StatusBadGateway)
	}
	return resp
}

func (p *NetworkProxy) handleHTTP(w http.ResponseWriter, r *http.Request) {
	outReq := r.Clone(r.Context())
	outReq.RequestURI = ""
	transport := &http.Transport{
		DialContext:       dialUpstreamSafe,
		DisableKeepAlives: true,
	}
	defer transport.CloseIdleConnections()
	resp := upstreamResponse(w, transport, outReq)
	if resp == nil {
		return
	}
	defer func() { _ = resp.Body.Close() }()
	for k, vals := range resp.Header {
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	if _, err := io.Copy(w, resp.Body); err != nil {
		slog.Debug("proxy response copy ended", "err", err)
	}
}

func (p *NetworkProxy) pipeAndClose(dst, src net.Conn) {
	defer p.wg.Done()
	defer p.untrackConn(dst)
	defer p.untrackConn(src)
	if _, err := io.Copy(dst, src); err != nil {
		slog.Debug("proxy tunnel copy ended", "err", err)
	}
	if err := dst.Close(); err != nil {
		slog.Debug("proxy tunnel close dst", "err", err)
	}
	if err := src.Close(); err != nil {
		slog.Debug("proxy tunnel close src", "err", err)
	}
}
