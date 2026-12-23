package clef

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func localToolUser(conn *peerConn) bool {
	return conn != nil && localReviewPeer(conn.peer)
}

func (g *Gateway) localToolCopy(pid, sid string) (*clefpb.Session, error) {
	sess := g.localReviewSession(pid, sid)
	if sess == nil || sess.GetSshHostId() != "" || g.projectSnapshot(pid).GetSshHostId() != "" {
		return nil, protectedReview()
	}
	dir, err := g.resolveWritableSessionDir(pid, sid)
	if err != nil || dir != sess.GetWorktreePath() {
		return nil, protectedReview()
	}
	return sess, nil
}

func (g *Gateway) workbenchPath(name string) string {
	return filepath.Join(g.cfg.SolirHome, "workbench", name+".json")
}

func workbenchKey(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(digest[:])
}

func readToolOptions(path string, options any) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(data, options)
}
