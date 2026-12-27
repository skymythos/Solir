package navigation

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	lspInitialize                    = "initialize"
	lspInitialized                   = "initialized"
	lspTextDocumentDidOpen           = "textDocument/didOpen"
	lspTextDocumentDidClose          = "textDocument/didClose"
	lspTextDocumentDocumentHighlight = "textDocument/documentHighlight"
)

const (
	maxHeaderBytes        = 8192
	rpcReadBufferSize     = 8192
	maxConfigurationItems = 1024
)

const (
	lspProgress                       = "$/progress"
	lspWorkspaceConfiguration         = "workspace/configuration"
	lspWorkspaceWorkspaceFolders      = "workspace/workspaceFolders"
	lspClientRegisterCapability       = "client/registerCapability"
	lspClientUnregisterCapability     = "client/unregisterCapability"
	lspWindowWorkDoneProgressCreate   = "window/workDoneProgress/create"
	lspWindowShowMessageRequest       = "window/showMessageRequest"
	lspWorkspaceSemanticTokensRefresh = "workspace/semanticTokens/refresh"
	lspWorkspaceInlayHintRefresh      = "workspace/inlayHint/refresh"
	lspWorkspaceCodeLensRefresh       = "workspace/codeLens/refresh"
	lspWorkspaceDiagnosticRefresh     = "workspace/diagnostic/refresh"
)

const maxFrame = 8 << 20

var (
	ErrProtocol    = errors.New("invalid language server response")
	ErrStopped     = errors.New("language server stopped unexpectedly")
	ErrUnsupported = errors.New("unsupported code navigation request")
	ErrFailed      = errors.New("language server could not complete the request")
)

type message struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code int `json:"code"`
	} `json:"error"`
}

func readMessage(reader *bufio.Reader) (message, error) {
	var result message
	total, length := 0, 0
	for {
		line, err := reader.ReadSlice('\n')
		if err != nil {
			return result, err
		}
		total += len(line)
		if total > maxHeaderBytes {
			return result, ErrProtocol
		}
		if bytes.Equal(line, []byte("\r\n")) {
			break
		}
		length, err = parseLength(line, length)
		if err != nil {
			return result, err
		}
	}
	if length == 0 {
		return result, ErrProtocol
	}
	body := make([]byte, length)
	if _, err := io.ReadFull(reader, body); err != nil {
		return result, err
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return result, ErrProtocol
	}
	return result, nil
}

type object = map[string]any
type transport struct {
	proc     *sandbox.OfflineProcess
	folder   object
	seq      int
	replies  chan message
	send     chan struct{}
	quit     chan struct{}
	progress atomic.Int32
}

func connect(proc *sandbox.OfflineProcess, folder object) *transport {
	t := &transport{proc: proc, folder: folder, replies: make(chan message, 1), send: make(chan struct{}, 1), quit: make(chan struct{})}
	go t.listen()
	return t
}

func (t *transport) listen() {
	defer close(t.quit)
	defer t.proc.Close()
	r := bufio.NewReaderSize(t.proc.Output, rpcReadBufferSize)
	for {
		msg, err := readMessage(r)
		if err != nil {
			return
		}
		if msg.Method == "" {
			select {
			case t.replies <- msg:
				continue
			default:
				return
			}
		}
		if msg.Method == lspProgress {
			t.track(msg.Params)
		}
		if len(msg.ID) == 0 {
			continue
		}
		if err := t.write(t.respond(msg)); err != nil {
			return
		}
	}
}

func (t *transport) track(params json.RawMessage) {
	var data struct {
		Value struct {
			Kind       string
			Percentage int32
		}
	}
	if json.Unmarshal(params, &data) != nil {
		return
	}
	if data.Value.Kind == "end" {
		t.progress.Store(100)
		return
	}
	t.progress.Store(max(0, min(progressComplete, data.Value.Percentage)))
}

func (t *transport) respond(m message) object {
	reply := object{"id": m.ID}
	switch m.Method {
	case lspWorkspaceConfiguration:
		var data struct{ Items []json.RawMessage }
		if err := json.Unmarshal(m.Params, &data); err == nil && len(data.Items) <= maxConfigurationItems {
			reply["result"] = make([]any, len(data.Items))
			return reply
		}
	case lspWorkspaceWorkspaceFolders:
		reply["result"] = []object{t.folder}
		return reply
	case lspClientRegisterCapability, lspClientUnregisterCapability, lspWindowWorkDoneProgressCreate, lspWindowShowMessageRequest, lspWorkspaceSemanticTokensRefresh, lspWorkspaceInlayHintRefresh, lspWorkspaceCodeLensRefresh, lspWorkspaceDiagnosticRefresh:
		reply["result"] = nil
		return reply
	}
	reply["error"] = object{"code": -32601, "message": "Unsupported client capability"}
	return reply
}

func (t *transport) write(m object) error {
	m["jsonrpc"] = "2.0"
	data, err := json.Marshal(m)
	if err != nil || len(data) > maxFrame {
		return ErrProtocol
	}
	t.send <- struct{}{}
	defer func() { <-t.send }()
	if _, err := fmt.Fprintf(t.proc.Input, "Content-Length: %d\r\n\r\n", len(data)); err != nil {
		return ErrStopped
	}
	if _, err := t.proc.Input.Write(data); err != nil {
		return ErrStopped
	}
	return nil
}

func (t *transport) notify(method string, params object) error {
	return t.write(object{"method": method, "params": params})
}

func (t *transport) call(ctx context.Context, method string, params object) (json.RawMessage, error) {
	t.seq++
	if err := t.write(object{"method": method, "id": t.seq, "params": params}); err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-t.quit:
		return nil, ErrStopped
	case reply := <-t.replies:
		if string(reply.ID) != strconv.Itoa(t.seq) {
			return nil, ErrProtocol
		}
		if reply.Error != nil {
			return nil, responseError(reply.Error.Code)
		}
		if len(reply.Result) == 0 {
			return nil, ErrProtocol
		}
		return reply.Result, nil
	}
}

func responseError(code int) error {
	switch code {
	case -32601:
		return ErrUnsupported
	case -32800:
		return context.Canceled
	default:
		return ErrFailed
	}
}

func parseLength(line []byte, length int) (int, error) {
	name, field, ok := strings.Cut(string(line), ":")
	if !ok {
		return 0, ErrProtocol
	}
	if !strings.EqualFold(name, "Content-Length") {
		return length, nil
	}
	if length != 0 {
		return 0, ErrProtocol
	}
	size, err := strconv.Atoi(strings.TrimSpace(field))
	if err != nil || size <= 0 || size > maxFrame {
		return 0, ErrProtocol
	}
	return size, nil
}
