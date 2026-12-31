package models

import (
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func Skills(userHome string, grant sandbox.DiscoveryGrant) []*clefpb.SkillInfo {
	if !grant.AllowsPathScan() || userHome == "" {
		return nil
	}
	skills := localenv.ScanSkills(userHome, grant)
	out := make([]*clefpb.SkillInfo, 0, len(skills))
	for _, sk := range skills {
		out = append(out, &clefpb.SkillInfo{
			Id:             sk.ID,
			Name:           sk.Name,
			ShortCode:      sk.Short,
			Dirs:           sk.Dirs,
			Source:         sk.Source,
			Installed:      sk.Installed,
			Enabled:        sk.Enabled,
			CliSync:        sk.CLISync,
			Trigger:        sk.Trigger,
			Rules:          sk.Rules,
			BoundEmployees: sk.BoundEmployees,
			Desc:           sk.Desc,
		})
	}
	return out
}

func MCPs(userHome string, grant sandbox.DiscoveryGrant) []*clefpb.McpServerInfo {
	if !grant.Valid() || userHome == "" {
		return nil
	}
	mcps := localenv.ScanMCPServers(userHome, grant)
	out := make([]*clefpb.McpServerInfo, 0, len(mcps))
	for _, m := range mcps {
		out = append(out, &clefpb.McpServerInfo{
			Id:         m.ID,
			Name:       m.Name,
			SourceType: m.SourceType,
			Command:    m.Command,
			Args:       m.Args,
			Url:        m.URL,
			Enabled:    m.Enabled,
			Source:     m.Source,
		})
	}
	return out
}
