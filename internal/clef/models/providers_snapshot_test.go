package models

import (
	"testing"
	"unicode/utf8"
)

func TestMaskAPIKeyPreviewUsesRuneBoundaries(t *testing.T) {
	if got := maskAPIKeyPreview(""); got != "" {
		t.Fatalf("expected empty preview, got %q", got)
	}
	if got := maskAPIKeyPreview("shortkey"); got != "****" {
		t.Fatalf("expected **** for 8-rune key, got %q", got)
	}
	if got := maskAPIKeyPreview("sk-1234567890abcd"); got != "sk-1****abcd" {
		t.Fatalf("unexpected ASCII key preview: %q", got)
	}

	multiByte := "\u5f20\u4e09\u674e\u56db\u738b\u4e94\u8d75\u516d\u94b1\u4e03\u5b59\u516b\u5468\u4e5d\u5434\u7565"
	got := maskAPIKeyPreview(multiByte)
	if !utf8.ValidString(got) {
		t.Fatalf("expected valid UTF-8 preview, got invalid bytes %q", got)
	}
	want := "\u5f20\u4e09\u674e\u56db****\u5468\u4e5d\u5434\u7565"
	if got != want {
		t.Fatalf("unexpected multi-byte preview: got %q want %q", got, want)
	}
}
