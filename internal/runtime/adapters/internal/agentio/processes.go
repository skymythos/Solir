package agentio

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

const (
	ProcessPageSize  = 64
	ProcessPageLimit = 8
)

type BackgroundProcess struct {
	ItemID    string   `json:"itemId"`
	ProcessID string   `json:"processId"`
	Command   string   `json:"command"`
	Cwd       string   `json:"cwd"`
	PID       *int64   `json:"osPid"`
	CPU       *float64 `json:"cpuPercent"`
	MemoryKB  *int64   `json:"rssKb"`
}

type ProcessSnapshot struct {
	Processes []BackgroundProcess
	Revision  string
	Available bool
}

type ProcessAction struct {
	ToolID    string
	SessionID string
	Action    string
	ProcessID string
	Revision  string
}

var errInvalidProcessPage = errors.New("invalid process page")

func DecodeProcessPage(raw json.RawMessage, seen map[string]bool) ([]BackgroundProcess, string, error) {
	var page struct {
		Data       []BackgroundProcess
		NextCursor string
	}
	if json.Unmarshal(raw, &page) != nil || page.Data == nil || len(page.Data) > ProcessPageSize {
		return nil, "", errInvalidProcessPage
	}
	for _, p := range page.Data {
		if p.ProcessID == "" || p.ItemID == "" || seen[p.ProcessID] {
			return nil, "", errInvalidProcessPage
		}
		seen[p.ProcessID] = true
	}
	return page.Data, page.NextCursor, nil
}

func BuildProcessSnapshot(thread string, generation uint64, rows []BackgroundProcess) ProcessSnapshot {
	slices.SortFunc(rows, func(a, b BackgroundProcess) int { return strings.Compare(a.ProcessID, b.ProcessID) })
	identity := fmt.Appendf(nil, "%q/%d", thread, generation)
	for _, p := range rows {
		var pid int64
		if p.PID != nil {
			pid = *p.PID
		}
		identity = fmt.Appendf(identity, "%q/%d", []string{p.ProcessID, p.ItemID, p.Command, p.Cwd}, pid)
	}
	hash := sha256.Sum256(identity)
	return ProcessSnapshot{Available: true, Processes: rows, Revision: hex.EncodeToString(hash[:])}
}

func ParseCodexIDField(raw json.RawMessage, nestedKey, flatKey string) string {
	var top map[string]json.RawMessage
	if json.Unmarshal(raw, &top) != nil {
		return ""
	}
	if nestedRaw, ok := top[nestedKey]; ok {
		var nested struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(nestedRaw, &nested) == nil && nested.ID != "" {
			return nested.ID
		}
	}
	var flat string
	if flatRaw, ok := top[flatKey]; ok && json.Unmarshal(flatRaw, &flat) == nil {
		return strings.TrimSpace(flat)
	}
	return ""
}
