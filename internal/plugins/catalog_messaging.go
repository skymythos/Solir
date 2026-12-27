package plugins

func builtinFeishuCatalogManifest() PluginManifest {
	return regionalManifest("feishu", "Feishu", "Feishu (Lark CN)", "Feishu (open.feishu.cn)", "cli_a1b2c3d4")
}

func builtinLarkCatalogManifest() PluginManifest {
	return regionalManifest("lark", "Lark", "Lark (Global)", "Lark International (open.larksuite.com)", "cli_global123")
}

func regionalManifest(region, label, name, service, placeholder string) PluginManifest {
	prefix := "plugin." + region + "."

	return PluginManifest{
		ID:           "solir." + region,
		Name:         name,
		Version:      "1.0.0",
		Description:  "Bidirectional outbound WebSocket bridge and CardKit 2.0 integration for " + service + ".",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:         "app_id",
				LabelKey:    prefix + "appId",
				Kind:        "text",
				Required:    true,
				Placeholder: placeholder,
			},
			{
				Key:            "app_secret",
				LabelKey:       prefix + "appSecret",
				DescriptionKey: prefix + "appSecretDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir." + prefix + "app_secret",
			},
			{
				Key:            "dm_policy",
				LabelKey:       prefix + "dmPolicy",
				DescriptionKey: prefix + "dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_chat_ids",
				LabelKey:       prefix + "allowChats",
				DescriptionKey: prefix + "allowChatsDesc",
				Kind:           "text",
				Placeholder:    "oc_chat1,oc_chat2",
			},
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "oc_chat1",
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              region + "-bridge-status",
				Title:           label + " Bridge",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound WSS long-connection status and active " + label + " return routes.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"` + label + ` Bridge"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}

func builtinSlackCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.slack",
		Name:         "Slack",
		Version:      "1.0.0",
		Description:  "Bidirectional outbound Socket Mode bridge, Block Kit cards, and channel/thread tools for Slack.",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:            "bot_token",
				LabelKey:       "plugin.slack.botToken",
				DescriptionKey: "plugin.slack.botTokenDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.slack.bot_token",
				Placeholder:    "xoxb-...",
			},
			{
				Key:            "app_token",
				LabelKey:       "plugin.slack.appToken",
				DescriptionKey: "plugin.slack.appTokenDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.slack.app_token",
				Placeholder:    "xapp-...",
			},
			{
				Key:            "dm_policy",
				LabelKey:       "plugin.slack.dmPolicy",
				DescriptionKey: "plugin.slack.dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_channel_ids",
				LabelKey:       "plugin.slack.allowChannels",
				DescriptionKey: "plugin.slack.allowChannelsDesc",
				Kind:           "text",
				Placeholder:    "C0123ABCD,D0456EFGH",
			},
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "C0123ABCD",
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "slack-bridge-status",
				Title:           "Slack Socket Mode",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound Socket Mode connection status and bound Slack threads.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"Slack Socket Mode"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}

func builtinDingTalkCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.dingtalk",
		Name:         "DingTalk",
		Version:      "1.0.0",
		Description:  "Bidirectional outbound Stream Mode bridge and ActionCard integration for DingTalk.",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:         "client_id",
				LabelKey:    "plugin.dingtalk.clientId",
				Kind:        "text",
				Required:    true,
				Placeholder: "dingxxxxxxxx",
			},
			{
				Key:            "client_secret",
				LabelKey:       "plugin.dingtalk.clientSecret",
				DescriptionKey: "plugin.dingtalk.clientSecretDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.dingtalk.client_secret",
			},
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "cid_conversation_id",
			},
			{
				Key:            "dm_policy",
				LabelKey:       "plugin.dingtalk.dmPolicy",
				DescriptionKey: "plugin.dingtalk.dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "dingtalk-bridge-status",
				Title:           "DingTalk Stream",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound Stream Mode connection status and active DingTalk ActionCard routes.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"DingTalk Stream"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}
