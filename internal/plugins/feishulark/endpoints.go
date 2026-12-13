package feishulark

import (
	"fmt"
	"net/url"
	"strings"
)

const (
	PluginIDFeishu = "solir.feishu"
	PluginIDLark   = "solir.lark"

	KeychainRefFeishuAppSecret = "solir.plugin.feishu.app_secret"
	KeychainRefLarkAppSecret   = "solir.plugin.lark.app_secret"
)

type RegionSpec struct {
	PluginID             string
	DisplayName          string
	APIBase              string
	ToolPrefix           string
	KeychainAppSecretRef string
}

var (
	RegionFeishu = RegionSpec{
		PluginID:             PluginIDFeishu,
		DisplayName:          "Feishu",
		APIBase:              "https://open.feishu.cn",
		ToolPrefix:           "feishu_",
		KeychainAppSecretRef: KeychainRefFeishuAppSecret,
	}
	RegionLark = RegionSpec{
		PluginID:             PluginIDLark,
		DisplayName:          "Lark",
		APIBase:              "https://open.larksuite.com",
		ToolPrefix:           "lark_",
		KeychainAppSecretRef: KeychainRefLarkAppSecret,
	}
)

func ValidateBaseURL(raw string, expectedDefault string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return expectedDefault, nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return "", fmt.Errorf("invalid base URL %q", raw)
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("unsupported base URL scheme %q", u.Scheme)
	}
	return strings.TrimRight(u.String(), "/"), nil
}
