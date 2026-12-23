package projects

import "time"

// DiffFile describes a modified or newly added file inside a thread worktree.
type DiffFile struct {
	Generated bool   `json:"generated,omitempty"`
	Path      string `json:"path"`
	Added     int    `json:"added"`
	Deleted   int    `json:"deleted"`
	Patch     string `json:"patch,omitempty"`
}

type SessionFileEntry struct {
	Scope     string    `json:"scope"` // "inputs" | "artifacts" | "project" | "worktree"
	Path      string    `json:"path"`
	Name      string    `json:"name"`
	Kind      string    `json:"kind,omitempty"`      // "file" | "directory"
	MediaType string    `json:"mediaType,omitempty"` // MIME type for files
	Text      bool      `json:"text"`                // true when safe to edit as UTF-8 text
	Revision  string    `json:"revision,omitempty"`  // optimistic concurrency token
	Size      int64     `json:"size"`
	UpdatedAt time.Time `json:"updatedAt"`
}
