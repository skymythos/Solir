package projection

import (
	"slices"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func BindPullRequests(s *clefpb.Session, urls []string) bool {
	if slices.Equal(s.BoundPrUrls, urls) {
		return false
	}
	s.BoundPrUrls = slices.Clone(urls)
	s.ThreadPullRequests = slices.DeleteFunc(s.ThreadPullRequests, func(pr *clefpb.ThreadPullRequest) bool {
		return !slices.Contains(urls, pr.GetUrl())
	})
	s.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	return true
}

func sameThread(s, bound *clefpb.Session) bool {
	return !s.Archived && s.Id == bound.Id && s.ProjectId == bound.ProjectId && s.ParentSessionId == bound.ParentSessionId
}

func ObservePullRequest(s, bound *clefpb.Session, pr *clefpb.ThreadPullRequest) bool {
	if !sameThread(s, bound) {
		return false
	}
	if pr.HeadSha == "" || pr.RunId != bound.GetLatestRun().GetRunId() || !slices.Contains(bound.BoundPrUrls, pr.Url) || !slices.Contains(s.BoundPrUrls, pr.Url) {
		return false
	}
	for i, prior := range s.ThreadPullRequests {
		if prior.GetUrl() != pr.Url {
			continue
		}
		if proto.Equal(prior, pr) || prior.RunId != pr.RunId && prior.HeadSha == pr.HeadSha {
			return false
		}
		s.ThreadPullRequests[i] = pr
		return true
	}
	s.ThreadPullRequests = append(s.ThreadPullRequests, pr)
	return true
}
