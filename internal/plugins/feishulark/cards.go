package feishulark

import (
	"encoding/json"
	"strings"

	"github.com/SkyMythos-ai/skybot/packages/i18n"
)

type CardActionButton struct {
	Label string
	Nonce string
	Value string
}

func BuildReplyCard(title, markdownBody string, buttons []CardActionButton) (string, error) {
	elements := []map[string]any{
		{
			"tag":     "markdown",
			"content": strings.TrimSpace(markdownBody),
		},
	}
	if len(buttons) > 0 {
		btnList := make([]map[string]any, 0, len(buttons))
		for _, btn := range buttons {
			btnList = append(btnList, map[string]any{
				"tag":  "button",
				"type": "default",
				"text": map[string]any{
					"tag":     "plain_text",
					"content": btn.Label,
				},
				"value": map[string]any{
					"nonce":  btn.Nonce,
					"action": btn.Value,
				},
			})
		}
		elements = append(elements, map[string]any{
			"tag":     "column_set",
			"columns": []map[string]any{{"tag": "column", "elements": btnList}},
		})
	}
	payload := map[string]any{
		"schema": "2.0",
		"header": map[string]any{
			"title": map[string]any{
				"tag":     "plain_text",
				"content": fallbackTitle(title, "Solir Reply"),
			},
			"template": "blue",
		},
		"body": map[string]any{
			"elements": elements,
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func BuildApprovalDeepLinkCard(title, operation, summary, deepLinkURL string) (string, error) {
	cat := i18n.ForLocale(i18n.LocaleEnUS)
	actionLine := cat.T("card.actionField", map[string]string{"action": strings.TrimSpace(operation)})
	impactLine := cat.T("card.impactField", map[string]string{"scope": strings.TrimSpace(summary)})
	bodyText := actionLine + "\n\n" + impactLine +
		"\n\nHardware-signed confirmation (INV-09) is required in Solir before execution."
	elements := []map[string]any{
		{
			"tag":     "markdown",
			"content": bodyText,
		},
	}
	if link := strings.TrimSpace(deepLinkURL); link != "" {
		elements = append(elements, map[string]any{
			"tag":  "button",
			"type": "primary",
			"text": map[string]any{
				"tag":     "plain_text",
				"content": "Review in Solir",
			},
			"url": link,
		})
	}
	payload := map[string]any{
		"schema": "2.0",
		"header": map[string]any{
			"title": map[string]any{
				"tag":     "plain_text",
				"content": fallbackTitle(title, cat.T("card.approvalTitle", nil)),
			},
			"template": "orange",
		},
		"body": map[string]any{
			"elements": elements,
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func BuildInteractiveApprovalCard(title, targetID, operation, summary, deepLinkURL string) (string, error) {
	cat := i18n.ForLocale(i18n.LocaleEnUS)
	bodyText := cat.T("card.actionField", map[string]string{"action": strings.TrimSpace(operation)}) +
		"\n\n" + cat.T("card.impactField", map[string]string{"scope": strings.TrimSpace(summary)}) +
		"\n\n" + cat.T("card.taskField", map[string]string{"taskId": strings.TrimSpace(targetID)})
	btnList := []map[string]any{
		{
			"tag":  "button",
			"type": "primary",
			"text": map[string]any{"tag": "plain_text", "content": cat.T("card.approveBtn", nil)},
			"value": map[string]any{
				"targetId": strings.TrimSpace(targetID),
				"decision": "approved",
			},
		},
		{
			"tag":  "button",
			"type": "danger",
			"text": map[string]any{"tag": "plain_text", "content": cat.T("card.rejectBtn", nil)},
			"value": map[string]any{
				"targetId": strings.TrimSpace(targetID),
				"decision": "rejected",
			},
		},
	}
	if link := strings.TrimSpace(deepLinkURL); link != "" {
		btnList = append(btnList, map[string]any{
			"tag":  "button",
			"type": "default",
			"text": map[string]any{"tag": "plain_text", "content": "Open Solir"},
			"url":  link,
		})
	}
	payload := map[string]any{
		"schema": "2.0",
		"header": map[string]any{
			"title": map[string]any{
				"tag":     "plain_text",
				"content": fallbackTitle(title, "Solir Approval"),
			},
			"template": "blue",
		},
		"body": map[string]any{
			"elements": []map[string]any{
				{"tag": "markdown", "content": bodyText},
				{"tag": "column_set", "columns": []map[string]any{{"tag": "column", "elements": btnList}}},
			},
		},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func fallbackTitle(val, def string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return def
	}
	return trimmed
}
