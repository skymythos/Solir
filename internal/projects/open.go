package projects

import (
	"context"
	"errors"
	"os"
)

func OpeningRevision(ctx context.Context, dir string, managed bool) (bool, string, string) {
	if managed {
		return false, "", ""
	}
	isGit, branch := InspectRepo(ctx, dir)
	if !isGit {
		return false, branch, ""
	}
	return true, branch, ResolveGitHead(ctx, dir)
}

func (memory *Manager) InitializeGoal(projectID, dir, goal string, managed bool) error {
	if goal == "" {
		return nil
	}
	_, err := memory.WriteProjectMemory(projectID, goal, MissingMemoryRevision)
	if err != nil && managed {
		return errors.Join(err, os.Remove(dir))
	}
	return err
}
