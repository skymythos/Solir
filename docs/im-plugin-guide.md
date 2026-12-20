# IM channel guide

Configure Feishu, Lark, Slack or DingTalk in plugin settings. Choose the default project, supply the provider's credentials and test the connection before enabling delivery. The desktop keeps credentials in its vault. The plugin configuration holds references. Use `slr im list` to check channel status.

## Conversation ownership

The daemon routes incoming text through `internal/clef/im_bridge.go`. The bridge index records message IDs and returns replies to the bound conversation. Each inbound prompt starts in read mode. Taking over a session on this device stops its active return route. Check the destination before sharing any project material.

A card can resolve a decision gate or a permitted lower-risk approval. High and critical approvals always require the trusted client. Only the local host can change plugin configuration, run a plugin action or take over a session. A paired device can list plugins.

## Add a provider

1. Implement the provider under `internal/plugins`. Parse configuration and translate provider messages into the shared inbound events and card actions.
2. Reuse the connection lifecycle, cancellation, public-address checks and bounded transports. Keep authorization checks at the bridge boundary.
3. Use the shared IM localization catalog. Test reconnects, duplicate and malformed events, secret handling, local takeover and rejection of sensitive approvals.
4. Run `go test -race ./internal/plugins/... ./internal/ws ./internal/clef` followed by the [repository checks](../CONTRIBUTING.md).
