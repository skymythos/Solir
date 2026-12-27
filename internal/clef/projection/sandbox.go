package projection

import (
	"cmp"
	"maps"
	"math"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func activeProfileID(snap sandbox.PersistedPolicy) string {
	return cmp.Or(strings.TrimSpace(snap.ActiveProfileID), "default")
}

func SandboxSettings(snap sandbox.PersistedPolicy, userHome string) *clefpb.SandboxSettings {
	layout, err := sandbox.NewLayout(snap.RootPath)
	if err != nil {
		layout = nil
	}
	grants := make([]*clefpb.PathGrant, 0, len(snap.PathGrants))
	for _, g := range snap.PathGrants {
		grants = append(grants, &clefpb.PathGrant{
			Path:      g.Path,
			Access:    accessToPB(g.Access),
			Scope:     grantScopeToPB(g.Scope),
			ProjectId: g.ProjectID,
		})
	}
	domains := make([]*clefpb.DomainRule, 0, len(snap.DomainRules))
	for _, d := range snap.DomainRules {
		domains = append(domains, &clefpb.DomainRule{
			Host:      d.Host,
			Scope:     grantScopeToPB(d.Scope),
			ProjectId: d.ProjectID,
		})
	}
	permMode := snap.ComputerUse.PermissionMode
	if permMode == "" {
		permMode = "standard"
	}
	return &clefpb.SandboxSettings{
		RootPath:        snap.RootPath,
		IsCustomRoot:    snap.IsCustomRoot,
		Driver:          clefpb.SandboxDriverKind_SANDBOX_DRIVER_KIND_OS_NATIVE,
		ActiveProfileId: activeProfileID(snap),
		Profiles:        sandboxProfilesToPB(snap, layout),
		PathGrants:      grants,
		DomainRules:     domains,
		DefaultDomains:  append([]string(nil), sandbox.DefaultAllowedDomains...),
		ProtectedPaths:  sandbox.ProtectedPathsForHome(userHome),
		Discovery: &clefpb.DiscoveryAccess{
			AllowPathScan:  snap.Discovery.AllowPathScan,
			AllowAuthCheck: snap.Discovery.AllowAuthCheck,
			GrantedAtUnix:  snap.Discovery.GrantedAtUnix,
		},
		ComputerUse: &clefpb.ComputerUsePolicy{
			Enabled:        snap.ComputerUse.Enabled,
			UpdatedAtUnix:  snap.ComputerUse.UpdatedAtUnix,
			PermissionMode: permMode,
		},
		SandboxAutoAllow:       snap.SandboxAutoAllow,
		AutoSwitchByTool:       cloneBoolMap(snap.AutoSwitchByTool),
		FailoverOrderByTool:    failoverOrdersToPB(snap.FailoverOrderByTool),
		DefaultCooldownSeconds: clampIntToInt32(snap.DefaultCooldownSeconds),
	}
}

func SandboxProfiles(snap sandbox.PersistedPolicy) *clefpb.SandboxProfileListResponse {
	layout, err := sandbox.NewLayout(snap.RootPath)
	if err != nil {
		layout = nil
	}
	return &clefpb.SandboxProfileListResponse{
		ActiveProfileId:        activeProfileID(snap),
		Profiles:               sandboxProfilesToPB(snap, layout),
		AutoSwitchByTool:       cloneBoolMap(snap.AutoSwitchByTool),
		FailoverOrderByTool:    failoverOrdersToPB(snap.FailoverOrderByTool),
		DefaultCooldownSeconds: clampIntToInt32(snap.DefaultCooldownSeconds),
	}
}

func sandboxProfilesToPB(snap sandbox.PersistedPolicy, layout *sandbox.SandboxLayout) []*clefpb.SandboxProfile {
	raw := snap.Profiles
	if len(raw) == 0 {
		raw = []sandbox.ProfileMeta{{
			ID:       activeProfileID(snap),
			Name:     "Default",
			Priority: 0,
		}}
	}
	authTools := sandbox.SupportedAuthTools()
	out := make([]*clefpb.SandboxProfile, 0, len(raw))
	for _, p := range raw {
		out = append(out, buildSandboxProfilePB(p, layout, authTools))
	}
	return out
}

func buildSandboxProfilePB(p sandbox.ProfileMeta, layout *sandbox.SandboxLayout, authTools []string) *clefpb.SandboxProfile {
	homePath := ""
	authMap := make(map[string]bool, len(authTools))
	if layout != nil {
		homePath = layout.ProfileHome(p.ID)
		for _, toolID := range authTools {
			authMap[toolID] = layout.HasProfileAuthFile(p.ID, toolID)
		}
	}
	return &clefpb.SandboxProfile{
		Id:                 p.ID,
		Name:               p.Name,
		HomePath:           homePath,
		Priority:           clampIntToInt32(p.Priority),
		EmailHint:          p.EmailHint,
		CooldownUntilUnix:  p.CooldownUntilUnix,
		CooldownReason:     p.CooldownReason,
		AuthenticatedTools: authMap,
	}
}

func failoverOrdersToPB(src map[string][]string) map[string]*clefpb.ProfileFailoverOrder {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string]*clefpb.ProfileFailoverOrder, len(src))
	for toolID, ids := range src {
		out[toolID] = &clefpb.ProfileFailoverOrder{
			ProfileIds: append([]string(nil), ids...),
		}
	}
	return out
}

func cloneBoolMap(src map[string]bool) map[string]bool {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string]bool, len(src))
	maps.Copy(out, src)
	return out
}

func clampIntToInt32(v int) int32 {
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}

func Tools(res tools.ListResult) *clefpb.ListToolsResponse {
	out := make([]*clefpb.ToolEntry, 0, len(res.Tools))
	for _, entry := range res.Tools {
		methods := make([]*clefpb.InstallMethod, 0, len(entry.InstallMethods))
		for _, m := range entry.InstallMethods {
			methods = append(methods, &clefpb.InstallMethod{
				Kind:      installMethodToPB(m.Kind),
				Label:     m.Label,
				Command:   m.Command,
				Available: m.Available,
			})
		}
		candidates := make([]*clefpb.ToolRuntimeCandidate, 0, len(entry.Candidates))
		for _, c := range entry.Candidates {
			candidates = append(candidates, &clefpb.ToolRuntimeCandidate{
				Source:         toolSourceToPB(c.Source),
				OriginLabel:    c.OriginLabel,
				BinaryPath:     c.BinaryPath,
				Version:        c.Version,
				CapabilityTier: c.CapabilityTier,
				Runnable:       c.Runnable,
			})
		}
		out = append(out, &clefpb.ToolEntry{
			Id:             entry.ID,
			Name:           entry.Name,
			Installed:      entry.Installed,
			Source:         toolSourceToPB(entry.Source),
			BinaryPath:     entry.BinaryPath,
			CustomPath:     entry.CustomPath,
			Version:        entry.Version,
			Authenticated:  entry.Authenticated,
			LoginHint:      entry.LoginHint,
			InstallMethods: methods,
			RuntimeOrigin:  entry.RuntimeOrigin,
			CapabilityTier: entry.CapabilityTier,
			Candidates:     candidates,
		})
	}
	return &clefpb.ListToolsResponse{
		Tools:            out,
		DiscoveryEnabled: res.DiscoveryEnabled,
		MiseDetected:     res.MiseDetected,
	}
}

func accessToPB(m sandbox.AccessMode) clefpb.PathAccessMode {
	if m == sandbox.AccessReadWrite {
		return clefpb.PathAccessMode_PATH_ACCESS_MODE_READ_WRITE
	}
	return clefpb.PathAccessMode_PATH_ACCESS_MODE_READ_ONLY
}

func AccessMode(m clefpb.PathAccessMode) sandbox.AccessMode {
	if m == clefpb.PathAccessMode_PATH_ACCESS_MODE_READ_WRITE {
		return sandbox.AccessReadWrite
	}
	return sandbox.AccessReadOnly
}

func grantScopeToPB(s sandbox.GrantScope) clefpb.GrantScope {
	switch s {
	case sandbox.ScopeOnce:
		return clefpb.GrantScope_GRANT_SCOPE_ONCE
	case sandbox.ScopeProject:
		return clefpb.GrantScope_GRANT_SCOPE_PROJECT
	default:
		return clefpb.GrantScope_GRANT_SCOPE_DENY
	}
}

func GrantScope(s clefpb.GrantScope) sandbox.GrantScope {
	switch s {
	case clefpb.GrantScope_GRANT_SCOPE_ONCE:
		return sandbox.ScopeOnce
	case clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		return sandbox.ScopeProject
	default:
		return sandbox.ScopeDeny
	}
}

func GrantScopeName(s clefpb.GrantScope) string {
	switch s {
	case clefpb.GrantScope_GRANT_SCOPE_ONCE:
		return "once"
	case clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		return "project"
	default:
		return "deny"
	}
}

func toolSourceToPB(src tools.ToolSource) clefpb.ToolSource {
	switch src {
	case tools.SourceSandbox:
		return clefpb.ToolSource_TOOL_SOURCE_SANDBOX
	case tools.SourceHost:
		return clefpb.ToolSource_TOOL_SOURCE_HOST
	case tools.SourceCustomPath:
		return clefpb.ToolSource_TOOL_SOURCE_CUSTOM_PATH
	case tools.SourceDesktopApp:
		return clefpb.ToolSource_TOOL_SOURCE_DESKTOP_APP
	case tools.SourceDesktopBridge:
		return clefpb.ToolSource_TOOL_SOURCE_DESKTOP_BRIDGE
	default:
		return clefpb.ToolSource_TOOL_SOURCE_NONE
	}
}

func installMethodToPB(k tools.InstallMethodKind) clefpb.InstallMethodKind {
	switch k {
	case tools.MethodOfficialBinary:
		return clefpb.InstallMethodKind_INSTALL_METHOD_KIND_OFFICIAL_BINARY
	case tools.MethodMise:
		return clefpb.InstallMethodKind_INSTALL_METHOD_KIND_MISE
	case tools.MethodHomebrew:
		return clefpb.InstallMethodKind_INSTALL_METHOD_KIND_HOMEBREW
	case tools.MethodNPM:
		return clefpb.InstallMethodKind_INSTALL_METHOD_KIND_NPM
	case tools.MethodCargo:
		return clefpb.InstallMethodKind_INSTALL_METHOD_KIND_CARGO
	default:
		return clefpb.InstallMethodKind_INSTALL_METHOD_KIND_UNSPECIFIED
	}
}

func InstallMethod(k clefpb.InstallMethodKind) tools.InstallMethodKind {
	switch k {
	case clefpb.InstallMethodKind_INSTALL_METHOD_KIND_OFFICIAL_BINARY:
		return tools.MethodOfficialBinary
	case clefpb.InstallMethodKind_INSTALL_METHOD_KIND_MISE:
		return tools.MethodMise
	case clefpb.InstallMethodKind_INSTALL_METHOD_KIND_HOMEBREW:
		return tools.MethodHomebrew
	case clefpb.InstallMethodKind_INSTALL_METHOD_KIND_NPM:
		return tools.MethodNPM
	case clefpb.InstallMethodKind_INSTALL_METHOD_KIND_CARGO:
		return tools.MethodCargo
	default:
		return ""
	}
}

func ptyProfileToPB(p sandbox.PtyProfile) clefpb.PtyProfile {
	switch p {
	case sandbox.PtyProfileHostShell:
		return clefpb.PtyProfile_PTY_PROFILE_HOST_SHELL
	case sandbox.PtyProfileSandboxed:
		return clefpb.PtyProfile_PTY_PROFILE_SANDBOXED
	default:
		return clefpb.PtyProfile_PTY_PROFILE_UNSPECIFIED
	}
}

func PTYProfile(p clefpb.PtyProfile) sandbox.PtyProfile {
	if p == clefpb.PtyProfile_PTY_PROFILE_HOST_SHELL {
		return sandbox.PtyProfileHostShell
	}
	return sandbox.PtyProfileSandboxed
}

func PTYSession(info sandbox.PtySessionInfo) *clefpb.PtySessionInfo {
	return &clefpb.PtySessionInfo{
		SessionId:         info.SessionID,
		ProjectId:         info.ProjectID,
		Cwd:               info.Cwd,
		Profile:           ptyProfileToPB(info.Profile),
		Cols:              uint32(info.Cols),
		Rows:              uint32(info.Rows),
		Running:           info.Running,
		SandboxAutoAllow:  info.SandboxAutoAllow,
		OwnerSessionId:    info.Source.OwnerID,
		ReplacesSessionId: info.Source.Replaces,
		SourceKey:         info.Source.Key,
		HasInput:          info.HasInput,
		CreatedAtMs:       info.CreatedAtMs,
	}
}
