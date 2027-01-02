package projection

import (
	"cmp"
	"encoding/json"
	"errors"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type RemoteProjectWire struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	WorkspaceID      string `json:"workspaceId"`
	Instructions     string `json:"instructions"`
	Archived         bool   `json:"archived"`
	MainConversation string `json:"mainConversationId"`
	LocalDirectories []struct {
		ID string `json:"id"`
	} `json:"localDirectories"`
}

type RemoteConversationWire struct {
	ID                   string `json:"id"`
	WorkspaceID          string `json:"workspaceId"`
	Title                string `json:"title"`
	ProjectID            string `json:"projectId"`
	ProjectRole          string `json:"projectRole"`
	ParentConversationID string `json:"parentConversationId"`
	LastTurnStatus       string `json:"lastTurnStatus"`
	RunningTurnCount     int    `json:"runningTurnCount"`
	UpdatedAt            string `json:"updatedAt"`
}

type RemoteConversationDetailWire struct {
	Conversation RemoteConversationWire `json:"conversation"`
	Messages     []struct {
		ID        string `json:"id"`
		Role      string `json:"role"`
		Content   string `json:"content"`
		CreatedAt string `json:"createdAt"`
	} `json:"messages"`
	Proposals []struct {
		ID      string `json:"id"`
		Summary string `json:"summary"`
		Status  string `json:"status"`
	} `json:"proposals"`
}

func CatalogWorkspace(ids ...string) (string, error) {
	var workspace string
	for _, id := range ids {
		if id == "" {
			continue
		}
		if workspace != "" && workspace != id {
			return "", errors.New("remote workspace changed during refresh")
		}
		workspace = id
	}
	return workspace, nil
}

func ParseRemoteCatalog(
	clusterID, wsID string,
	projRaw, chatRaw json.RawMessage,
	resolveLocalSID func(string) string,
) (string, []*clefpb.Project, []*clefpb.Session, bool, error) {
	var projects struct {
		WorkspaceID string              `json:"workspaceId"`
		Items       []RemoteProjectWire `json:"items"`
	}
	var chats struct {
		WorkspaceID string                   `json:"workspaceId"`
		HasMore     bool                     `json:"hasMore"`
		Items       []RemoteConversationWire `json:"items"`
	}
	if err := json.Unmarshal(projRaw, &projects); err != nil {
		return "", nil, nil, false, err
	}
	if err := json.Unmarshal(chatRaw, &chats); err != nil {
		return "", nil, nil, false, err
	}
	if projects.Items == nil || chats.Items == nil {
		return "", nil, nil, false, errors.New("incomplete remote catalog")
	}
	workspace, err := CatalogWorkspace(wsID, projects.WorkspaceID, chats.WorkspaceID)
	if err != nil {
		return "", nil, nil, false, err
	}
	projected := make([]*clefpb.Project, 0, len(projects.Items))
	for _, rp := range projects.Items {
		projected = append(projected, RemoteProjectFromWire(clusterID, workspace, rp, resolveLocalSID))
	}
	sessions := make([]*clefpb.Session, 0, len(chats.Items))
	for _, item := range chats.Items {
		sessions = append(sessions, RemoteSessionFromWire(clusterID, workspace, item, resolveLocalSID))
	}
	return workspace, projected, sessions, chats.HasMore, nil
}

func CheckRemoteIDs[T interface {
	GetId() string
	GetExecutionEnv() clefpb.ExecutionEnvironment
	GetClusterId() string
	GetRemoteWorkspaceId() string
}](workspace string, incoming []T, existing map[string]T) error {
	seen := make(map[string]bool, len(incoming))
	for _, item := range incoming {
		id := item.GetId()
		if id == "" || id != strings.TrimSpace(id) || seen[id] {
			return errors.New("invalid or duplicate remote ID")
		}
		seen[id] = true
		if workspace != "" && item.GetRemoteWorkspaceId() != workspace {
			return errors.New("remote item belongs to another workspace")
		}
		prior, ok := existing[id]
		if !ok {
			continue
		}
		if prior.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE || prior.GetClusterId() != item.GetClusterId() {
			return errors.New("remote ID conflicts with another project or session")
		}
		if prior.GetRemoteWorkspaceId() != "" && prior.GetRemoteWorkspaceId() != item.GetRemoteWorkspaceId() {
			return errors.New("remote ID belongs to another workspace")
		}
	}
	return nil
}

func RemoteProjectFromWire(clusterID, wsID string, rp RemoteProjectWire, resolveLocalSID func(string) string) *clefpb.Project {
	dirIDs := make([]string, 0, len(rp.LocalDirectories))
	for _, d := range rp.LocalDirectories {
		if d.ID != "" {
			dirIDs = append(dirIDs, d.ID)
		}
	}
	mainSID := ""
	if rp.MainConversation != "" {
		mainSID = resolveLocalSID(rp.MainConversation)
	}
	return &clefpb.Project{
		Id:                rp.ID,
		Name:              cmp.Or(strings.TrimSpace(rp.Name), "Cloud Project"),
		Dir:               "remote://" + cmp.Or(strings.TrimSpace(rp.WorkspaceID), wsID),
		Branch:            "cloud",
		CoordinatorTool:   "remote",
		Archived:          rp.Archived,
		MainSessionId:     mainSID,
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: cmp.Or(strings.TrimSpace(rp.WorkspaceID), wsID),
		BoundDirectoryIds: dirIDs,
	}
}

func RemoteSessionFromWire(clusterID, wsID string, item RemoteConversationWire, resolveLocalSID func(string) string) *clefpb.Session {
	sid := resolveLocalSID(item.ID)
	parentSID := ""
	if item.ParentConversationID != "" {
		parentSID = resolveLocalSID(item.ParentConversationID)
	}
	var prevEvents int32
	if item.LastTurnStatus != "" {
		prevEvents = 1
	}
	return &clefpb.Session{
		Id:                sid,
		Title:             cmp.Or(strings.TrimSpace(item.Title), "Cloud Chat"),
		ProjectId:         item.ProjectID,
		ParentSessionId:   parentSID,
		ToolId:            "remote",
		EventCount:        prevEvents,
		UpdatedAt:         cmp.Or(strings.TrimSpace(item.UpdatedAt), time.Now().UTC().Format(time.RFC3339)),
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: cmp.Or(strings.TrimSpace(item.WorkspaceID), wsID),
		RemoteProjectRole: item.ProjectRole,
	}
}

func DecodeRemoteThreads(raw json.RawMessage) ([]*clefpb.SessionThread, bool) {
	var parsed struct {
		Items []struct {
			ID             string `json:"id"`
			ConversationID string `json:"conversationId"`
			Title          string `json:"title"`
			Status         string `json:"status"`
			UpdatedAt      string `json:"updatedAt"`
		} `json:"items"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return nil, false
	}
	out := make([]*clefpb.SessionThread, 0, len(parsed.Items))
	for _, th := range parsed.Items {
		out = append(out, &clefpb.SessionThread{
			Id:        cmp.Or(strings.TrimSpace(th.ConversationID), th.ID),
			Title:     th.Title,
			Cli:       "remote",
			Status:    cmp.Or(strings.TrimSpace(th.Status), "idle"),
			UpdatedAt: th.UpdatedAt,
		})
	}
	return out, true
}
