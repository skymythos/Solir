package hooks

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	DefaultTimeout         = 10 * time.Second
	MaxTimeout             = 60 * time.Second
	DefaultMaxOutputBytes  = 64 * 1024
	BlockedUntrustedStderr = "hook blocked: trust approval required"
	ManagedSourcePath      = "managed:solir"
)

type HookDefinition struct {
	ID            string
	Name          string
	Event         clefpb.HookEventKind
	Command       string
	Args          []string
	Matcher       string
	SourcePath    string
	ContentSHA256 string
	Managed       bool
	Enabled       bool
	TimeoutMs     int32
	ProjectID     string
}

type EngineConfig struct {
	SolirHome      string
	Ledger         *auth.TrustLedger
	Driver         sandbox.Driver
	Layout         *sandbox.SandboxLayout
	UserHome       string
	ManagedHooks   []HookDefinition
	DefaultTimeout time.Duration
	MaxTimeout     time.Duration
	MaxOutputBytes int
}

var allHookEvents = []clefpb.HookEventKind{
	clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST,
	clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST,
	clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
	clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
	clefpb.HookEventKind_HOOK_EVENT_KIND_POST_TOOL_USE,
	clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT,
	clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT,
	clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START,
	clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_END,
	clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT,
	clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START,
	clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP,
	clefpb.HookEventKind_HOOK_EVENT_KIND_STOP,
	clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT,
}

var hookEventKindToName = map[clefpb.HookEventKind]string{
	clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST:  "preModelRequest",
	clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST: "postModelRequest",
	clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE:       "preToolUse",
	clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST: "permissionRequest",
	clefpb.HookEventKind_HOOK_EVENT_KIND_POST_TOOL_USE:      "postToolUse",
	clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT:        "preCompact",
	clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT:       "postCompact",
	clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START:      "sessionStart",
	clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_END:        "sessionEnd",
	clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT: "userPromptSubmit",
	clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START:     "subagentStart",
	clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP:      "subagentStop",
	clefpb.HookEventKind_HOOK_EVENT_KIND_STOP:               "stop",
	clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT:          "interrupt",
}

var normalizedHookEventLookup = buildNormalizedHookEventLookup()

func buildNormalizedHookEventLookup() map[string]clefpb.HookEventKind {
	lookup := make(map[string]clefpb.HookEventKind, len(hookEventKindToName))
	for kind, name := range hookEventKindToName {
		lookup[normalizeEventToken(name)] = kind
	}
	return lookup
}

func normalizeEventToken(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if r == '_' || r == '-' || r == ' ' || r == '\t' {
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimPrefix(b.String(), "hookeventkind")
}

func AllHookEvents() []clefpb.HookEventKind {
	return slices.Clone(allHookEvents)
}

func HookEventKindName(kind clefpb.HookEventKind) string {
	return hookEventKindToName[kind]
}

func ParseHookEventName(name string) (clefpb.HookEventKind, bool) {
	token := normalizeEventToken(name)
	if token == "" {
		return clefpb.HookEventKind_HOOK_EVENT_KIND_UNSPECIFIED, false
	}
	kind, ok := normalizedHookEventLookup[token]
	if !ok {
		return clefpb.HookEventKind_HOOK_EVENT_KIND_UNSPECIFIED, false
	}
	return kind, true
}

func ComputeHookContentSHA256(event clefpb.HookEventKind, command string, args []string, matcher string) string {
	canonical := fmt.Sprintf(
		"%s|%s|%s|%s",
		HookEventKindName(event),
		strings.TrimSpace(command),
		strings.Join(args, "\x00"),
		strings.TrimSpace(matcher),
	)
	return auth.ComputeContentSHA256([]byte(canonical))
}

func NewManagedHook(
	id, name string,
	event clefpb.HookEventKind,
	command string,
	args []string,
	matcher string,
	timeoutMs int32,
) HookDefinition {
	cleanID := strings.TrimSpace(id)
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		cleanName = cleanID
	}
	cleanCmd := strings.TrimSpace(command)
	cleanMatcher := strings.TrimSpace(matcher)
	clonedArgs := slices.Clone(args)
	return HookDefinition{
		ID:            cleanID,
		Name:          cleanName,
		Event:         event,
		Command:       cleanCmd,
		Args:          clonedArgs,
		Matcher:       cleanMatcher,
		SourcePath:    ManagedSourcePath,
		ContentSHA256: ComputeHookContentSHA256(event, cleanCmd, clonedArgs, cleanMatcher),
		Managed:       true,
		Enabled:       true,
		TimeoutMs:     timeoutMs,
	}
}

func cloneHookDefinition(def HookDefinition) HookDefinition {
	def.Args = slices.Clone(def.Args)
	return def
}

func toProtoHookEntry(def HookDefinition, status clefpb.HookTrustStatus) *clefpb.HookEntry {
	return &clefpb.HookEntry{
		Id:            def.ID,
		Name:          def.Name,
		Event:         def.Event,
		Command:       def.Command,
		Args:          slices.Clone(def.Args),
		Matcher:       def.Matcher,
		SourcePath:    def.SourcePath,
		ContentSha256: def.ContentSHA256,
		TrustStatus:   status,
		Enabled:       def.Enabled,
		TimeoutMs:     def.TimeoutMs,
		ProjectId:     def.ProjectID,
	}
}
