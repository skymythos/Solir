package plugins

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxViewers          = 24
	maxViewerTitleBytes = 120
	maxViewerExtensions = 64
	maxViewerInputBytes = 128 << 20
	maxViewerColumns    = 256
	maxViewerCells      = 120000
)

var ErrViewer = errors.New("file viewer unavailable")
var ErrViewerContent = errors.New("invalid or oversized viewer output")
var viewerName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
var viewerExtension = regexp.MustCompile(`^\.[a-z0-9][a-z0-9_+-]{0,30}$`)

const viewerLimit = 2 << 20
const viewerExecutionLimit = 6 * time.Second

func viewerContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, viewerExecutionLimit)
}

func newViewerEpoch(manifest PluginManifest) string {
	if len(manifest.Viewers) == 0 {
		return ""
	}
	return rand.Text()
}

func permitsViewerPanel(manifest PluginManifest) bool {
	return slices.Contains(manifest.Capabilities, "workspace_read") || capabilitiesAllowWrite(manifest.Capabilities)
}

func normalizeViewers(list []FileViewer, manifest PluginManifest) ([]FileViewer, error) {
	if len(list) == 0 {
		return nil, nil
	}
	if len(list) > maxViewers || manifest.WorkerEntrypoint == "" || len(manifest.WorkerSHA256) != 64 || !slices.Contains(manifest.Capabilities, "file_viewer") {
		return nil, ErrViewer
	}
	if len(manifest.Panels) > 0 && !permitsViewerPanel(manifest) {
		return nil, ErrViewer
	}
	seen := make(map[string]bool)
	out := make([]FileViewer, 0, len(list))
	for _, v := range list {
		if seen[v.ID] || !validViewer(v) {
			return nil, ErrViewer
		}
		seen[v.ID] = true
		v.Extensions = normalizeStringSet(v.Extensions, true)
		out = append(out, v)
	}
	return out, nil
}

func validViewer(v FileViewer) bool {
	if !viewerName.MatchString(v.ID) || strings.TrimSpace(v.Title) == "" || containsControlChars(v.Title) || len(v.Title) > maxViewerTitleBytes {
		return false
	}
	if !slices.Contains([]string{"text", "json", "csv", "tsv", "table"}, v.Format) || len(v.Extensions) == 0 || len(v.Extensions) > maxViewerExtensions {
		return false
	}
	for _, extension := range v.Extensions {
		if !viewerExtension.MatchString(extension) {
			return false
		}
	}
	return true
}

func viewerKey(rec installedRecord, id string) string {
	if rec.ViewerEpoch == "" {
		return ""
	}
	return auth.ComputeContentSHA256([]byte(strings.Join([]string{rec.Manifest.ID, rec.SourceManifestSHA256, rec.ViewerEpoch, id}, "\x00")))
}

func viewersToPB(viewers []FileViewer, rec installedRecord) []*clefpb.PluginFileViewer {
	out := make([]*clefpb.PluginFileViewer, 0, len(viewers))
	for _, v := range viewers {
		out = append(out, &clefpb.PluginFileViewer{Id: v.ID, Key: viewerKey(rec, v.ID), Title: v.Title, Extensions: slices.Clone(v.Extensions), Format: v.Format})
	}
	return out
}

func (r *Registry) SuggestedViewer(extension, preferred string) string {
	if r == nil {
		return ""
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	var choice, key string
	for id, rec := range r.installed {
		if !rec.Enabled || !rec.SignatureVerified || rec.UpdateGrowsAccess || rec.ViewerEpoch == "" {
			continue
		}
		for _, viewer := range rec.Manifest.Viewers {
			if !slices.Contains(viewer.Extensions, extension) {
				continue
			}
			candidate := viewerKey(rec, viewer.ID)
			if preferred == candidate {
				return preferred
			}
			order := viewer.Title + "\x00" + id + "\x00" + viewer.ID
			if choice == "" || order < choice {
				choice, key = order, candidate
			}
		}
	}
	return key
}

func (r *Registry) findViewer(key, extension string) (string, FileViewer) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for id, rec := range r.installed {
		for _, v := range rec.Manifest.Viewers {
			if viewerKey(rec, v.ID) == key && slices.Contains(v.Extensions, extension) {
				return id, v
			}
		}
	}
	return "", FileViewer{}
}

func (r *Registry) viewerTool(key, ext string) (sandbox.OfflineTool, string, error) {
	var empty sandbox.OfflineTool
	if r == nil || key == "" || !viewerExtension.MatchString(ext) {
		return empty, "", ErrViewer
	}
	id, v := r.findViewer(key, ext)
	rec, err := r.lookupRunnablePlugin(id)
	if err != nil || viewerKey(rec, v.ID) != key || rec.UpdateGrowsAccess {
		return empty, "", ErrViewer
	}
	m := rec.Manifest
	if err := r.ledger.RequireTrusted(id, auth.TrustKindPluginManifest, pluginTrustSubjectPath(id), rec.SourceManifestSHA256, m.Capabilities); err != nil {
		return empty, "", ErrViewer
	}
	binary, err := r.viewerBinary(m)
	if err != nil {
		return empty, "", err
	}
	env := map[string]string{"SOLIR_VIEWER_EXTENSION": ext, "SOLIR_VIEWER_ID": v.ID, "SOLIR_PLUGIN_ID": id, "SOLIR_PLUGIN_VERSION": m.Version}
	return sandbox.OfflineTool{Driver: r.driver, UserHome: r.userHome, Binary: binary, Env: env}, v.Format, nil
}

func (r *Registry) viewerBinary(m PluginManifest) (string, error) {
	if len(m.WorkerSHA256) != 64 || !slices.Contains(m.Capabilities, "file_viewer") {
		return "", ErrViewer
	}
	path := m.WorkerEntrypoint
	if !filepath.IsAbs(path) {
		var ok bool
		path, ok = resolveMaterializedWorker(r.pluginDir(m.ID), path, r.userHome)
		if !ok {
			return "", ErrViewer
		}
	}
	if _, err := validateExecutableFile(path, r.userHome); err != nil {
		return "", ErrViewer
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxViewerInputBytes {
		return "", ErrViewer
	}
	if err := verifyWorkerSHA256(path, m.WorkerSHA256); err != nil {
		return "", ErrViewer
	}
	return path, nil
}

func (r *Registry) HasViewer(key, extension string) bool {
	_, _, err := r.viewerTool(key, extension)
	return err == nil
}

func (r *Registry) ViewFile(ctx context.Context, key, extension string, content []byte) (string, string, error) {
	tool, format, err := r.viewerTool(key, extension)
	if err != nil {
		return "", "", err
	}
	lifetime, cancel := viewerContext(ctx)
	defer cancel()
	proc, err := sandbox.StartOffline(lifetime, tool)
	if err != nil {
		return "", "", err
	}
	defer proc.Close()
	sent := make(chan error, 1)
	go func() {
		_, writeErr := io.Copy(proc.Input, bytes.NewReader(content))
		sent <- errors.Join(writeErr, proc.Input.Close())
	}()
	data, err := io.ReadAll(io.LimitReader(proc.Output, viewerLimit+1))
	if err != nil || len(data) > viewerLimit {
		return "", "", ErrViewerContent
	}
	if writeErr := <-sent; writeErr != nil {
		return "", "", ErrViewerContent
	}
	if err := proc.Wait(); err != nil {
		return "", "", ErrViewerContent
	}
	if !r.HasViewer(key, extension) {
		return "", "", ErrViewer
	}
	return normalizeViewerResult(format, data)
}

func normalizeViewerResult(format string, data []byte) (string, string, error) {
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return "", "", ErrViewerContent
	}
	switch format {
	case "text":
		return format, string(data), nil
	case "json":
		if !json.Valid(data) {
			return "", "", ErrViewerContent
		}
		return format, string(data), nil
	case "table", "csv", "tsv":
		return viewerTable(format, data)
	default:
		return "", "", ErrViewerContent
	}
}

func viewerRows(format string, data []byte) ([][]string, error) {
	var rows [][]string
	if format == "table" {
		if json.Unmarshal(data, &rows) != nil {
			return nil, ErrViewerContent
		}
		return rows, nil
	}
	reader := csv.NewReader(bytes.NewReader(data))
	if format == "tsv" {
		reader.Comma = '\t'
	}
	for {
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			return rows, nil
		}
		if err != nil || len(row) > maxViewerColumns || (len(rows)+1)*len(row) > maxViewerCells {
			return nil, ErrViewerContent
		}
		rows = append(rows, row)
	}
}

func viewerTable(format string, data []byte) (string, string, error) {
	rows, err := viewerRows(format, data)
	if err != nil {
		return "", "", err
	}
	if len(rows) == 0 || len(rows[0]) == 0 || len(rows[0]) > maxViewerColumns || len(rows)*len(rows[0]) > maxViewerCells {
		return "", "", ErrViewerContent
	}
	for _, row := range rows {
		if len(row) != len(rows[0]) {
			return "", "", ErrViewerContent
		}
	}
	raw, err := json.Marshal(rows)
	if err != nil || len(raw) > viewerLimit {
		return "", "", ErrViewerContent
	}
	return "table", string(raw), nil
}
