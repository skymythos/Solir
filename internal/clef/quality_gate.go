package clef

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

const maxGateReceiptBytes = 16384

const (
	gatePass = "pass"
	gateFail = "fail"
)

func (v *verificationRun) checkLabel() string {
	if v.gate {
		return v.script.Command + hooks.LocalGateLabel
	}
	return v.script.Command
}

type qualityResult struct {
	Commit string
	Status string
	Detail string
}

func (g *Gateway) runQualityGate(ctx context.Context, v *verificationRun) (*clefpb.ProjectConfigRunScriptResponse, error) {
	if err := v.branch.CheckRevision(ctx, v.repo); err != nil {
		return nil, err
	}
	socket := os.Getenv("SOLIR_QUALITY_SOCKET")
	if !filepath.IsAbs(socket) {
		return nil, errors.New("required local quality runner is offline")
	}
	check, cancel := qualityGateBudget.bind(ctx)
	defer cancel()
	baseline, err := projects.InspectBaseline(check, v.repo)
	if err != nil {
		return nil, err
	}
	result, err := requestQualityGate(check, socket, v)
	if err != nil {
		return nil, err
	}
	if result.Commit != v.branch.Commit {
		return nil, errors.New("quality gate returned a different revision")
	}
	detail := g.scrubber.ScrubString(result.Detail)
	switch result.Status {
	case gatePass:
		v.workspaceRevision = baseline.Revision
		return &clefpb.ProjectConfigRunScriptResponse{}, nil
	case gateFail:
		return &clefpb.ProjectConfigRunScriptResponse{ExitCode: 1, Stderr: detail}, nil
	default:
		return nil, errors.New("quality gate unavailable: " + detail)
	}
}

func requestQualityGate(ctx context.Context, socket string, v *verificationRun) (qualityResult, error) {
	var result qualityResult
	conn, err := new(net.Dialer).DialContext(ctx, "unix", socket)
	if err != nil {
		return result, err
	}
	closeGate := func() {
		if err := conn.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
			slog.Debug("cancel quality gate", "err", err)
		}
	}
	defer closeGate()
	stop := context.AfterFunc(ctx, closeGate)
	defer stop()
	request := map[string]string{"repo": v.repo, "commit": v.branch.Commit, "base": v.branch.Head, "branch": v.branch.Name}
	if err = json.NewEncoder(conn).Encode(request); err != nil {
		return result, err
	}
	err = json.NewDecoder(io.LimitReader(conn, maxGateReceiptBytes)).Decode(&result)
	return result, err
}
