package projection

func ThreadParameters() map[string]any {
	return map[string]any{
		"type":     "object",
		"required": []string{"thread_id"},
		"properties": map[string]any{
			"thread_id": map[string]any{"type": "string", "description": "Target thread session ID"},
		},
	}
}

func ThreadAssignmentProperties() map[string]any {
	return map[string]any{
		"thread_id":    map[string]any{"type": "string", "description": "Optional existing child thread session ID to route a follow-up prompt back into the same thread/worktree instead of creating a new thread. Pass this whenever a request continues, refines, debugs, or builds on an existing thread with the same goal."},
		"title":        map[string]any{"type": "string", "description": "Short descriptive title for the thread"},
		"prompt":       map[string]any{"type": "string", "description": "Task prompt to execute inside the thread"},
		"cli":          map[string]any{"type": "string", "description": "Optional target CLI id (claude, codex, qwen, agy, gemini, opencode, grok, pi, dsh, or auto/omit to infer from model or inherit main chat)"},
		"model":        map[string]any{"type": "string", "description": "Optional model id for the target CLI (omit or auto to use the target CLI default model, or inherit when using the same CLI as main chat)"},
		"effort":       map[string]any{"type": "string", "description": "Optional reasoning effort level supported by the target CLI/model (e.g. low, medium, high, xhigh, max)"},
		"use_worktree": map[string]any{"type": "boolean", "description": "Create an isolated Git worktree branch (default false). Keep false for read-only analysis/review/research; set true ONLY when the task edits code or mutates repository files."},
	}
}

func PTYInputParameters() map[string]any {
	return map[string]any{
		"type":     "object",
		"required": []string{"pty_session_id", "input"},
		"properties": map[string]any{
			"pty_session_id": map[string]any{"type": "string", "description": "Target sandboxed PTY session ID belonging to this project"},
			"input":          map[string]any{"type": "string", "description": "UTF-8 stdin text to write into the sandboxed PTY"},
		},
	}
}
func RelayGrantParameters() map[string]any {
	return map[string]any{
		"type":     "object",
		"required": []string{"target_url", "secret_key_ref"},
		"properties": map[string]any{
			"target_url":          map[string]any{"type": "string", "description": "Upstream public http/https base URL"},
			"secret_key_ref":      map[string]any{"type": "string", "description": "Secret key reference name stored in solird runtime secrets"},
			"header_name":         map[string]any{"type": "string", "description": "HTTP header name to inject server-side (default Authorization)"},
			"secret_value_prefix": map[string]any{"type": "string", "description": "Optional header value prefix such as 'Bearer '"},
			"allowed_methods":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Optional allowlisted HTTP methods"},
			"ttl_seconds":         map[string]any{"type": "integer", "description": "Optional grant lifetime in seconds (capped at 3600)"},
		},
	}
}
