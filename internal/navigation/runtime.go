package navigation

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const minTrustedPathDepth = 3

type launch struct {
	tool    sandbox.OfflineTool
	options map[string]any
}

var serverArgs = map[string][]string{
	"typescript-language-server": {"--stdio"}, "pyright-langserver": {"--stdio"}, "basedpyright-langserver": {"--stdio"}, "vtsls": {"--stdio"}, "kotlin-lsp": {"--stdio"},
	"tsgo": {"--lsp", "--stdio"}, "ty": {"server"}, "clangd": {"--background-index=false", "--enable-config=false", "--log=error"},
}

func goRuntime(home string) string {
	for _, dir := range searchPaths(home) {
		bin, err := checkExecutable(filepath.Join(dir, "go"), home)
		if err != nil || !trustedRuntime(home, bin) || filepath.Base(bin) != "go" {
			continue
		}
		root := filepath.Dir(filepath.Dir(bin))
		if regularFile(filepath.Join(root, "src/runtime/runtime.go")) && regularFile(filepath.Join(root, "bin/go")) {
			return root
		}
	}
	return ""
}

func (s Server) MissingRuntime(home string) string {
	switch s.Name {
	case "sourcekit-lsp":
		return swiftRuntime(s.Path)
	case "gopls":
		if goRuntime(home) == "" {
			return "Go"
		}
	case "typescript-language-server", "vtsls", "pyright-langserver", "basedpyright-langserver":
		if localRuntime(home, "node") == "" {
			return "Node.js"
		}
	}
	return ""
}

func (s Server) command(home, root string, driver sandbox.Driver) (launch, error) {
	if !s.Matches(home) {
		return launch{}, ErrUnavailable
	}
	selected, err := filepath.EvalSymlinks(s.Path)
	if err != nil {
		return launch{}, ErrUnavailable
	}
	binary := selected
	if filepath.Base(selected) != s.Name {
		binary = s.Path
	}
	env := map[string]string{
		"PATH":    "/usr/bin:/bin:/usr/sbin:/sbin",
		"GOPROXY": "off", "GOSUMDB": "off", "GOENV": "off", "GOTOOLCHAIN": "local", "GOTELEMETRY": "off",
		"CARGO_NET_OFFLINE": "true", "RUSTUP_AUTO_INSTALL": "0", "npm_config_offline": "true",
		"PIP_NO_INDEX": "1", "GRADLE_OPTS": "-Dorg.gradle.offline=true", "DO_NOT_TRACK": "1",
	}
	app := launch{tool: sandbox.OfflineTool{Driver: driver, UserHome: home, WorkDir: root, Binary: binary, Args: serverArgs[s.Name], Env: env}, options: map[string]any{}}
	switch s.Name {
	case "gopls":
		root := goRuntime(home)
		if root == "" {
			return launch{}, ErrUnavailable
		}
		app.runtimePath(root, filepath.Join(root, "bin"))
		env["GOROOT"] = root
	case "typescript-language-server", "vtsls", "pyright-langserver", "basedpyright-langserver":
		app.node(selected, s.Name)
	case "sourcekit-lsp":
		app.swift(selected)
	case "rust-analyzer":
		if strings.HasPrefix(selected, filepath.Join(home, ".rustup", "toolchains")+string(filepath.Separator)) {
			app.runtimeDirectory(selected)
		}
		app.options["cargo"] = map[string]any{"buildScripts": map[string]bool{"enable": false}}
		app.options["procMacro"] = map[string]bool{"enable": false}
		app.options["checkOnSave"] = false
	case "pylsp", "ty", "jdtls", "kotlin-language-server", "kotlin-lsp":
		app.runtimeDirectory(selected)
	}
	return app, nil
}

func (app *launch) runtimePath(path, bin string) {
	app.tool.RuntimePaths = append(app.tool.RuntimePaths, path)
	app.tool.Env["PATH"] = bin + ":" + app.tool.Env["PATH"]
}

func regularFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	return info.Mode().IsRegular()
}

func localRuntime(home, name string) string {
	for _, dir := range searchPaths(home) {
		path, err := checkExecutable(filepath.Join(dir, name), home)
		if err != nil || !trustedRuntime(home, path) {
			continue
		}
		return path
	}
	return ""
}

func trustedRuntime(home, path string) bool {
	for _, dir := range []string{"/usr/", "/opt/homebrew/", "/opt/local/", "/Applications/", home + "/.local/share/mise/installs/", home + "/.nvm/versions/", home + "/.pyenv/versions/", home + "/.rustup/toolchains/"} {
		if strings.HasPrefix(path, dir) {
			return true
		}
	}
	return false
}

func (app *launch) runtimeDirectory(path string) {
	root := filepath.Dir(filepath.Dir(path))
	if trustedRuntime(app.tool.UserHome, path) && strings.Count(root, "/") >= minTrustedPathDepth {
		app.runtimePath(root, filepath.Dir(path))
	}
	if regularFile(filepath.Join(root, "pyvenv.cfg")) {
		app.runtimePath(root, filepath.Dir(path))
	}
}

func (app *launch) node(path, name string) {
	node := localRuntime(app.tool.UserHome, "node")
	if node != "" {
		app.runtimePath(node, filepath.Dir(node))
	}
	before, _, ok := strings.Cut(path, "/node_modules/")
	if ok && trustedRuntime(app.tool.UserHome, path) {
		app.tool.RuntimePaths = append(app.tool.RuntimePaths, before+"/node_modules")
	}
	if name != "typescript-language-server" {
		return
	}
	opts := map[string]any{"disableAutomaticTypingAcquisition": true}
	for _, dir := range []string{"/opt/homebrew/lib/node_modules/typescript", "/usr/local/lib/node_modules/typescript", "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript"} {
		lib := filepath.Join(dir, "lib", "tsserver.js")
		if !regularFile(lib) {
			continue
		}
		app.tool.RuntimePaths = append(app.tool.RuntimePaths, dir)
		opts["path"] = lib
		break
	}
	app.options["tsserver"] = opts
}
