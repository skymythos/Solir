package orchestration

import (
	"errors"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects/knowledge"
)

const (
	InputScope   = "inputs"
	ArtifactList = "project_artifact_list"
	ArtifactRead = "project_artifact_read"
)

var inputActions = map[clefpb.ProjectInputsRequest_Action]knowledge.Action{
	clefpb.ProjectInputsRequest_ACTION_LIST:    knowledge.List,
	clefpb.ProjectInputsRequest_ACTION_PREPARE: knowledge.Prepare,
	clefpb.ProjectInputsRequest_ACTION_APPEND:  knowledge.Append,
	clefpb.ProjectInputsRequest_ACTION_PUBLISH: knowledge.Publish,
	clefpb.ProjectInputsRequest_ACTION_CANCEL:  knowledge.Cancel,
	clefpb.ProjectInputsRequest_ACTION_READ:    knowledge.Read,
	clefpb.ProjectInputsRequest_ACTION_REMOVE:  knowledge.Remove,
}

func ProjectInputs(store knowledge.Inputs, req *clefpb.ProjectInputsRequest, scrub func(string) string) (*clefpb.ProjectInputsResponse, bool, error) {
	cmd := knowledge.Request{
		Action: inputActions[req.Action], Batch: req.Batch, Index: req.Index, Offset: req.Offset, Content: req.Content,
	}
	for _, item := range req.Files {
		cmd.Files = append(cmd.Files, knowledge.Input{Path: item.GetPath(), Revision: item.GetRevision(), Size: item.GetSize()})
	}
	data, err := store.Apply(cmd)
	if err != nil {
		return nil, false, err
	}
	out := &clefpb.ProjectInputsResponse{
		ProjectId: req.ProjectId, Batch: data.Batch, Truncated: data.Truncated, Binary: data.Binary,
	}
	if !data.Binary {
		out.Preview = scrub(data.Preview)
	}
	for _, item := range data.Files {
		out.Files = append(out.Files, &clefpb.ProjectInput{Path: item.Path, Size: item.Size, Revision: item.Revision})
	}
	return out, cmd.Action == knowledge.Publish || cmd.Action == knowledge.Remove, nil
}

type ArtifactQuery struct {
	Path     string `json:"path"`
	Scope    string `json:"scope"`
	Revision string `json:"revision"`
	Offset   int64  `json:"offset"`
}

func (in ArtifactQuery) Inputs(store knowledge.Inputs, tool string, scrub func(string) string) (any, error) {
	switch tool {
	case ArtifactList:
		return store.List()
	case ArtifactRead:
		return store.AgentPage(in.Path, in.Revision, in.Offset, scrub)
	}
	return nil, errors.New("project inputs are read only")
}

func artifactQuery(read bool) map[string]any {
	props := map[string]any{
		"scope": map[string]any{"type": "string", "enum": []string{"artifacts", InputScope}, "description": "Use inputs for project files added by the user. Defaults to artifacts."},
	}
	params := map[string]any{"type": "object", "properties": props}
	if read {
		params["required"] = []string{"path"}
		props["path"] = map[string]any{"type": "string", "description": "Relative file path returned by the list"}
		props["revision"] = map[string]any{"type": "string", "description": "Required for inputs. Use the listed file revision."}
		props["offset"] = map[string]any{"type": "integer", "minimum": 0, "description": "For a truncated input, continue at next_offset."}
	}
	return params
}
