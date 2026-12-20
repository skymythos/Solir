package automations

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

type cronField struct {
	name     string
	minValue int
	maxValue int
}

func ValidateCron(expr string) error {
	trimmed := strings.TrimSpace(expr)
	switch strings.ToLower(trimmed) {
	case "":
		return errors.New("cron expression is required")
	case "manual", "@hourly", "@daily", "@weekly":
		return nil
	}
	fields := strings.Fields(trimmed)
	bounds := [...]cronField{
		{"minute", 0, 59},
		{"hour", 0, 23},
		{"day-of-month", 1, 31},
		{"month", 1, 12},
		{"day-of-week", 0, 7},
	}
	if len(fields) != len(bounds) {
		return fmt.Errorf("cron expression %q must have 5 fields", expr)
	}
	for i, field := range fields {
		for part := range strings.SplitSeq(field, ",") {
			if err := bounds[i].validatePart(part); err != nil {
				return fmt.Errorf("cron %s %q: %w", bounds[i].name, field, err)
			}
		}
	}
	return nil
}

func (f cronField) validatePart(part string) error {
	if part == "" {
		return errors.New("empty list item")
	}
	base, rawStep, hasStep := strings.Cut(part, "/")
	if hasStep {
		step, err := strconv.Atoi(rawStep)
		if err != nil || step <= 0 {
			return fmt.Errorf("step must be a positive integer, got %q", rawStep)
		}
	}
	if base == "*" {
		return nil
	}
	start, end, isRange := strings.Cut(base, "-")
	if strings.Contains(end, "-") {
		return fmt.Errorf("invalid range %q", base)
	}
	low, err := f.parseBound(start)
	if err != nil || !isRange {
		return err
	}
	high, err := f.parseBound(end)
	if err != nil {
		return err
	}
	if low > high {
		return fmt.Errorf("range start %d exceeds end %d", low, high)
	}
	return nil
}

func (f cronField) parseBound(raw string) (int, error) {
	value, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid integer %q", raw)
	}
	if value < f.minValue || value > f.maxValue {
		return 0, fmt.Errorf("value %d out of range [%d,%d]", value, f.minValue, f.maxValue)
	}
	return value, nil
}
