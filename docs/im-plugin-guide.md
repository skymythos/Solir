# Connect a messaging channel

Use the local desktop app to receive a question from a bot and send the answer back to the same conversation. Start with a private test channel and a project whose contents you can share. A message can start a real agent run and incur provider charges.

## Choose an extension

In the sidebar, open **Plugins → Extensions**. Review the requested capabilities and select **Install** for your provider. New extensions start enabled. Switch the extension off while you set up a controlled test, then open **Configure**.

| Extension | What to get from the provider | Where to limit the test |
| --- | --- | --- |
| Feishu (Lark CN) | Feishu App ID and App Secret for the same app | Enter the test chat ID in **Allowed Chat IDs**. |
| Lark (Global) | Lark App ID and App Secret from the international service | Enter the test chat ID in **Allowed Chat IDs**. |
| Slack | Bot Token (`xoxb-`) and App-Level Token (`xapp-` with `connections:write`) for a Socket Mode app | Enter the channel ID in **Allowed Channel IDs**. |
| DingTalk | Client ID and Client Secret for a Stream Mode app | Limit the bot's audience at the provider. The extension has no chat allowlist field. |

Use the credential fields in **Configure**. Solir stores secrets in the desktop keychain. **Clear** deletes the stored secret immediately. To replace a secret, enter the replacement and save.

## Test a round trip

1. Check the bot's message permissions and membership in the test chat. Review **Direct Message Policy**. For Feishu, Lark and Slack, use comma-separated IDs to limit incoming chats. Leaving the list empty allows chats beyond your test group. Leave **Allow Non-Redline Approvals from IM** off for the first test.
2. Choose **Save Configuration**, then **Test Connection**. The test uses saved values. Check the returned identity or status. If you see **Auth Error**, check the provider region, app and credentials, save and test again.
3. Enable the extension and look for **Connected**. If it stays disconnected after you fix the settings, choose **Reconnect** with the extension enabled.
4. Send the bot a harmless message in the allowed chat, for example, “Reply with only the word ready. Do not open any files.” Look for the reply in that chat and a matching conversation in Solir. Check the project and the **Replying via** indicator before discussing code.

**Default Chat ID** sets the destination for outbound notifications. The form has no project picker. For a new conversation without a configured project, Solir can select any eligible non-archived local project. Selecting a project in the sidebar does not pin incoming messages to it. If the project or audience is wrong, disable the extension before sending more requests.

## Continue privately or troubleshoot

- **Continue on this Mac.** Select **Take over locally** in the session and check that **Replying via** clears before continuing. This stops the current return route. Disable the extension to stop new incoming requests.
- **Connected but silent.** Check the bot's membership, event delivery, direct message policy and exact chat or channel ID. Send a fresh test message. Solir ignores duplicate message IDs. A connection test alone cannot check the return route.
- **A card cannot approve an action.** Handle it on the trusted desktop. When enabled, supported cards can resolve a decision or a permitted lower-risk approval. High and critical approvals require local confirmation.

Incoming text starts in read mode. Only the local host can change plugin configuration, run a plugin action or take over a session. A paired device can list plugins. For a [standalone daemon](../README.md#standalone-daemon-and-cli), `slr im list` shows that daemon's channels.

[Back to the desktop manual](user-guide.md#connect-a-messaging-channel)

## Add a provider

1. Implement the provider under `internal/plugins`. Parse configuration and translate provider messages into the shared inbound events and card actions.
2. Reuse the connection lifecycle, cancellation, public-address checks and bounded transports. Keep authorization checks at the bridge boundary.
3. Use the shared IM localization catalog. Test reconnects, duplicate and malformed events, secret handling, local takeover and rejection of sensitive approvals.
4. Run `go test ./internal/plugins/... ./internal/ws ./internal/clef` followed by the [repository checks](../CONTRIBUTING.md).
