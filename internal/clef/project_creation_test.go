package clef

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestProjectCreateWithoutRepository(t *testing.T) {
	g, home, _ := newStageCGateway(t)
	const goal = "Identify regressions before proposing code."
	request := &clefpb.CreateProjectRequest{Name: "../../Mobile", ManagedWorkspace: true, InitialGoal: goal}
	result, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, request)
	if err != nil {
		t.Fatal(err)
	}
	project := result.(*clefpb.Project)
	canonicalHome, err := filepath.EvalSymlinks(home)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(project.Dir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0o700 || filepath.Dir(project.Dir) != canonicalHome || project.IsGitRepo {
		t.Fatal("expected a new private directory under the application home")
	}
	snapshot, err := g.projects.ReadProjectMemory(project.Id)
	if err != nil || snapshot.DecisionContext() != "[Project goal]\n"+goal || g.sessionSnapshot(project.MainSessionId).GetProjectId() != project.Id {
		t.Fatal("missing project context or main conversation")
	}
	if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: project.Dir, InitialGoal: "replace"}); err == nil {
		t.Fatal("reopening must not replace the goal")
	}
	current, err := g.projects.ReadProjectMemory(project.Id)
	if err != nil || current != snapshot {
		t.Fatal("reopening changed memory")
	}
}

func TestProjectCreateOptionsRejectAmbiguity(t *testing.T) {
	for _, req := range []*clefpb.CreateProjectRequest{
		{ManagedWorkspace: true, Name: " "},
		{ManagedWorkspace: true, Name: "a", Dir: "/tmp"},
		{ManagedWorkspace: true, Name: "a", Dirs: []string{"/tmp"}},
		{ManagedWorkspace: true, Name: "a", InspectOnly: true},
		{ManagedWorkspace: true, Name: "a", ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH},
		{ManagedWorkspace: true, Name: "a", SshHostId: "remote"},
		{Name: "a", InitialGoal: strings.Repeat("a", orchestration.MaxProjectGoal+1)},
	} {
		if orchestration.ParseProjectOptions(req, true) == nil {
			t.Fatal("accepted ambiguous project creation")
		}
	}
	if orchestration.ParseProjectOptions(&clefpb.CreateProjectRequest{Name: "a", ManagedWorkspace: true}, false) == nil {
		t.Fatal("paired client created a managed directory")
	}
}
