package main

import (
	"encoding/json"
	"log"
	"os"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func main() {
	keys := make(map[string][]string)
	for _, bundle := range plugins.BuiltinCatalogBundles() {
		var manifest plugins.PluginManifest
		if err := json.Unmarshal([]byte(bundle.ManifestJSON), &manifest); err != nil {
			log.Fatal(err)
		}
		for _, field := range manifest.ConfigSchema {
			keys[manifest.ID] = append(keys[manifest.ID], field.LabelKey)
			if field.DescriptionKey != "" {
				keys[manifest.ID] = append(keys[manifest.ID], field.DescriptionKey)
			}
		}
	}
	if len(keys) == 0 {
		log.Fatal("no built-in plugin translation keys")
	}
	if err := json.NewEncoder(os.Stdout).Encode(keys); err != nil {
		log.Fatal(err)
	}
}
