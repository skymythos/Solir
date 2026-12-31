package projection

import (
	"strings"
	"testing"
)

func TestHistoryBudgetKeepsNewestEntries(t *testing.T) {
	if len(trimHistoryEntriesToBudget(nil)) != 0 {
		t.Fatal("empty history added context")
	}
	entries := make([]string, maxSessionHistoryMessages+1)
	entries[0], entries[1] = "oldest", "second"
	if got := trimHistoryEntriesToBudget(entries); len(got) != maxSessionHistoryMessages || got[0] != "second" {
		t.Fatal("message limit retained the wrong range")
	}
	last := strings.Repeat("a", maxSessionHistoryTotalChars)
	if got := trimHistoryEntriesToBudget([]string{"prior", last}); len(got) != 1 || got[0] != last {
		t.Fatal("character limit discarded the newest entry")
	}
}
