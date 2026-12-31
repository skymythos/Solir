package orchestration

import (
	"errors"
	"strings"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects/knowledge"
)

const MaxProjectGoal = knowledge.GoalLimit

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
