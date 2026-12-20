package i18n

import (
	"strings"
	"testing"
)

func TestImCatalogZeroCopyEmbedAndFallback(t *testing.T) {
	en := ForLocale("en-US").T("card.approvalTitle", nil)
	if en != "Solir High-Risk Approval Required" {
		t.Fatalf("unexpected en-US title: %q", en)
	}
	zh := ForLocale("zh-Hans-CN").T("card.approvalTitle", nil)
	if zh == en || zh == "" || zh == "card.approvalTitle" {
		t.Fatalf("expected zh-CN title, got %q", zh)
	}
	interp := ForLocale("en-US").T("card.approvedNotice", map[string]string{
		"actor":   "Alice",
		"channel": "feishu",
	})
	if !strings.Contains(interp, "Alice") || !strings.Contains(interp, "feishu") {
		t.Fatalf("interpolation failed: %q", interp)
	}
	fallback := ForLocale("fr-FR").T("card.approveBtn", nil)
	if fallback != "Approve & Resume" {
		t.Fatalf("expected en-US fallback for unsupported locale, got %q", fallback)
	}
	cat := ForLocale("  zh-CN  ")
	if cat.locale != LocaleZhCN || cat.T("card.approvalTitle", nil) != zh {
		t.Fatalf("unexpected Catalog for zh-CN: locale=%q title=%q", cat.locale, cat.T("card.approvalTitle", nil))
	}
}
