package adapters

type PromptImage struct {
	MIME string
	Data string
}

func acpContent(prompt string, images []PromptImage, supported bool) []acpPromptPart {
	parts := []acpPromptPart{{Type: "text", Text: prompt}}
	if !supported {
		return parts
	}
	for _, img := range images {
		parts = append(parts, acpPromptPart{Type: "image", Data: img.Data, MimeType: img.MIME})
	}
	return parts
}

func claudeContent(prompt string, images []PromptImage) any {
	if len(images) == 0 {
		return prompt
	}
	parts := []map[string]any{{"type": "text", "text": prompt}}
	for _, img := range images {
		parts = append(parts, map[string]any{"type": "image", "source": map[string]string{"type": "base64", "media_type": img.MIME, "data": img.Data}})
	}
	return parts
}
