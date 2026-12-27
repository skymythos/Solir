package plugins

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
)

func (m *RuntimeManager) activeIMRuntime(pluginID string) (IMDeliveryRuntime, error) {
	if m == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	cleanID := strings.TrimSpace(pluginID)
	if cleanID == "" {
		return nil, errors.New("plugin_id is required")
	}
	m.mu.RLock()
	rt := m.runtimes[cleanID]
	running := m.running[cleanID]
	m.mu.RUnlock()
	if rt == nil || !running {
		return nil, fmt.Errorf("plugin %q is not running", cleanID)
	}
	imRT, ok := rt.(IMDeliveryRuntime)
	if !ok {
		return nil, fmt.Errorf("plugin %q does not implement IM delivery", cleanID)
	}
	return imRT, nil
}

func (m *RuntimeManager) DeliverIMReply(ctx context.Context, pluginID string, target IMDeliveryTarget, text string) (string, error) {
	imRT, err := m.activeIMRuntime(pluginID)
	if err != nil {
		return "", err
	}
	return imRT.DeliverReply(ctx, target, text)
}

func (m *RuntimeManager) PluginAllowsNonRedlineApproval(pluginID string) bool {
	if m == nil || m.reg == nil {
		return false
	}
	cfg, installed, enabled := m.reg.ConfigSnapshot(strings.TrimSpace(pluginID))
	if !installed || !enabled {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(cfg["allow_non_redline_approval"]), "true")
}

func (m *RuntimeManager) NotifyApprovalToIMPlugins(
	ctx context.Context,
	notice IMApprovalNotice,
	canInteractive bool,
) error {
	if m == nil || m.reg == nil {
		return nil
	}
	m.mu.RLock()
	ids := make([]string, 0, len(m.running))
	for id, isRunning := range m.running {
		if isRunning {
			ids = append(ids, id)
		}
	}
	m.mu.RUnlock()
	slices.Sort(ids)

	var firstErr error
	for _, id := range ids {
		if err := m.notifyOneIMPlugin(ctx, id, notice, canInteractive); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (m *RuntimeManager) notifyOneIMPlugin(
	ctx context.Context,
	pluginID string,
	notice IMApprovalNotice,
	canInteractive bool,
) error {
	cfg, installed, enabled := m.reg.ConfigSnapshot(pluginID)
	chatID := strings.TrimSpace(cfg["default_chat_id"])
	if !installed || !enabled || chatID == "" {
		return nil
	}
	imRT, err := m.activeIMRuntime(pluginID)
	if err != nil {
		return nil
	}
	perPluginNotice := notice
	perPluginNotice.AllowInteractiveDecision = canInteractive && strings.EqualFold(strings.TrimSpace(cfg["allow_non_redline_approval"]), "true")
	_, err = imRT.DeliverApprovalNotice(ctx, IMDeliveryTarget{ChatID: chatID}, perPluginNotice)
	return err
}
