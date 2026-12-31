package clef

import (
	"context"
	"errors"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) opSessionProcesses(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, nativeHostRequired("background processes require the local user")
	}
	var in clefpb.SessionProcessesRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if in.Action != adapters.ProcessList && in.Action != adapters.ProcessStop && in.Action != adapters.ProcessStopAll {
		return nil, errors.New("invalid process action")
	}
	s, err := g.activeSession(in.SessionId)
	if err != nil {
		return nil, err
	}
	if !g.localThread(s) || g.sshHostForWorkspace(s.ProjectId, s.Id) != "" {
		return nil, nativeHostRequired("only local processes can be managed")
	}
	if g.adapters == nil {
		return nil, errors.New("no local runtime")
	}
	ctx, cancel := processListBudget.bind(ctx)
	defer cancel()
	snapshot, err := g.adapters.BackgroundProcesses(ctx, adapters.ProcessAction{ToolID: s.ToolId, SessionID: s.Id, Action: in.Action, ProcessID: in.ProcessId, Revision: in.Revision})
	if errors.Is(err, adapters.ErrProcessesChanged) {
		return nil, historyChanged()
	}
	if err != nil {
		return nil, err
	}
	return g.processList(s, snapshot)
}

func (g *Gateway) processList(s *clefpb.Session, snapshot adapters.ProcessSnapshot) (*clefpb.SessionProcessesResponse, error) {
	result := &clefpb.SessionProcessesResponse{SessionId: s.Id, Revision: snapshot.Revision, Available: snapshot.Available}
	for _, p := range snapshot.Processes {
		result.Processes = append(result.Processes, &clefpb.SessionProcess{
			ProcessId: p.ProcessID, Command: g.scrubber.ScrubString(p.Command), Cwd: g.scrubber.ScrubString(p.Cwd), Pid: p.PID, Cpu: p.CPU, MemoryKb: p.MemoryKB,
		})
	}
	if len(result.Processes) > 0 && g.cfg.Sessions != nil {
		if err := g.attachProcessOutput(result, s.Epoch, snapshot.Processes); err != nil {
			return nil, err
		}
	}
	return result, nil
}

func (g *Gateway) attachProcessOutput(result *clefpb.SessionProcessesResponse, epoch int64, sources []adapters.BackgroundProcess) error {
	rows, _, err := g.cfg.Sessions.Page(result.SessionId, 0, epoch, 200)
	if err != nil {
		return err
	}
	for _, row := range slices.Backward(rows) {
		if row.BlockKind != sessionlog.BlockToolCall {
			continue
		}
		block := envelopeToStreamBlock(row, "codex")
		for j, process := range result.Processes {
			if process.BlockId != "" || !matchesProcessBlock(process, block, sources[j].ItemID) {
				continue
			}
			process.BlockId = block.Id
			process.Output = truncateOutputTail(block.Content, 16<<10)
		}
	}
	return nil
}

func matchesProcessBlock(p *clefpb.SessionProcess, b *clefpb.StreamBlock, itemID string) bool {
	if b.GetMeta().GetCommand() != p.Command || b.GetMeta().GetCwd() != p.Cwd {
		return false
	}
	if itemID == "" || b.GetMeta().GetTurnId() == "" {
		return false
	}
	return b.Id == "blk-tool-"+b.GetMeta().GetTurnId()+"-"+projection.BlockSuffix(itemID, 0)
}
