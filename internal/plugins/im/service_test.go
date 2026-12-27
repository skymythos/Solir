package im

import (
	"context"
	"testing"
	"time"
)

func TestLateTokenCannotReplaceConfiguredAccount(t *testing.T) {
	service := NewService("https://first.example")
	started, resume := make(chan struct{}), make(chan struct{})
	done := make(chan error, 1)
	go func() {
		_, err := service.Token(t.Context(), "id", "secret", func(_ context.Context, base, _, _ string) (string, time.Duration, error) {
			close(started)
			<-resume
			return base, time.Hour, nil
		})
		done <- err
	}()
	<-started
	service.SetBaseURL("https://second.example")
	calls := 0
	fresh := func(_ context.Context, base, _, _ string) (string, time.Duration, error) {
		calls++
		return base, time.Hour, nil
	}
	if token, err := service.Token(t.Context(), "id", "secret", fresh); err != nil || token != "https://second.example" {
		t.Fatal("new endpoint token missing")
	}
	close(resume)
	if err := <-done; err == nil {
		t.Fatal("accepted a retired endpoint token")
	}
	if token, err := service.Token(t.Context(), "id", "secret", fresh); err != nil || token != "https://second.example" || calls != 1 {
		t.Fatal("fresh token was replaced")
	}
	if _, err := service.Token(t.Context(), "id", "other", fresh); err != nil || calls != 2 {
		t.Fatal("different credentials shared a token")
	}
}
