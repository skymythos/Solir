package a2ui

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const maxFenceIndent = 3

const (
	protocolVersion = "1.0"
	BasicCatalogID  = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
	SkillName       = "a2ui"

	maxContextBytes = 16 * 1024
	maxComponents   = 200
	maxMessages     = 64
)

var basicComponents = map[string]bool{
	"Column":        true,
	"Row":           true,
	"List":          true,
	"Card":          true,
	"Tabs":          true,
	"Modal":         true,
	"Divider":       true,
	"Text":          true,
	"Image":         true,
	"Icon":          true,
	"Video":         true,
	"AudioPlayer":   true,
	"Button":        true,
	"TextField":     true,
	"CheckBox":      true,
	"ChoicePicker":  true,
	"Slider":        true,
	"DateTimeInput": true,
}

type Action struct {
	SessionID         string
	BlockID           string
	SurfaceID         string
	SourceComponentID string
	ActionName        string
	ContextJSON       string
}

type Surface struct {
	SurfaceID       string
	CatalogID       string
	ProtocolVersion string
	NDJSON          string
}

type Output struct {
	Prose    string
	Surfaces []Surface
}

func ParseAction(raw []byte) (Action, error) {
	var in clefpb.SessionA2UiActionRequest
	if err := proto.Unmarshal(raw, &in); err != nil {
		return Action{}, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	blockID := strings.TrimSpace(in.GetBlockId())
	surfaceID := strings.TrimSpace(in.GetSurfaceId())
	sourceID := strings.TrimSpace(in.GetSourceComponentId())
	actionName := strings.TrimSpace(in.GetActionName())
	if sid == "" || blockID == "" || surfaceID == "" || sourceID == "" || actionName == "" {
		return Action{}, errors.New("session_id, block_id, surface_id, source_component_id, and action_name are required")
	}
	contextJSON, err := normalizeContext(in.GetContextJson())
	if err != nil {
		return Action{}, err
	}
	return Action{
		SessionID:         sid,
		BlockID:           blockID,
		SurfaceID:         surfaceID,
		SourceComponentID: sourceID,
		ActionName:        actionName,
		ContextJSON:       contextJSON,
	}, nil
}

func normalizeContext(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "{}", nil
	}
	if len(trimmed) > maxContextBytes {
		return "", fmt.Errorf("context_json exceeds %d bytes", maxContextBytes)
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil || obj == nil {
		return "", errors.New("context_json must be a JSON object")
	}
	compact, err := json.Marshal(obj)
	if err != nil {
		return "", err
	}
	return string(compact), nil
}

func ParseSurface(raw string) (Surface, error) {
	rawMsgs, err := splitMessages(raw)
	if err != nil {
		return Surface{}, err
	}
	if len(rawMsgs) == 0 {
		return Surface{}, errors.New("empty A2UI payload")
	}
	if len(rawMsgs) > maxMessages {
		return Surface{}, fmt.Errorf("A2UI payload exceeds %d messages", maxMessages)
	}

	var surfaceID, catalogID string
	hasCreate := false
	componentCount := 0
	lines := make([]string, 0, len(rawMsgs))

	for idx, item := range rawMsgs {
		info, count, err := validateMessage(item, surfaceID)
		if err != nil {
			return Surface{}, fmt.Errorf("message %d: %w", idx, err)
		}
		if surfaceID == "" {
			surfaceID = info.surfaceID
		}
		if info.hasCreate {
			hasCreate = true
			catalogID = info.catalogID
		}
		componentCount += count
		if componentCount > maxComponents {
			return Surface{}, fmt.Errorf("A2UI surface exceeds %d components", maxComponents)
		}
		canonical, err := json.Marshal(item)
		if err != nil {
			return Surface{}, err
		}
		lines = append(lines, string(canonical))
	}
	if !hasCreate {
		return Surface{}, errors.New("A2UI block must include createSurface")
	}
	if catalogID == "" {
		catalogID = BasicCatalogID
	}
	return Surface{
		SurfaceID:       surfaceID,
		CatalogID:       catalogID,
		ProtocolVersion: protocolVersion,
		NDJSON:          strings.Join(lines, "\n"),
	}, nil
}

func splitMessages(raw string) ([]map[string]any, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("empty A2UI payload")
	}
	if strings.HasPrefix(trimmed, "[") {
		var list []map[string]any
		if err := json.Unmarshal([]byte(trimmed), &list); err != nil {
			return nil, fmt.Errorf("invalid A2UI message array: %w", err)
		}
		return list, nil
	}
	lines := strings.Split(trimmed, "\n")
	out := make([]map[string]any, 0, len(lines))
	for _, line := range lines {
		clean := strings.TrimSpace(line)
		if clean == "" {
			continue
		}
		var obj map[string]any
		if err := json.Unmarshal([]byte(clean), &obj); err != nil || obj == nil {
			return nil, fmt.Errorf("invalid A2UI NDJSON line: %w", err)
		}
		out = append(out, obj)
	}
	return out, nil
}

type messageInfo struct {
	surfaceID string
	catalogID string
	hasCreate bool
}

func validateMessage(msg map[string]any, expectedSurface string) (messageInfo, int, error) {
	ver, _ := msg["version"].(string)
	if ver != protocolVersion {
		return messageInfo{}, 0, fmt.Errorf("unsupported version %q", ver)
	}
	opKey, body, err := extractOperation(msg)
	if err != nil {
		return messageInfo{}, 0, err
	}
	sid, _ := body["surfaceId"].(string)
	sid = strings.TrimSpace(sid)
	if sid == "" {
		return messageInfo{}, 0, errors.New("surfaceId is required")
	}
	if expectedSurface != "" && sid != expectedSurface {
		return messageInfo{}, 0, fmt.Errorf("mismatched surfaceId %q", sid)
	}
	return validateOperation(opKey, sid, body)
}

func extractOperation(msg map[string]any) (string, map[string]any, error) {
	opKeys := []string{"createSurface", "updateComponents", "updateDataModel", "deleteSurface"}
	foundKey := ""
	var foundBody map[string]any
	for _, k := range opKeys {
		rawVal, exists := msg[k]
		if !exists {
			continue
		}
		if foundKey != "" {
			return "", nil, errors.New("message must contain exactly one operation")
		}
		body, ok := rawVal.(map[string]any)
		if !ok || body == nil {
			return "", nil, fmt.Errorf("%s must be a JSON object", k)
		}
		foundKey = k
		foundBody = body
	}
	if foundBody == nil {
		return "", nil, errors.New("unknown A2UI message operation")
	}
	return foundKey, foundBody, nil
}

func validateOperation(opKey, sid string, body map[string]any) (messageInfo, int, error) {
	info := messageInfo{surfaceID: sid}
	if opKey == "createSurface" {
		info.hasCreate = true
		cat, _ := body["catalogId"].(string)
		cat = strings.TrimSpace(cat)
		if cat == "" {
			cat = BasicCatalogID
			body["catalogId"] = cat
		}
		if cat != BasicCatalogID {
			return messageInfo{}, 0, fmt.Errorf("unsupported catalogId %q", cat)
		}
		info.catalogID = cat
		count, err := validateOptionalComponents(body["components"], false)
		return info, count, err
	}
	if opKey == "updateComponents" {
		count, err := validateOptionalComponents(body["components"], true)
		return info, count, err
	}
	return info, 0, nil
}

func validateOptionalComponents(raw any, required bool) (int, error) {
	if raw == nil {
		if required {
			return 0, errors.New("components list is required")
		}
		return 0, nil
	}
	items, ok := raw.([]any)
	if !ok || len(items) == 0 {
		return 0, errors.New("components must be a non-empty array")
	}
	for _, entry := range items {
		if err := validateComponent(entry); err != nil {
			return 0, err
		}
	}
	return len(items), nil
}

func validateComponent(entry any) error {
	node, ok := entry.(map[string]any)
	if !ok || node == nil {
		return errors.New("component entry must be an object")
	}
	id, _ := node["id"].(string)
	if strings.TrimSpace(id) == "" {
		return errors.New("component id is required")
	}
	compType, _ := node["component"].(string)
	if !basicComponents[compType] {
		return fmt.Errorf("unsupported A2UI component %q", compType)
	}
	if compType == "TextField" {
		variant, _ := node["variant"].(string)
		if strings.EqualFold(strings.TrimSpace(variant), "obscured") {
			return errors.New("TextField variant obscured is forbidden in A2UI")
		}
	}
	return nil
}

func isFenceOpen(line string) bool {
	trimmed := strings.TrimLeft(line, " ")
	if len(line)-len(trimmed) > maxFenceIndent || !strings.HasPrefix(trimmed, "```") {
		return false
	}
	tag := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(trimmed, "```")))
	return tag == "a2ui" || tag == "a2ui-jsonl"
}

func isFenceClose(line string) bool {
	trimmed := strings.TrimSpace(line)
	return trimmed == "```"
}

func Extract(raw string) Output {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	var proseLines []string
	var surfaces []Surface
	var blockLines []string
	var fenceRaw []string
	inFence := false

	for _, line := range lines {
		if !inFence {
			if isFenceOpen(line) {
				inFence = true
				blockLines = nil
				fenceRaw = []string{line}
				continue
			}
			proseLines = append(proseLines, line)
			continue
		}
		fenceRaw = append(fenceRaw, line)
		if isFenceClose(line) {
			inFence = false
			parsed, err := ParseSurface(strings.Join(blockLines, "\n"))
			if err != nil {
				proseLines = append(proseLines, fenceRaw...)
				continue
			}
			surfaces = append(surfaces, parsed)
			continue
		}
		blockLines = append(blockLines, line)
	}
	if inFence {
		proseLines = append(proseLines, fenceRaw...)
	}
	return Output{
		Prose:    collapseExcessiveBlankLines(strings.Join(proseLines, "\n")),
		Surfaces: surfaces,
	}
}

func collapseExcessiveBlankLines(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return ""
	}
	for strings.Contains(trimmed, "\n\n\n") {
		trimmed = strings.ReplaceAll(trimmed, "\n\n\n", "\n\n")
	}
	return trimmed
}

func SkillPrompt() string {
	return strings.Join([]string{
		"Solir A2UI v1.0 Interactive Surface Output:",
		"When structured controls, forms, multi-option clarifications, or interactive summaries help the user, emit a fenced ```a2ui NDJSON block (one compact JSON object per line, no trailing commas).",
		"Schema rules:",
		"1) Every line MUST include \"version\":\"1.0\" and one operation: createSurface, updateComponents, updateDataModel, or deleteSurface.",
		"2) Start with createSurface using a unique surfaceId, catalogId \"" + BasicCatalogID + "\", inline components array, and initial dataModel object.",
		"3) Components are flat objects with \"id\" and \"component\"; the root component MUST have \"id\":\"root\".",
		"4) Allowed basic components: Column, Row, List, Card, Tabs, Modal, Divider, Text, Image, Icon, Video, AudioPlayer, Button, TextField, CheckBox, ChoicePicker, Slider, DateTimeInput.",
		"5) Bind inputs via {\"@path\":\"/field\"} and trigger callbacks via Button action {\"event\":{\"name\":\"submit_form\",\"context\":{\"field\":{\"@path\":\"/field\"}}}}.",
		"6) Security rule: NEVER request API keys, passwords, tokens, or secrets in A2UI, and NEVER use TextField variant \"obscured\".",
	}, "\n")
}
