package navigation

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxServerBinaryBytes = 512 << 20
	serverSearchLimit    = 32
)

var ErrUnavailable = errors.New("select a compatible local language server")

type Server struct {
	Language string `json:"language"`
	Name     string `json:"name"`
	Path     string `json:"path"`
	Key      string `json:"key"`
}

var languages = map[string][]string{
	"c": {"clangd"}, "cpp": {"clangd"}, "go": {"gopls"},
	"java": {"jdtls"}, "javascript": {"typescript-language-server", "vtsls", "tsgo"},
	"kotlin": {"kotlin-language-server", "kotlin-lsp"}, "latex": {"texlab"},
	"python": {"pyright-langserver", "basedpyright-langserver", "pylsp", "ty"},
	"rust":   {"rust-analyzer"}, "swift": {"sourcekit-lsp"},
	"typescript": {"typescript-language-server", "vtsls", "tsgo"},
}

func Language(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".go":
		return "go"
	case ".ts", ".tsx", ".mts", ".cts":
		return "typescript"
	case ".js", ".jsx", ".mjs", ".cjs":
		return "javascript"
	case ".py", ".pyi", ".pyw":
		return "python"
	case ".c", ".h":
		return "c"
	case ".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx":
		return "cpp"
	case ".java":
		return "java"
	case ".kt", ".kts":
		return "kotlin"
	case ".rs":
		return "rust"
	case ".tex", ".bib":
		return "latex"
	case ".swift":
		return "swift"
	default:
		return ""
	}
}

func languageID(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".tsx":
		return "typescriptreact"
	case ".jsx":
		return "javascriptreact"
	case ".bib":
		return "bibtex"
	default:
		return Language(path)
	}
}

func Supported(language string) bool { return len(languages[language]) > 0 }

func checkExecutable(path, home string) (string, error) {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\x00\r\n:") {
		return "", ErrUnavailable
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil || sandbox.ValidateGrantPath(real, home) != nil {
		return "", ErrUnavailable
	}
	meta, err := os.Stat(real)
	if err != nil || !meta.Mode().IsRegular() || meta.Mode().Perm()&0111 == 0 || meta.Mode().Perm()&0002 != 0 || meta.Size() <= 0 || meta.Size() > maxServerBinaryBytes {
		return "", ErrUnavailable
	}
	return real, nil
}

func installedServer(path, home string) (string, error) {
	real, err := checkExecutable(path, home)
	if err != nil {
		return "", err
	}
	switch filepath.Base(real) {
	case "rustup", "mise", "asdf", "npx", "npm", "pnpm", "uvx", "xcrun":
		return "", ErrUnavailable
	}
	if filepath.Base(path) == "rust-analyzer" && sameProgram(real, filepath.Join(filepath.Dir(real), "rustup")) {
		return "", ErrUnavailable
	}
	if runtime.GOOS == "darwin" && sameProgram(real, "/usr/bin/clang") {
		return "", ErrUnavailable
	}
	return real, nil
}

func sameProgram(path, other string) bool {
	b, err := os.Stat(other)
	if err != nil {
		return false
	}
	a, err := os.Stat(path)
	return err == nil && os.SameFile(a, b)
}

func Register(language, path, home string) (Server, error) {
	name := filepath.Base(path)
	if !slices.Contains(languages[language], name) {
		return Server{}, ErrUnavailable
	}
	real, err := installedServer(path, home)
	if err != nil {
		return Server{}, err
	}
	f, err := os.Open(real)
	if err != nil {
		return Server{}, ErrUnavailable
	}
	digest := sha256.New()
	digest.Write([]byte(strings.Join([]string{language, path, real, ""}, "\x00")))
	_, err = io.Copy(digest, io.LimitReader(f, maxServerBinaryBytes))
	if closeErr := f.Close(); err != nil || closeErr != nil {
		return Server{}, ErrUnavailable
	}
	return Server{Language: language, Name: name, Path: path, Key: hex.EncodeToString(digest.Sum(nil))}, nil
}

func (s Server) Matches(home string) bool {
	fresh, err := Register(s.Language, s.Path, home)
	return err == nil && fresh == s
}

func (s Server) Available(home string) bool {
	_, err := installedServer(s.Path, home)
	return err == nil && filepath.Base(s.Path) == s.Name && slices.Contains(languages[s.Language], s.Name)
}

func searchPaths(home string) []string {
	dirs := filepath.SplitList(os.Getenv("PATH"))
	dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/Library/Developer/CommandLineTools/usr/bin", "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin")
	for _, rel := range []string{".local/bin", ".cargo/bin", "go/bin", ".local/share/mise/installs/go-golang-org-x-tools-gopls/latest/bin", ".local/share/mise/installs/npm-typescript-language-server/latest/node_modules/.bin", ".local/share/mise/installs/node/lts/bin", ".local/share/mise/installs/go/latest/bin"} {
		dirs = append(dirs, filepath.Join(home, rel))
	}
	return dirs
}

func serverPaths(language, home string) []string {
	dirs := searchPaths(home)
	if language != "rust" {
		return dirs
	}
	base := filepath.Join(home, ".rustup", "toolchains")
	entries, err := os.ReadDir(base)
	if err != nil {
		return dirs
	}
	for _, entry := range entries[:min(serverSearchLimit, len(entries))] {
		if entry.IsDir() {
			dirs = append(dirs, filepath.Join(base, entry.Name(), "bin"))
		}
	}
	return dirs
}

func Candidates(language, home string) []Server {
	out := make([]Server, 0)
	seen := map[string]bool{}
	for _, name := range languages[language] {
		for _, dir := range serverPaths(language, home) {
			path := filepath.Join(dir, name)
			real, err := installedServer(path, home)
			if err != nil || seen[real] {
				continue
			}
			seen[real] = true
			out = append(out, Server{Language: language, Path: path, Name: name})
		}
	}
	return out
}
