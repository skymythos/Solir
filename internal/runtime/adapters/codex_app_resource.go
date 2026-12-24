package adapters

import (
	"context"

	"encoding/json"
	"errors"

	"time"
)

type appRequest struct {
	Thread      string `json:"threadId"`
	Server      string `json:"server"`
	URI         string `json:"uri"`
	Environment string `json:"environmentId,omitempty"`
	Origin      string `json:"originCallId"`
	Connector   string `json:"connectorId,omitempty"`
}
type appRead func(*codexItemPayload, string) (AppResource, error)
type appMetadata struct {
	URI       string `json:"resourceUri"`
	Connector string `json:"connectorId"`
}

func appReader(ctx context.Context, worker *codexWorker, thread string) appRead {
	return func(item *codexItemPayload, uri string) (AppResource, error) {
		request := appRequest{Thread: thread, Origin: item.ID, Server: item.Server, URI: uri, Environment: item.Environment, Connector: item.AppContext.Connector}
		readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		raw, err := worker.call(readCtx, "mcpServer/resource/read", request)
		if err != nil {
			return AppResource{}, err
		}
		var reply struct {
			Origin   string        `json:"originCallId"`
			Contents []AppResource `json:"contents"`
		}
		if len(raw) > 2*maxAppBytes || json.Unmarshal(raw, &reply) != nil || reply.Origin != "" && reply.Origin != item.ID {
			return AppResource{}, errors.New("app result unavailable")
		}
		for _, resource := range reply.Contents {
			if resource.URI == uri {
				return resource, nil
			}
		}
		return AppResource{}, errors.New("app resource changed")
	}
}
func loadAppResource(item *codexItemPayload, out AppResult, read appRead) (AppResource, bool) {
	uri := firstNonEmpty(item.AppUI.URI, item.AppContext.URI, item.ResourceURI)
	if embedded, ok := embeddedResource(out, uri); ok {
		return embedded, true
	}
	if read == nil || item.ID == "" || item.Server == "" || !uiResourceURI(uri) {
		return AppResource{}, false
	}
	r, err := read(item, uri)
	return r, err == nil && r.URI == uri
}
func attachApp(ev *CanonicalEvent, item *codexItemPayload, parsed *parsedTurnRequest) {
	if ev.IsError || len(item.Result) > 2*maxAppBytes {
		return
	}
	var out AppResult
	if json.Unmarshal(item.Result, &out) != nil || out.Failed {
		return
	}
	r, ok := loadAppResource(item, out, parsed.readApp)
	if !ok {
		return
	}
	parsed.apps.AttachApp(ev, r, item.Arguments, out, parsed.scrub)
}
