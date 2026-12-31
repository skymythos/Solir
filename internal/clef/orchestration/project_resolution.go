package orchestration

import (
	"errors"
	"math"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func localEnvironment(env clefpb.ExecutionEnvironment) bool {
	return env == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL || env == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_UNSPECIFIED
}

func localParticipant(s *clefpb.Session, project string) bool {
	return s.ProjectId == project && !s.Archived && !s.SideChat && s.SshHostId == "" && s.ClusterId == "" && localEnvironment(s.ExecutionEnv)
}

func localResolutionProject(project *clefpb.Project, id string) bool {
	return !project.Archived && project.Id != "" && project.Id == id && project.SshHostId == "" && project.ClusterId == "" && localEnvironment(project.ExecutionEnv)
}

func resolutionScope(project *clefpb.Project, main, child *clefpb.Session, in *clefpb.ResolveThreadRequest) bool {
	if project == nil || main == nil || !localResolutionProject(project, in.ProjectId) {
		return false
	}
	if !localParticipant(main, project.Id) || main.ParentSessionId != "" || main.Id != project.MainSessionId || main.Id == "" || main.Id != in.ParentSessionId {
		return false
	}
	return localParticipant(child, project.Id) && child.Id != main.Id && child.Id == in.SessionId && child.ParentSessionId == main.Id
}

func ResolveThread(project *clefpb.Project, main, child *clefpb.Session, run *clefpb.TurnEvent, in *clefpb.ResolveThreadRequest) error {
	if child == nil || in == nil || !resolutionScope(project, main, child, in) {
		return errors.New("thread is outside this project")
	}
	if child.PendingApproval || run.GetRunId() != in.RunId || run != nil && (run.Status != sessionlog.RunDone || run.SessionId != child.Id) {
		return errors.New("thread is no longer idle")
	}
	version := child.ThreadResolution.GetVersion()
	if version != in.ExpectedVersion || version == math.MaxUint32 {
		return errors.New("thread resolution changed, reload before trying again")
	}
	child.ThreadResolution = &clefpb.ThreadResolution{
		RunId: in.RunId, Version: version + 1, Resolved: in.Resolved, ChangedAtMs: time.Now().UnixMilli(),
	}
	return nil
}

func StageResolution(sessions []*clefpb.Session, next *clefpb.Session) bool {
	for _, s := range sessions {
		if s.Id == next.Id && !s.Archived && s.ProjectId == next.ProjectId && s.ParentSessionId == next.ParentSessionId {
			s.ThreadResolution = next.ThreadResolution
			return true
		}
	}
	return false
}
