package projects

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/piruntime"
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// CoordinatorMCPConfig configures the zero-port UDS or loopback coordinator MCP server.
type CoordinatorMCPConfig struct {
	SocketPath string
	BridgeURL  string
	Token      string
	ProjectID  string
	SessionID  string
}

type bridgeCredentials struct {
	socketPath string
	url        string
	token      string
	projectID  string
	sessionID  string
}

// RunCoordinatorMCPServer runs a zero-dependency stdio MCP JSON-RPC 2.0 server backed by a project's loopback bridge.
func RunCoordinatorMCPServer(ctx context.Context, bridgeURL, bridgeToken string, stdin io.Reader, stdout io.Writer) error {
	return RunCoordinatorMCPServerWithConfig(ctx, CoordinatorMCPConfig{
		BridgeURL: bridgeURL,
		Token:     bridgeToken,
	}, stdin, stdout)
}

func normalizedToolJSONInput(raw []byte) (json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return json.RawMessage("{}"), nil
	}
	if !json.Valid(trimmed) {
		return nil, errors.New("tool input must be valid JSON")
	}
	return json.RawMessage(trimmed), nil
}

func InvokeCoordinatorTool(ctx context.Context, cfg CoordinatorMCPConfig, toolName string, rawInput []byte, stdout io.Writer) error {
	name := strings.TrimSpace(toolName)
	if name == "" {
		return errors.New("tool name is required")
	}
	creds, err := resolveCoordinatorMCPConfig(cfg)
	if err != nil {
		return err
	}
	args, err := normalizedToolJSONInput(rawInput)
	if err != nil {
		return err
	}
	httpClient := newCoordinatorHTTPClient(creds)
	callID := fmt.Sprintf("cli-%d", time.Now().UnixNano())
	toolRes, err := callBridgeTool(ctx, httpClient, creds, callID, name, args)
	if err != nil {
		return err
	}
	lines := make([]string, 0, len(toolRes.Content))
	for _, block := range toolRes.Content {
		if block.Text != "" {
			lines = append(lines, block.Text)
		}
	}
	if len(lines) == 0 {
		_, err = fmt.Fprintln(stdout, "{}")
		return err
	}
	_, err = fmt.Fprintln(stdout, strings.Join(lines, "\n"))
	return err
}

// RunCoordinatorMCPServerWithConfig runs the stdio MCP JSON-RPC 2.0 server over UDS (preferred) or HTTP bridge URL,
// dispatching tools/call requests concurrently with bounded worker parallelism.
func RunCoordinatorMCPServerWithConfig(ctx context.Context, cfg CoordinatorMCPConfig, stdin io.Reader, stdout io.Writer) error {
	creds, err := resolveCoordinatorMCPConfig(cfg)
	if err != nil {
		return err
	}

	httpClient := newCoordinatorHTTPClient(creds)
	reader := bufio.NewReaderSize(stdin, 64*1024)
	var writeMu sync.Mutex

	writeResp := func(resp rpcResponse) error {
		payload, mErr := json.Marshal(resp)
		if mErr != nil {
			return mErr
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		_, wErr := fmt.Fprintf(stdout, "%s\n", payload)
		return wErr
	}

	const maxConcurrentCalls = 16
	sem := make(chan struct{}, maxConcurrentCalls)
	var wg sync.WaitGroup
	defer wg.Wait()

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		msgBytes, rErr := readMCPMessage(reader)
		if rErr != nil {
			if errors.Is(rErr, io.EOF) {
				return nil
			}
			return rErr
		}
		if len(bytes.TrimSpace(msgBytes)) == 0 {
			continue
		}
		var req rpcRequest
		if uErr := json.Unmarshal(msgBytes, &req); uErr != nil {
			continue
		}
		if req.Method == "tools/call" {
			if err := dispatchMCPConcurrentCall(ctx, sem, &wg, httpClient, creds, req, writeResp); err != nil {
				return err
			}
			continue
		}
		dispatchMCPRequest(ctx, httpClient, creds, req, writeResp)
	}
}

func resolveCoordinatorMCPConfig(cfg CoordinatorMCPConfig) (bridgeCredentials, error) {
	socketPath := fallbackEnv(cfg.SocketPath, "SOLIR_COORDINATOR_SOCKET")
	bridgeURL := strings.TrimRight(fallbackEnv(cfg.BridgeURL, "SKYBOT_BRIDGE_URL"), "/")
	token := strings.TrimSpace(cfg.Token)
	if token == "" {
		token = fallbackEnv("", "SOLIR_COORDINATOR_TOKEN")
	}
	if token == "" {
		token = fallbackEnv("", "SKYBOT_BRIDGE_TOKEN")
	}
	if socketPath != "" {
		bridgeURL = "http://unix"
	}
	if (socketPath == "" && bridgeURL == "") || token == "" {
		return bridgeCredentials{}, errors.New("coordinator socket/bridge-url and token are required")
	}
	return bridgeCredentials{
		socketPath: socketPath,
		url:        bridgeURL,
		token:      token,
		projectID:  fallbackEnv(cfg.ProjectID, "SOLIR_COORDINATOR_PROJECT_ID"),
		sessionID:  fallbackEnv(cfg.SessionID, "SOLIR_COORDINATOR_SESSION_ID"),
	}, nil
}

func fallbackEnv(explicit, envKey string) string {
	trimmed := strings.TrimSpace(explicit)
	if trimmed != "" {
		return trimmed
	}
	return strings.TrimSpace(os.Getenv(envKey))
}

func newCoordinatorHTTPClient(creds bridgeCredentials) *http.Client {
	client := &http.Client{Timeout: 15 * time.Minute}
	if creds.socketPath == "" {
		return client
	}
	client.Transport = &http.Transport{
		DialContext: func(dialCtx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(dialCtx, "unix", creds.socketPath)
		},
	}
	return client
}

func dispatchMCPConcurrentCall(
	ctx context.Context,
	sem chan struct{},
	wg *sync.WaitGroup,
	client *http.Client,
	creds bridgeCredentials,
	req rpcRequest,
	writeResp func(rpcResponse) error,
) error {
	select {
	case sem <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	wg.Go(func() {
		defer func() { <-sem }()
		handleMCPToolsCall(ctx, client, creds, req, isMCPNotification(req.ID), writeResp)
	})
	return nil
}

func isMCPNotification(id json.RawMessage) bool {
	trimmed := bytes.TrimSpace(id)
	return len(trimmed) == 0 || string(trimmed) == "null"
}

func dispatchMCPRequest(ctx context.Context, client *http.Client, creds bridgeCredentials, req rpcRequest, writeResp func(rpcResponse) error) {
	isNotification := isMCPNotification(req.ID)
	switch req.Method {
	case "initialize":
		if !isNotification {
			_ = writeResp(mcpInitializeResponse(req.ID, creds.socketPath != ""))
		}
	case "notifications/initialized":
		// Standard MCP client ready notification.
	case "ping":
		if !isNotification {
			_ = writeResp(rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}})
		}
	case "tools/list":
		handleMCPToolsList(ctx, client, creds, req.ID, isNotification, writeResp)
	case "tools/call":
		handleMCPToolsCall(ctx, client, creds, req, isNotification, writeResp)
	default:
		if !isNotification {
			_ = writeResp(rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32601, Message: "method not found: " + req.Method},
			})
		}
	}
}

func mcpInitializeResponse(id json.RawMessage, isSolirUDS bool) rpcResponse {
	serverName := "skybot-coordinator"
	if isSolirUDS {
		serverName = "solir-coordinator"
	}
	return rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result: map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities": map[string]any{
				"tools": map[string]any{},
			},
			"serverInfo": map[string]any{
				"name":    serverName,
				"version": "1.0.0",
			},
		},
	}
}

func handleMCPToolsList(ctx context.Context, client *http.Client, creds bridgeCredentials, id json.RawMessage, isNotification bool, writeResp func(rpcResponse) error) {
	tools, lErr := fetchBridgeTools(ctx, client, creds)
	if isNotification {
		return
	}
	if lErr != nil {
		_ = writeResp(rpcResponse{
			JSONRPC: "2.0",
			ID:      id,
			Error:   &rpcError{Code: -32603, Message: lErr.Error()},
		})
		return
	}
	mcpTools := make([]map[string]any, 0, len(tools))
	for _, td := range tools {
		schema := td.Parameters
		if schema == nil {
			schema = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		mcpTools = append(mcpTools, map[string]any{
			"name":        td.Name,
			"description": td.Description,
			"inputSchema": schema,
		})
	}
	_ = writeResp(rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  map[string]any{"tools": mcpTools},
	})
}

func handleMCPToolsCall(ctx context.Context, client *http.Client, creds bridgeCredentials, req rpcRequest, isNotification bool, writeResp func(rpcResponse) error) {
	var params struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if uErr := json.Unmarshal(req.Params, &params); uErr != nil {
		if !isNotification {
			_ = writeResp(rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "invalid tools/call params"},
			})
		}
		return
	}
	callID := strings.Trim(string(req.ID), `"`)
	if callID == "" {
		callID = fmt.Sprintf("mcp-%d", time.Now().UnixNano())
	}
	args := bytes.TrimSpace(params.Arguments)
	if len(args) == 0 {
		args = json.RawMessage("{}")
	}
	toolRes, cErr := callBridgeTool(ctx, client, creds, callID, params.Name, args)
	if isNotification {
		return
	}
	if cErr != nil {
		_ = writeResp(rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"content": []map[string]string{{"type": "text", "text": cErr.Error()}},
				"isError": true,
			},
		})
		return
	}
	_ = writeResp(rpcResponse{
		JSONRPC: "2.0",
		ID:      req.ID,
		Result: map[string]any{
			"content": formatMCPToolResultBlocks(toolRes),
			"isError": false,
		},
	})
}

func formatMCPToolResultBlocks(toolRes piruntime.ToolResult) []map[string]any {
	blocks := make([]map[string]any, 0, len(toolRes.Content))
	for _, b := range toolRes.Content {
		t := b.Type
		if t == "" {
			t = "text"
		}
		if t == "image" && b.Data != "" {
			mimeType := b.MimeType
			if mimeType == "" {
				mimeType = "image/png"
			}
			blocks = append(blocks, map[string]any{
				"type":     "image",
				"data":     b.Data,
				"mimeType": mimeType,
			})
			continue
		}
		blocks = append(blocks, map[string]any{"type": t, "text": b.Text})
	}
	return blocks
}

func readMCPMessage(r *bufio.Reader) ([]byte, error) {
	for {
		line, err := r.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, err
		}
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			if errors.Is(err, io.EOF) {
				return nil, io.EOF
			}
			continue
		}
		// Support Content-Length framed LSP/MCP messages as well as newline-delimited JSON-RPC.
		if strings.HasPrefix(strings.ToLower(trimmed), "content-length:") {
			return readContentLengthBody(r, trimmed)
		}
		return []byte(trimmed), nil
	}
}

func readContentLengthBody(r *bufio.Reader, headerLine string) ([]byte, error) {
	lengthStr := strings.TrimSpace(headerLine[len("content-length:"):])
	n, pErr := strconv.Atoi(lengthStr)
	if pErr != nil || n < 0 {
		return nil, fmt.Errorf("invalid Content-Length %q", lengthStr)
	}
	for {
		hdr, hErr := r.ReadString('\n')
		if hErr != nil {
			return nil, hErr
		}
		if strings.TrimSpace(hdr) == "" {
			break
		}
	}
	buf := make([]byte, n)
	if _, rErr := io.ReadFull(r, buf); rErr != nil {
		return nil, rErr
	}
	return buf, nil
}

func applyBridgeHeaders(req *http.Request, creds bridgeCredentials) {
	req.Header.Set("Authorization", "Bearer "+creds.token)
	if creds.projectID != "" {
		req.Header.Set("X-Solir-Project-Id", creds.projectID)
	}
	if creds.sessionID != "" {
		req.Header.Set("X-Solir-Session-Id", creds.sessionID)
	}
}

func fetchBridgeTools(ctx context.Context, client *http.Client, creds bridgeCredentials) ([]piruntime.ToolDef, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, creds.url+"/tools", nil)
	if err != nil {
		return nil, err
	}
	applyBridgeHeaders(req, creds)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("bridge GET /tools HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var tools []piruntime.ToolDef
	if err := json.NewDecoder(resp.Body).Decode(&tools); err != nil {
		return nil, err
	}
	return tools, nil
}

func callBridgeTool(ctx context.Context, client *http.Client, creds bridgeCredentials, callID, name string, input json.RawMessage) (piruntime.ToolResult, error) {
	payload, err := json.Marshal(struct {
		ID    string          `json:"id"`
		Name  string          `json:"name"`
		Input json.RawMessage `json:"input"`
	}{
		ID:    callID,
		Name:  name,
		Input: input,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, creds.url+"/tool", bytes.NewReader(payload))
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	applyBridgeHeaders(req, creds)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if resp.StatusCode != http.StatusOK {
		return piruntime.ToolResult{}, fmt.Errorf("tool %s error (%d): %s", name, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var out piruntime.ToolResult
	if err := json.Unmarshal(raw, &out); err != nil {
		return piruntime.ToolResult{}, err
	}
	return out, nil
}
