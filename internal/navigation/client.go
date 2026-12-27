package navigation

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxServerVersionBytes = 96
	progressComplete      = 100
)

const (
	actionPrepare    = "prepare"
	actionReferences = "references"
)

type Request struct {
	Project  string
	Root     string
	Path     string
	Content  string
	Position Position
	Action   string
}

type Result struct {
	Locations    []Location
	Incomplete   bool
	DocumentOnly bool
	Version      string
	Capabilities []string
	Progress     string
}

var methods = map[string]string{
	"definition":     "textDocument/definition",
	"typeDefinition": "textDocument/typeDefinition",
	"implementation": "textDocument/implementation",
	"references":     "textDocument/references",
}

func IsAction(action string) bool { return methods[action] != "" || action == actionPrepare }

type client struct {
	*transport
	root         string
	version      string
	capabilities []string
	highlights   bool
}

func open(ctx, lifetime context.Context, root string, app launch) (*client, error) {
	proc, err := sandbox.StartOffline(lifetime, app.tool)
	if err != nil {
		return nil, err
	}
	folder := object{"uri": fileURI(root), "name": filepath.Base(root)}
	c := &client{transport: connect(proc, folder), root: root}
	stop := context.AfterFunc(ctx, proc.Close)
	defer stop()
	if err := c.initialize(ctx, app.options); err != nil {
		proc.Close()
		return nil, err
	}
	return c, nil
}

func clientCapabilities() object {
	link := object{"linkSupport": true}
	return object{
		"general":      object{"positionEncodings": []string{"utf-16"}},
		"workspace":    object{"workspaceFolders": true, "configuration": true, "applyEdit": false},
		"window":       object{"workDoneProgress": true},
		"textDocument": object{"definition": link, "typeDefinition": link, "implementation": link, "references": object{}, "documentHighlight": object{}},
	}
}

func (c *client) initialize(ctx context.Context, options object) error {
	result, err := c.call(ctx, lspInitialize, object{
		"processId": nil, "rootUri": c.folder["uri"], "workspaceFolders": []object{c.folder},
		"clientInfo": object{"name": "Solir"}, "capabilities": clientCapabilities(), "initializationOptions": options,
	})
	if err != nil {
		return err
	}
	var reply struct {
		Capabilities map[string]json.RawMessage
		ServerInfo   struct{ Version string }
	}
	if json.Unmarshal(result, &reply) != nil || reply.Capabilities == nil {
		return ErrProtocol
	}
	if encoding, ok := reply.Capabilities["positionEncoding"]; ok && string(encoding) != "\"utf-16\"" {
		return ErrUnsupported
	}
	c.highlights = provides(reply.Capabilities["documentHighlightProvider"])
	for _, action := range []string{"definition", "typeDefinition", "implementation", "references"} {
		if provides(reply.Capabilities[action+"Provider"]) {
			c.capabilities = append(c.capabilities, action)
		}
	}
	c.version = cleanVersion(reply.ServerInfo.Version)
	return c.notify(lspInitialized, object{})
}

func cleanVersion(version string) string {
	if len(version) > maxServerVersionBytes {
		return ""
	}
	if strings.IndexFunc(version, unicode.IsControl) >= 0 {
		return ""
	}
	return version
}

func (c *client) status() Result {
	res := Result{Version: c.version, Capabilities: slices.Clone(c.capabilities)}
	if progress := c.progress.Load(); progress > 0 && progress < progressComplete {
		res.Progress = fmt.Sprintf("%d%%", progress)
	}
	return res
}

func (c *client) run(ctx context.Context, in Request) (Result, error) {
	res := c.status()
	if in.Action == actionPrepare {
		return res, nil
	}
	if !slices.Contains(c.capabilities, in.Action) {
		return res, ErrUnsupported
	}
	uri := fileURI(filepath.Join(c.root, in.Path))
	doc := object{"uri": uri, "version": c.seq + 1, "languageId": languageID(in.Path), "text": in.Content}
	if err := c.notify(lspTextDocumentDidOpen, object{"textDocument": doc}); err != nil {
		return res, err
	}
	id := object{"uri": uri}
	params := object{"textDocument": id, "position": in.Position}
	if in.Action == actionReferences {
		params["context"] = object{"includeDeclaration": true}
	}
	res, err := c.locations(ctx, in, params)
	if closeErr := c.notify(lspTextDocumentDidClose, object{"textDocument": id}); closeErr != nil {
		return res, closeErr
	}
	return res, err
}

func provides(value json.RawMessage) bool {
	return string(value) == "true" || len(value) > 0 && value[0] == '{'
}

func (c *client) locations(ctx context.Context, in Request, params object) (Result, error) {
	data, err := c.call(ctx, methods[in.Action], params)
	res := c.status()
	if err != nil {
		return res, err
	}
	res.Locations, res.Incomplete, err = decodeLocations(data, c.root)
	if err != nil || in.Action != actionReferences || len(res.Locations) > 0 || !c.highlights {
		return res, err
	}
	delete(params, "context")
	data, err = c.call(ctx, lspTextDocumentDocumentHighlight, params)
	if err != nil {
		return res, err
	}
	res.Locations, err = decodeHighlights(data, c.root, fileURI(filepath.Join(c.root, in.Path)))
	res.DocumentOnly = len(res.Locations) > 0
	res.Incomplete = res.Incomplete || res.DocumentOnly
	return res, err
}
