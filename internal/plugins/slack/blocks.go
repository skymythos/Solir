package slack

import (
	"encoding/json"
	"strings"

	"github.com/SkyMythos-ai/skybot/packages/i18n"
)

const initialBlockCapacity = 3

type BlockActionButton struct {
	Label string
	Nonce string
	Value string
}

func BuildReplyBlocks(title, text string, buttons []BlockActionButton) []map[string]any {
	blocks := make([]map[string]any, 0, initialBlockCapacity)
	if hdr := strings.TrimSpace(title); hdr != "" {
		blocks = append(blocks, map[string]any{
			"type": "header",
			"text": map[string]any{
				"type": "plain_text",
				"text": hdr,
			},
		})
	}
	blocks = append(blocks, map[string]any{
		"type": "section",
		"text": map[string]any{
			"type": "mrkdwn",
			"text": strings.TrimSpace(text),
		},
	})
	if len(buttons) > 0 {
		elems := make([]map[string]any, 0, len(buttons))
		for _, btn := range buttons {
			valStr := ""
			if valBytes, err := json.Marshal(map[string]string{
				"nonce":  btn.Nonce,
				"action": btn.Value,
			}); err == nil {
				valStr = string(valBytes)
			}
			elems = append(elems, map[string]any{
				"type":      "button",
				"action_id": "solir_" + btn.Value,
				"text": map[string]any{
					"type": "plain_text",
					"text": btn.Label,
				},
				"value": valStr,
			})
		}
		blocks = append(blocks, map[string]any{
			"type":     "actions",
			"elements": elems,
		})
	}
	return blocks
}

func BuildApprovalDeepLinkBlocks(title, operation, summary, deepLinkURL string) []map[string]any {
	cat := i18n.ForLocale(i18n.LocaleEnUS)
	body := cat.T("card.actionField", map[string]string{"action": strings.TrimSpace(operation)}) + "\n" +
		cat.T("card.impactField", map[string]string{"scope": strings.TrimSpace(summary)}) +
		"\nHardware-signed confirmation (INV-09) is required in Solir before execution."
	blocks := []map[string]any{
		{
			"type": "header",
			"text": map[string]any{
				"type": "plain_text",
				"text": fallbackStr(title, cat.T("card.approvalTitle", nil)),
			},
		},
		{
			"type": "section",
			"text": map[string]any{
				"type": "mrkdwn",
				"text": body,
			},
		},
	}
	if link := strings.TrimSpace(deepLinkURL); link != "" {
		blocks = append(blocks, map[string]any{
			"type": "actions",
			"elements": []map[string]any{
				{
					"type":  "button",
					"style": "primary",
					"text": map[string]any{
						"type": "plain_text",
						"text": "Review in Solir",
					},
					"url": link,
				},
			},
		})
	}
	return blocks
}

func BuildInteractiveApprovalBlocks(title, targetID, operation, summary string) []map[string]any {
	cat := i18n.ForLocale(i18n.LocaleEnUS)
	body := cat.T("card.actionField", map[string]string{"action": strings.TrimSpace(operation)}) + "\n" +
		cat.T("card.impactField", map[string]string{"scope": strings.TrimSpace(summary)}) + "\n" +
		cat.T("card.taskField", map[string]string{"taskId": strings.TrimSpace(targetID)})
	approveVal, _ := json.Marshal(map[string]string{"targetId": strings.TrimSpace(targetID), "decision": "approved"})
	rejectVal, _ := json.Marshal(map[string]string{"targetId": strings.TrimSpace(targetID), "decision": "rejected"})
	return []map[string]any{
		{
			"type": "header",
			"text": map[string]any{"type": "plain_text", "text": fallbackStr(title, cat.T("card.approvalTitle", nil))},
		},
		{
			"type": "section",
			"text": map[string]any{"type": "mrkdwn", "text": body},
		},
		{
			"type": "actions",
			"elements": []map[string]any{
				{
					"type":      "button",
					"style":     "primary",
					"action_id": "solir_approve",
					"text":      map[string]any{"type": "plain_text", "text": cat.T("card.approveBtn", nil)},
					"value":     string(approveVal),
				},
				{
					"type":      "button",
					"style":     "danger",
					"action_id": "solir_reject",
					"text":      map[string]any{"type": "plain_text", "text": cat.T("card.rejectBtn", nil)},
					"value":     string(rejectVal),
				},
			},
		},
	}
}

func fallbackStr(val, def string) string {
	if t := strings.TrimSpace(val); t != "" {
		return t
	}
	return def
}
