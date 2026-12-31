package knowledge

import "strings"

const GoalLimit = 1000
const goalHeader = "## Project goal <!-- solir:goal:v1 -->\n> "

func Goal(value string) string {
	if value == "" {
		return ""
	}
	return goalHeader + strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\n", "\n> ")
}

func readGoal(content string) (string, string) {
	rest, tagged := strings.CutPrefix(content, goalHeader)
	if !tagged {
		return "", content
	}
	block, rules, _ := strings.Cut(rest, "\n\n")
	goal := strings.ReplaceAll(block, "\n> ", "\n")
	if goal == "" || strings.Contains(strings.ReplaceAll(block, "\n> ", ""), "\n") {
		return "", content
	}
	return goal, rules
}
