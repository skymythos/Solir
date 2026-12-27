package adapters

import (
	"bytes"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
)

const (
	maxImageEdge   = 16384
	maxImagePixels = 24_000_000
)

const maxGeneratedImage = 5 << 20

type ImageProvider interface {
	GeneratedImage(data []byte) []byte
}

type ImageResults struct{}

func (ImageResults) GeneratedImage(data []byte) []byte {
	if len(data) == 0 || len(data) > maxGeneratedImage {
		return nil
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxImageEdge || cfg.Height > maxImageEdge || cfg.Width*cfg.Height > maxImagePixels {
		return nil
	}
	return data
}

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
