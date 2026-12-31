package knowledge

import (
	"errors"
	"strings"
	"unicode/utf8"
)

const (
	Heading          = "## Project memory <!-- solir:memory:v1 -->"
	InstructionLimit = 16000
	noteBudget       = 4000
	lineBoundary     = 256
)

func splitNotes(content string) (string, string) {
	start := 0
	for line := range strings.Lines(content) {
		if strings.TrimRight(line, "\r\n") == Heading {
			return strings.TrimRight(content[:start], "\r\n"), strings.TrimSpace(content[start+len(line):])
		}
		start += len(line)
	}
	return content, ""
}

func CheckInstructions(current, next string) error {
	previous, _ := splitNotes(current)
	standing, _ := splitNotes(next)
	oldGoal, before := readGoal(previous)
	goal, instructions := readGoal(standing)
	if oldGoal != goal && utf8.RuneCountInString(goal) > GoalLimit {
		return errors.New("project goal exceeds 1000 characters")
	}
	if before != instructions && utf8.RuneCountInString(instructions) > InstructionLimit {
		return errors.New("project instructions exceed 16,000 characters")
	}
	return nil
}

func recent(notes string) string {
	runes := []rune(notes)
	if len(runes) <= noteBudget {
		return notes
	}
	tail := runes[len(runes)-noteBudget:]
	for i := range min(len(tail), lineBoundary) {
		if tail[i] == '\n' {
			tail = tail[i+1:]
			break
		}
	}
	return "...(older entries omitted; call project_memory_read for full memory)\n" + strings.TrimLeft(string(tail), "\r\n")
}

func DecisionContext(content string) string {
	prefix, notes := splitNotes(content)
	goal, standing := readGoal(prefix)
	runes := []rune(standing)
	if len(runes) > InstructionLimit {
		const half = InstructionLimit / 2
		standing = string(runes[:half]) + "\n[Middle entries omitted]\n" + string(runes[len(runes)-half:])
	}
	if goal != "" {
		standing = "[Project goal]\n" + goal + "\n\n" + standing
	}
	if notes == "" {
		return strings.TrimSpace(standing)
	}
	return strings.TrimSpace(standing + "\n\n[Project notes]\n" + recent(notes))
}
