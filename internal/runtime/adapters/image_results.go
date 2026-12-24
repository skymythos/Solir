package adapters

import (
	"bytes"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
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
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 16384 || cfg.Height > 16384 || cfg.Width*cfg.Height > 24_000_000 {
		return nil
	}
	return data
}
