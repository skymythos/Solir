package projects

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"time"
)

type ReviewMedia struct {
	MediaType     string
	Before, After []byte
}

type mediaObjects struct {
	before, after string
	working       bool
}

var errNoPreview = errors.New("no supported media change at this path")

func mediaTypeForPath(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".pdf":
		return "application/pdf"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".ico":
		return "image/x-icon"
	}
	return ""
}

func parseMediaObjects(raw, path string, working bool) (mediaObjects, error) {
	header, filename, ok := strings.Cut(raw, "\x00")
	if !ok || filename != path+"\x00" {
		return mediaObjects{}, errNoPreview
	}
	fields := strings.Fields(strings.TrimPrefix(header, ":"))
	if len(fields) != 5 {
		return mediaObjects{}, errNoPreview
	}
	for _, mode := range fields[:2] {
		if mode != "100644" && mode != "100755" && mode != "000000" {
			return mediaObjects{}, errNoPreview
		}
	}
	switch fields[4] {
	case "M":
		return mediaObjects{before: fields[2], after: fields[3], working: working}, nil
	case "A":
		return mediaObjects{after: fields[3], working: working}, nil
	case "D":
		return mediaObjects{before: fields[2]}, nil
	}
	return mediaObjects{}, errNoPreview
}

func mediaChanges(ctx context.Context, dir, path string, refs []string, working bool) (mediaObjects, error) {
	args := []string{"--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--raw", "--no-abbrev", "-z"}
	args = append(args, refs...)
	raw, err := reviewGit(ctx, dir, nil, append(args, "--", path)...)
	if err != nil {
		return mediaObjects{}, err
	}
	if raw != "" || !working {
		return parseMediaObjects(raw, path, working)
	}
	untracked, err := reviewGit(ctx, dir, nil, "--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", path)
	if err != nil || untracked != path+"\x00" {
		return mediaObjects{}, errNoPreview
	}
	return mediaObjects{working: true}, nil
}

func mediaBlob(ctx context.Context, dir, oid string) ([]byte, error) {
	if oid == "" {
		return nil, nil
	}
	if (len(oid) != 40 && len(oid) != 64) || strings.Trim(oid, "0123456789abcdef") != "" {
		return nil, errNoPreview
	}
	blob, err := reviewGit(ctx, dir, nil, "cat-file", "blob", oid)
	if err != nil {
		return nil, err
	}
	return []byte(blob), nil
}

func (o mediaObjects) read(ctx context.Context, dir, path, mime string) (ReviewMedia, error) {
	before, err := mediaBlob(ctx, dir, o.before)
	if err != nil {
		return ReviewMedia{}, err
	}
	var after []byte
	if o.working {
		after, _, err = regularPreview(dir, path, reviewLimit)
	} else {
		after, err = mediaBlob(ctx, dir, o.after)
	}
	if err != nil {
		return ReviewMedia{}, err
	}
	for _, data := range [][]byte{before, after} {
		if data != nil && http.DetectContentType(data) != mime {
			return ReviewMedia{}, errNoPreview
		}
	}
	return ReviewMedia{MediaType: mime, Before: before, After: after}, nil
}

func ReviewFileMedia(ctx context.Context, dir, sessionBase, path string, opts ReviewOptions) (ReviewMedia, error) {
	mime := mediaTypeForPath(path)
	if mime == "" || !sourcePathAllowed(path) {
		return ReviewMedia{}, errNoPreview
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	root, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return ReviewMedia{}, err
	}
	refs, err := reviewBase(ctx, root, opts, sessionBase)
	if err != nil {
		return ReviewMedia{}, err
	}
	objects, err := mediaChanges(ctx, root, path, refs, opts.Source != "branch" && opts.Source != "staged")
	if err != nil {
		return ReviewMedia{}, err
	}
	return objects.read(ctx, root, path, mime)
}
