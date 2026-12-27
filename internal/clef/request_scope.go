package clef

import (
	"errors"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type projectRequest interface {
	proto.Message
	GetProjectId() string
}

type sessionRequest interface {
	proto.Message
	GetSessionId() string
}

type workspaceRequest interface {
	projectRequest
	sessionRequest
}

func parseProjectRequest(req *clefpb.RpcRequest, in projectRequest) (string, error) {
	if err := proto.Unmarshal(req.GetPayload(), in); err != nil {
		return "", err
	}
	id := strings.TrimSpace(in.GetProjectId())
	if id == "" {
		return "", errors.New("project_id is required")
	}
	return id, nil
}

func parseSessionRequest(req *clefpb.RpcRequest, in sessionRequest) (string, error) {
	if err := proto.Unmarshal(req.GetPayload(), in); err != nil {
		return "", err
	}
	id := strings.TrimSpace(in.GetSessionId())
	if id == "" {
		return "", errors.New("session_id is required")
	}
	return id, nil
}
