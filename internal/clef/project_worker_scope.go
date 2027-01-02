package clef

import (
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func (g *Gateway) bindProjectWorkerScope(
	sendReq *clefpb.SendPromptRequest,
	coordCfg coordRunConfig,
	turn *adapters.TurnRequest,
) {
	if coordCfg.Token != "" {
		turn.EphemeralWorker = true
	}
	if !shouldPoolReadOnlyProjectWorker(sendReq, coordCfg, turn) {
		return
	}
	sess := g.sessionSnapshot(sendReq.GetSessionId())
	if sess == nil || sess.GetProjectId() == "" || sess.GetWorktreeMode() == "linked" {
		return
	}
	pid := sess.GetProjectId()
	projectRoot := g.ProjectDir(pid)
	layout := turn.ExecSpecBase.Layout
	if projectRoot == "" || layout == nil || turn.WorkDir != projectRoot {
		return
	}
	turn.WorkerScopeDir = projectRoot
	turn.ExecSpecBase.SessionID = "project-ro-" + pid
	turn.WorkerIsolationKey = computeCodexWorkerIsolationKey(
		layout.ProfileHome(turn.ExecSpecBase.ProfileID),
		coordCfg,
		codexWorkerHomeScope(turn.Env),
		turn.ExtraArgs,
		turn.ExecSpecBase.Grants,
		g.pluginToolsRevision(),
	)
}

func shouldPoolReadOnlyProjectWorker(
	sendReq *clefpb.SendPromptRequest,
	coordCfg coordRunConfig,
	turn *adapters.TurnRequest,
) bool {
	if coordCfg.SocketPath != "" || !projection.IsResidentWorkerTool(turn.ToolID) {
		return false
	}
	if !turn.ReadOnly || !turn.ExecSpecBase.ReadOnlyWorkDir || sendReq.GetWorkspaceMode() == "discuss" {
		return false
	}
	if strings.EqualFold(turn.ToolID, "agy") && len(turn.Attachments) > 0 {
		return false
	}
	return true
}
