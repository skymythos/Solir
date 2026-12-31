package orchestration

import (
	"errors"
	"regexp"
	"strings"
)

var testSourcePath = regexp.MustCompile(`(^|/)(__tests__|tests?)/|([.]test|[.]spec|_test)[.][^/]+$`)

func FailureOwner(owners map[string]string, output string) string {
	id := ""
	for p, thread := range owners {
		if testSourcePath.MatchString(p) {
			continue
		}
		if !regexp.MustCompile("(^|[^[:alnum:]_.-])" + regexp.QuoteMeta(p) + "($|[^[:alnum:]_./-])").MatchString(output) {
			continue
		}
		if id != "" && id != thread {
			return ""
		}
		id = thread
	}
	return id
}

func ReviewDecision(result string, owners map[string]string, canPass bool) (string, error) {
	decision := strings.TrimSpace(result[strings.LastIndex(result, "\n")+1:])
	if decision == "APPROVE" && canPass {
		return "", nil
	}
	for _, id := range owners {
		if decision == "REVISE "+id {
			return id, nil
		}
	}
	return "", errors.New("review blocked or missing a valid verdict")
}
