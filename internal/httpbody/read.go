package httpbody

import (
	"errors"
	"fmt"
	"io"
	"net/http"
)

func Do(client *http.Client, req *http.Request, limit int64) (int, []byte, error) {
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	if resp == nil || resp.Body == nil {
		return 0, nil, errors.New("missing HTTP response body")
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	if int64(len(body)) > limit {
		return resp.StatusCode, nil, fmt.Errorf("HTTP response exceeds %d bytes", limit)
	}
	return resp.StatusCode, body, nil
}
