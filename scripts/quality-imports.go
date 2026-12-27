//go:build ignore

package main

import (
	"encoding/json"
	"go/parser"
	"go/token"
	"log"
	"os"
	"strconv"
)

func main() {
	var paths []string
	if err := json.NewDecoder(os.Stdin).Decode(&paths); err != nil {
		log.Fatal(err)
	}
	imports := make(map[string][]string)
	for _, path := range paths {
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			log.Fatal(err)
		}
		imports[path] = []string{}
		for _, spec := range file.Imports {
			target, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				log.Fatal(err)
			}
			imports[path] = append(imports[path], target)
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(imports); err != nil {
		log.Fatal(err)
	}
}
