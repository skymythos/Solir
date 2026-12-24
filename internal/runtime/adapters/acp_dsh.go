package adapters

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
)

func validateDSHLaunch(p *parsedTurnRequest) error {
	if len(p.extraArgs) == 0 && p.env["SOLIR_MAAS_API_KEY"] == "" {
		return nil
	}
	run := p.env["SOLIR_EPHEMERAL_RUN_DIR"]
	if !filepath.IsAbs(run) || !filepath.IsAbs(p.env["DSH_HOME"]) || p.env["SOLIR_MAAS_API_KEY"] == "" {
		return errors.New("missing isolated DeepSeek Harness route")
	}
	if !slices.Equal(p.extraArgs, []string{"--patch", filepath.Join(run, "maas-patch.yml")}) {
		return errors.New("invalid DeepSeek Harness configuration")
	}
	return nil
}

func dshRoute(raw string) (string, string) {
	var pair []string
	if json.Unmarshal([]byte(raw), &pair) != nil || len(pair) != 2 {
		return "", ""
	}
	return publicOption(pair[0]), publicOption(pair[1])
}

func (m *acpSessionMeta) hasDSHRoute() bool {
	return m.dshProvider != "" && m.currentModel != "" && m.configOptionsByID["model"].CurrentValue == m.currentModel
}

func (m *acpSessionMeta) dshModelOption(opt acpConfigOption) acpConfigOption {
	provider, model := dshRoute(opt.CurrentValue)
	if m.dshProvider == "" {
		m.dshProvider = provider
	}
	if provider == "" || model == "" || provider != m.dshProvider {
		opt.CurrentValue, opt.Options = "", nil
		return opt
	}
	choices := make([]acpConfigOptionValue, 0, len(opt.Options))
	for _, item := range opt.Options {
		route, id := dshRoute(item.Value)
		if id == "" || route != provider {
			continue
		}
		item.wireValue, item.Value = item.Value, id
		choices = append(choices, item)
	}
	opt.CurrentValue, opt.Options = model, choices
	return opt
}
