package connector

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const maxImportManifestBytes = 32 << 20

type ImportStagingReceipt struct {
	StagingID  string   `json:"stagingId"`
	DeviceName string   `json:"deviceName"`
	ItemCount  int      `json:"itemCount"`
	CreatedAt  string   `json:"createdAt"`
	ExpiresAt  string   `json:"expiresAt"`
	ConfirmURL string   `json:"confirmUrl"`
	Warnings   []string `json:"warnings,omitempty"`
}

func BuildImportManifestJSON(bundle *MaterialScanBundle, selectedIDs []string) ([]byte, int, []string, error) {
	if bundle == nil {
		return nil, 0, nil, errors.New("material scan bundle is nil")
	}
	selectedSet := make(map[string]bool, len(selectedIDs))
	for _, id := range selectedIDs {
		if clean := strings.TrimSpace(id); clean != "" {
			selectedSet[clean] = true
		}
	}
	items := make([]ImportItemWire, 0, len(bundle.Items))
	for _, cand := range bundle.Items {
		if len(selectedSet) > 0 {
			if !selectedSet[cand.Wire.ID] {
				continue
			}
		} else if !cand.SelectedByDefault {
			continue
		}
		items = append(items, cand.Wire)
		if len(items) >= maxMaterialItems {
			break
		}
	}
	if len(items) == 0 {
		return nil, 0, nil, errors.New("no material items selected")
	}
	manifest := ImportManifestWire{
		SchemaVersion: 1,
		Items:         items,
		Warnings:      bundle.Warnings,
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		return nil, 0, nil, err
	}
	if len(raw) > maxImportManifestBytes {
		return nil, 0, nil, errors.New("manifest exceeds 32 MiB limit")
	}
	return raw, len(items), bundle.Warnings, nil
}

func BuildStoredManifestZip(manifestJSON []byte) ([]byte, error) {
	if len(manifestJSON) == 0 {
		return nil, errors.New("manifest JSON is empty")
	}
	if len(manifestJSON) > maxImportManifestBytes {
		return nil, errors.New("manifest exceeds 32 MiB limit")
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	hdr := &zip.FileHeader{
		Name:   "manifest.json",
		Method: zip.Store,
	}
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(manifestJSON); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func resolveZipExportTarget(solirHome, userHome, destPath string) (string, error) {
	target := strings.TrimSpace(destPath)
	if target == "" {
		exportsDir := filepath.Join(solirHome, "exports")
		if err := os.MkdirAll(exportsDir, 0o700); err != nil {
			return "", err
		}
		return filepath.Join(exportsDir, fmt.Sprintf("skymythos-materials-%d.zip", time.Now().UTC().Unix())), nil
	}
	clean := filepath.Clean(target)
	if !filepath.IsAbs(clean) {
		return "", errors.New("destination_path must be absolute")
	}
	if err := sandbox.ValidateGrantPath(clean, userHome); err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(clean), 0o700); err != nil {
		return "", err
	}
	return clean, nil
}

func WriteMaterialsZip(solirHome, userHome, destPath string, zipBytes []byte) (string, error) {
	if len(zipBytes) == 0 {
		return "", errors.New("zip payload is empty")
	}
	target, err := resolveZipExportTarget(solirHome, userHome, destPath)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(target, zipBytes, 0o600); err != nil {
		return "", err
	}
	return target, nil
}

func (m *Manager) PushImportStaging(
	ctx context.Context,
	clusterID string,
	manifestJSON []byte,
	warnings []string,
) (ImportStagingReceipt, error) {
	prof, token, err := m.resolveClusterHTTPTarget(clusterID)
	if err != nil {
		return ImportStagingReceipt{}, err
	}
	if prof.State == StateDisabledWorkstation {
		return ImportStagingReceipt{}, errors.New("cluster is in workstation mode; export scrubbed .zip instead")
	}
	reqBody, err := json.Marshal(struct {
		DeviceName string          `json:"deviceName"`
		Manifest   json.RawMessage `json:"manifest"`
	}{
		DeviceName: prof.DeviceName,
		Manifest:   json.RawMessage(manifestJSON),
	})
	if err != nil {
		return ImportStagingReceipt{}, err
	}
	endpoint := strings.TrimRight(prof.EndpointURL, "/")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/api/v1/skybot/local-connector/device/import-staging", bytes.NewReader(reqBody))
	if err != nil {
		return ImportStagingReceipt{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return ImportStagingReceipt{}, err
	}
	defer func() {
		if cErr := resp.Body.Close(); cErr != nil {
			_ = cErr
		}
	}()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return ImportStagingReceipt{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ImportStagingReceipt{}, fmt.Errorf("staging push failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	receipt := parseStagingReceipt(body, endpoint, prof.DeviceName, warnings)
	return receipt, nil
}

func (m *Manager) resolveClusterHTTPTarget(clusterID string) (ClusterProfile, string, error) {
	m.mu.RLock()
	id := strings.TrimSpace(clusterID)
	if id == "" {
		id = m.activeClusterID
	}
	prof, ok := m.profiles[id]
	m.mu.RUnlock()
	if !ok || !prof.Paired {
		return ClusterProfile{}, "", ErrNotPaired
	}
	if m.cfg.GetSecret == nil {
		return ClusterProfile{}, "", errors.New("cluster credential unavailable")
	}
	token, ok := m.cfg.GetSecret(ClusterSecretKey(id))
	if !ok || strings.TrimSpace(token) == "" {
		return ClusterProfile{}, "", errors.New("cluster credential missing")
	}
	return prof, strings.TrimSpace(token), nil
}

func parseStagingReceipt(body []byte, endpoint, fallbackDevice string, warnings []string) ImportStagingReceipt {
	type payload struct {
		StagingID  string `json:"stagingId"`
		DeviceName string `json:"deviceName"`
		ItemCount  int    `json:"itemCount"`
		CreatedAt  string `json:"createdAt"`
		ExpiresAt  string `json:"expiresAt"`
	}
	var env struct {
		Data payload `json:"data"`
	}
	p := payload{}
	if err := json.Unmarshal(body, &env); err == nil && env.Data.StagingID != "" {
		p = env.Data
	} else if err := json.Unmarshal(body, &p); err != nil {
		return ImportStagingReceipt{
			DeviceName: fallbackDevice,
			ConfirmURL: endpoint + "/my-ai/import?staged=latest",
			Warnings:   warnings,
		}
	}
	if strings.TrimSpace(p.DeviceName) == "" {
		p.DeviceName = fallbackDevice
	}
	return ImportStagingReceipt{
		StagingID:  p.StagingID,
		DeviceName: p.DeviceName,
		ItemCount:  p.ItemCount,
		CreatedAt:  p.CreatedAt,
		ExpiresAt:  p.ExpiresAt,
		ConfirmURL: endpoint + "/my-ai/import?staged=latest",
		Warnings:   warnings,
	}
}
