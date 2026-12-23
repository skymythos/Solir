package projects

import (
	"context"
	"errors"
	"strings"
	"time"
)

func TurnFile(ctx context.Context, dir, tree, path string) (SessionFileEntry, []byte, error) {
	if !isValidGitHexSHA(tree) || !sourcePathAllowed(path) {
		return SessionFileEntry{}, nil, errors.New("invalid snapshot path")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	root, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return SessionFileEntry{}, nil, err
	}
	raw, err := reviewGit(ctx, root, nil, "--literal-pathspecs", "ls-tree", "-z", tree, "--", path)
	if err != nil {
		return SessionFileEntry{}, nil, err
	}
	header, name, ok := strings.Cut(raw, "\t")
	fields := strings.Fields(header)
	if !ok || name != path+"\x00" || len(fields) != 3 || fields[1] != "blob" || (fields[0] != "100644" && fields[0] != "100755") {
		return SessionFileEntry{}, nil, errors.New("file unavailable in this snapshot")
	}
	content, err := mediaBlob(ctx, root, fields[2])
	if err != nil {
		return SessionFileEntry{}, nil, err
	}
	mime, text := detectFileMeta(path, content)
	return SessionFileEntry{Path: path, Size: int64(len(content)), MediaType: mime, Text: text, Revision: fields[2]}, content, nil
}
