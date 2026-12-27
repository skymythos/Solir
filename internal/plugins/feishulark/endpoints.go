package feishulark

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
