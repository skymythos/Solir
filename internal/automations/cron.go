package automations

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

type cronSchedule struct {
	manual bool
	minute uint64
	hour   uint64
	dom    uint64
	month  uint64
	dow    uint64
}

func ValidateCron(expr string) error {
	_, err := parseCronSchedule(expr)
	return err
}

func MatchesCron(expr string, t time.Time) (bool, error) {
	sched, err := parseCronSchedule(expr)
	if err != nil {
		return false, err
	}
	if sched.manual {
		return false, nil
	}
	return hasCronBit(sched.minute, t.Minute()) &&
		hasCronBit(sched.hour, t.Hour()) &&
		hasCronBit(sched.dom, t.Day()) &&
		hasCronBit(sched.month, int(t.Month())) &&
		hasCronBit(sched.dow, int(t.Weekday())), nil
}

func parseCronSchedule(expr string) (cronSchedule, error) {
	trimmed := strings.TrimSpace(expr)
	if trimmed == "" {
		return cronSchedule{}, errors.New("cron expression is required")
	}
	switch strings.ToLower(trimmed) {
	case "manual":
		return cronSchedule{manual: true}, nil
	case "@hourly":
		trimmed = "0 * * * *"
	case "@daily":
		trimmed = "0 0 * * *"
	case "@weekly":
		trimmed = "0 0 * * 0"
	}
	fields := strings.Fields(trimmed)
	if len(fields) != 5 {
		return cronSchedule{}, fmt.Errorf("cron expression %q must have 5 fields", expr)
	}
	minuteMask, err := parseCronField(fields[0], 0, 59, false)
	if err != nil {
		return cronSchedule{}, fmt.Errorf("cron minute %q: %w", fields[0], err)
	}
	hourMask, err := parseCronField(fields[1], 0, 23, false)
	if err != nil {
		return cronSchedule{}, fmt.Errorf("cron hour %q: %w", fields[1], err)
	}
	domMask, err := parseCronField(fields[2], 1, 31, false)
	if err != nil {
		return cronSchedule{}, fmt.Errorf("cron day-of-month %q: %w", fields[2], err)
	}
	monthMask, err := parseCronField(fields[3], 1, 12, false)
	if err != nil {
		return cronSchedule{}, fmt.Errorf("cron month %q: %w", fields[3], err)
	}
	dowMask, err := parseCronField(fields[4], 0, 6, true)
	if err != nil {
		return cronSchedule{}, fmt.Errorf("cron day-of-week %q: %w", fields[4], err)
	}
	return cronSchedule{
		minute: minuteMask,
		hour:   hourMask,
		dom:    domMask,
		month:  monthMask,
		dow:    dowMask,
	}, nil
}

func parseCronField(field string, minVal, maxVal int, allowSundaySeven bool) (uint64, error) {
	if strings.TrimSpace(field) == "" {
		return 0, errors.New("empty field")
	}
	var mask uint64
	for part := range strings.SplitSeq(field, ",") {
		partMask, err := parseCronPart(part, minVal, maxVal, allowSundaySeven)
		if err != nil {
			return 0, err
		}
		mask |= partMask
	}
	return mask, nil
}

func parseCronPart(part string, minVal, maxVal int, allowSundaySeven bool) (uint64, error) {
	clean := strings.TrimSpace(part)
	if clean == "" {
		return 0, errors.New("empty list item")
	}
	base, stepStr, hasStep := strings.Cut(clean, "/")
	step := 1
	if hasStep {
		parsedStep, err := parseCronStep(stepStr)
		if err != nil {
			return 0, err
		}
		step = parsedStep
	}
	if base == "*" {
		return buildCronRangeMask(minVal, maxVal, step, allowSundaySeven), nil
	}
	if strings.Contains(base, "-") {
		return parseCronRange(base, minVal, maxVal, step, allowSundaySeven)
	}
	val, err := parseCronBound(base, minVal, maxVal, allowSundaySeven)
	if err != nil {
		return 0, err
	}
	if hasStep {
		return buildCronRangeMask(val, maxVal, step, allowSundaySeven), nil
	}
	return cronBit(normalizeCronValue(val, allowSundaySeven)), nil
}

func parseCronRange(base string, minVal, maxVal, step int, allowSundaySeven bool) (uint64, error) {
	startStr, endStr, ok := strings.Cut(base, "-")
	if !ok || strings.Contains(endStr, "-") {
		return 0, fmt.Errorf("invalid range %q", base)
	}
	startVal, err := parseCronBound(startStr, minVal, maxVal, allowSundaySeven)
	if err != nil {
		return 0, err
	}
	endVal, err := parseCronBound(endStr, minVal, maxVal, allowSundaySeven)
	if err != nil {
		return 0, err
	}
	if startVal > endVal {
		return 0, fmt.Errorf("range start %d exceeds end %d", startVal, endVal)
	}
	return buildCronRangeMask(startVal, endVal, step, allowSundaySeven), nil
}

func parseCronStep(raw string) (int, error) {
	if strings.Contains(raw, "/") {
		return 0, fmt.Errorf("invalid step %q", raw)
	}
	step, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || step <= 0 {
		return 0, fmt.Errorf("step must be a positive integer, got %q", raw)
	}
	return step, nil
}

func parseCronBound(raw string, minVal, maxVal int, allowSundaySeven bool) (int, error) {
	val, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return 0, fmt.Errorf("invalid integer %q", raw)
	}
	upper := maxVal
	if allowSundaySeven && upper < 7 {
		upper = 7
	}
	if val < minVal || val > upper {
		return 0, fmt.Errorf("value %d out of range [%d,%d]", val, minVal, upper)
	}
	return val, nil
}

func buildCronRangeMask(startVal, endVal, step int, allowSundaySeven bool) uint64 {
	var mask uint64
	for v := startVal; v <= endVal; v += step {
		mask |= cronBit(normalizeCronValue(v, allowSundaySeven))
	}
	return mask
}

func normalizeCronValue(v int, allowSundaySeven bool) int {
	if allowSundaySeven && v == 7 {
		return 0
	}
	return v
}

func cronBit(val int) uint64 {
	if val < 0 || val > 63 {
		return 0
	}
	return uint64(1) << val
}

func hasCronBit(mask uint64, val int) bool {
	if val < 0 || val > 63 {
		return false
	}
	return (mask & (uint64(1) << val)) != 0
}
