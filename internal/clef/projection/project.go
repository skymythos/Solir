package projection

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const MaxProjectGoal = 1000

func ParseProjectOptions(in *clefpb.CreateProjectRequest, local bool) error {
	in.Name = strings.TrimSpace(in.Name)
	in.InitialGoal = strings.TrimSpace(in.InitialGoal)
	if !in.ManagedWorkspace && in.InitialGoal == "" {
		return nil
	}
	if !local || in.InspectOnly || in.SshHostId != "" {
		return errors.New("project creation options require a local project")
	}
	switch in.ExecutionEnv {
	case clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL, clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_UNSPECIFIED:
	default:
		return errors.New("local project required")
	}
	if utf8.RuneCountInString(in.InitialGoal) > MaxProjectGoal {
		return errors.New("project goal exceeds 1000 characters")
	}
	if in.ManagedWorkspace && (in.Name == "" || in.Dir != "" || len(in.Dirs) != 0) {
		return errors.New("provide a name and no external folders for an empty project")
	}
	return nil
}

func ProjectPair(in *clefpb.CreateProjectRequest, dirs []string, permission clefpb.PermissionMode, isGit bool, branch, baseCommit string) (*clefpb.Project, *clefpb.Session) {
	cleanDir := dirs[0]
	id := fmt.Sprintf("proj-%d", time.Now().UTC().UnixNano())
	name := in.Name
	if name == "" {
		name = filepath.Base(cleanDir)
	}
	coordTool := strings.TrimSpace(in.GetCoordinatorTool())
	if coordTool == "" {
		coordTool = "claude"
	}
	nowStr := time.Now().UTC().Format(time.RFC3339)
	mainSess := &clefpb.Session{
		Id:               fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano()+1),
		Title:            name,
		ProjectId:        id,
		Branch:           branch,
		BaseCommit:       baseCommit,
		WorktreeMode:     "direct",
		SandboxProfileId: "default",
		ToolId:           coordTool,
		PermissionMode:   permission,
		UpdatedAt:        nowStr,
	}
	pbProj := &clefpb.Project{
		Id: id, Name: name, Dir: cleanDir, Dirs: dirs,
		Branch: branch, CoordinatorTool: coordTool,
		IsGitRepo: isGit, MainSessionId: mainSess.GetId(),
	}

	return pbProj, mainSess
}

func CleanDirectories(primary string, extra []string, userHome string) ([]string, error) {
	candidates := append([]string{primary}, extra...)
	seen := make(map[string]struct{}, len(candidates))
	var out []string
	for _, raw := range candidates {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		clean := filepath.Clean(trimmed)
		if _, dup := seen[clean]; dup {
			continue
		}
		if err := sandbox.ValidateGrantPath(clean, userHome); err != nil {
			return nil, err
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("at least one directory is required")
	}
	return out, nil
}

func ExistingProject(projects map[string]*clefpb.Project, dir string) *clefpb.Project {
	for _, existing := range projects {
		if existing.GetDir() == dir && existing.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
			return proto.CloneOf(existing)
		}
	}
	return nil
}
