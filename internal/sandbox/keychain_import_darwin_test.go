//go:build darwin

package sandbox

import (
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseSecurityPasswordHexAndAccount(t *testing.T) {
	multiOut := "class: \"genp\"\n    \"acct\"<blob>=\"antigravity\"\npassword: 0x7B22746F6B223A2231220A7D  \"{\"tok\":\"1\"\\012}\""
	gotMultiHex, ok := parseSecurityPasswordHex(multiOut)
	if !ok {
		t.Fatalf("expected multiline hex password to parse")
	}
	rawMulti, err := hex.DecodeString(gotMultiHex)
	if err != nil || string(rawMulti) != "{\"tok\":\"1\"\n}" {
		t.Fatalf("unexpected decoded multiline secret: %q (err=%v)", string(rawMulti), err)
	}
	if acct := parseKeychainAccount(multiOut); acct != "antigravity" {
		t.Fatalf("expected account antigravity, got %q", acct)
	}

	singleOut := "    \"acct\"<blob>=\"chuntao.liao\"\npassword: \"{\"token\":\"ok\"}\""
	gotSingleHex, ok := parseSecurityPasswordHex(singleOut)
	if !ok {
		t.Fatalf("expected single-line password to parse")
	}
	rawSingle, err := hex.DecodeString(gotSingleHex)
	if err != nil || string(rawSingle) != `{"token":"ok"}` {
		t.Fatalf("unexpected decoded single-line secret: %q (err=%v)", string(rawSingle), err)
	}
	if acct := parseKeychainAccount(singleOut); acct != "chuntao.liao" {
		t.Fatalf("expected account chuntao.liao, got %q", acct)
	}
}

func TestKeychainImportScope(t *testing.T) {
	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	specs := keychainItemsForTool("claude")
	if len(specs) != 1 || specs[0].Service != "Claude Code-credentials" {
		t.Fatal(specs)
	}
	for _, id := range []string{"agy", " AGY ", "antigravity", "unknown"} {
		if HasAuthSpecForTool(id) {
			t.Fatal(id)
		}
		if _, err := layout.ImportHostAuth(t.TempDir(), "default", id); err == nil {
			t.Fatal(id)
		}
	}
	if layout.ForTool("agy").ProfileHome("default") == layout.ProfileHome("default") {
		t.Fatal("shared login home")
	}
}

func TestProfileKeychainDoesNotCreateOrFollowLinksOnSend(t *testing.T) {
	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := layout.CheckProfileKeychain("default"); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(layout.ProfileHome("default"), "Library", "Keychains")
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("unexpected keychain directory on send: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "login.keychain-db"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, dir); err != nil {
		t.Fatal(err)
	}
	if err := layout.CheckProfileKeychain("default"); err == nil || !strings.Contains(err.Error(), "invalid profile keychain directory") {
		t.Fatalf("expected linked directory rejection, got %v", err)
	}
}
