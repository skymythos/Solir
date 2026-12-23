# Window and session navigation

Select affected checks using [the workflow](../../../../docs/workflow.md). Use `bash .agents/skills/verify-solir/scripts/prove-solird-live.sh` to check the local daemon. The idle tool relay must stay closed until it has a valid grant.

## Isolated tests

- `packages/stave/src/workspaceTabs.test.ts` checks local tab operations, opener focus, out-of-order reads and edits during a save.
- `packages/ui-react/src/__tests__/ade-v1-workspace.test.tsx` checks keyboard navigation, explicit pins, separate drafts, panel sizing and restoration from storage.
- `apps/canvas/src/DetachedTabView.test.tsx` checks the resource and session in the receiving window. Exercise redocking with a real Tauri child view and verify that its navigation history survives.
- `go test -run SessionWorkspace ./internal/clef` exercises the same relative path in two Git worktrees and checks the root stays unchanged.

## Desktop walkthrough

Use a test project with two sessions. Keep the system keychain settings unchanged. Never reset a keychain for a test.

1. Open a file from Changes in the first session. Edit it and preview a second file. Open Changes in the other session and enter a different draft. Return through the pinned section and check the file, draft and highlighted row.
2. Use the resize handles and the arrow keys. Narrow the window and widen it again. Repeat after deliberately hiding the panel. Only the automatic collapse should reopen.
3. Detach a clean tab. Check the new window has a generic URL, the original waits for confirmation, and closing the window restores the same target. Compare the PTY or browser instance ID on both sides.
4. Reopen the window with its saved layout. Check that previews and draft bodies were omitted and expired resources do not start processes.

Keep the daemon summary, formal log and inspected screenshots under the verification evidence directory. Record simulated window checks separately from native checks.

## Local thread and runtime handoff

Use a disposable copy of the Solir checkout. Run `bash scripts/solir-magpie.sh` for the local subscription route with Magpie, Claude Code and Codex installed. The launcher imports access only into a dedicated Magpie home. Check that only the loopback listener for this run opens on port 3425 and that quitting Tauri closes it.

1. Inspect a project before registration. Opening a project or a fresh draft must not start an agent. Check the Coordinator, ordinary draft and standalone conversation separately.
2. Give one tracked file different staged and working contents. Record the original index digest. Start with a read turn. Select write, cancel once, then confirm the current baseline and an explicit set of untracked files. Check the thread directory, baseline revision and the original index independently.
3. Ask Claude Code to edit a regression test and reserve an extra assertion for the next reviewer. Select Codex on the same thread. Cancel the first review, reopen it and check its file list, constraints and editable text. Continue without repeating the assertion. Verify the change in the same file and run the test. Switch back to Claude for review. Attempt an unavailable runtime and verify the last successful runtime survives a restart.
4. Scroll up by 6 and 12 pixels while the answer is streaming, then scroll the diff independently. Confirm that the main reading position does not jump to the end. Return to the bottom manually and by button. Check `conversation-timeline.test.tsx` and the desktop viewport separately.
5. Verify native one-time approvals reject repeated challenges, expired replies and project-wide grants. Stop a pending turn and wait for acknowledgement before starting another writer. Check that merging, deleting a project copy and implicit dispatch do not run.

## Verified coordinator changes

Set the named script `scripts.verify` in the project's solir.yaml to a test command that works on a clean, read-only checkout. A local host can approve an untrusted script for one batch or explicitly remember that script when permitted. Check the Coordinator after dispatching two edits from HEAD. A failing assertion should return to the responsible thread. Check for a new review and test run before the merge action appears. Two repairs are the limit. Confirm the test command, changed paths and target in the expanded card, then restart the app and verify that the card is restored.

The local-only `CLEF_OP_SESSION_MERGE` requires the exact verified commit on the project coordinator. Run `go test ./internal/clef ./internal/projects -run 'Verification|OnlyLocalCoordinator|PrepareCollectMerge'` for rejected, stale, replayed and accepted requests. Confirm merges only in disposable test repositories. Without a verify script, only the review is available.

From the local Coordinator, use `/verify` to review and test a retained direct child branch named `feature/solir-verify-*`. Specify the exact branch when several match. A recovered branch has no workers to repair it. Changing the command, candidate, target or a touched path must block confirmation. Check that unrelated local edits survive, the card clears and the merge receipt stays visible after restart.

For automatic dispatch, verify that the composer displays the complete command before sending. Batch consent must be local and bound to the displayed script digest. Strict mode, changed commands, other MCP tools and inactive coordinator runs must not reuse it. A successful edit turn that produced no changes can retry once in its original thread. A denial or execution error must stop the batch. The two review and test repairs remain available after an empty delivery.

Solir sets `quality_gate: required`. The macOS developer launcher `bash scripts/solir-magpie.sh` starts a private runner bound to this checkout. The project configuration response carries `require_quality_gate`. Confirm that the composer discloses native execution before submission, including for a previously trusted script. The fresh batch consent covers the displayed script plus the local gate. Strict mode still prompts.

Exercise Go and React changes together. The sandboxed script first verifies the clean commit. The runner then applies the exact changed blobs, deletions and file modes over non-overlapping local sources. Go tests and Swift tests run with the developer's account permissions in a disposable checkout with a separate home. Only use this workflow for trusted development code. Go static analysis, UI, Rust and formal checks use a separate Seatbelt snapshot and the public Go vulnerability database downloaded by the runner. Check protected paths, symlinks, missing dependencies, stale revisions, failed checks and overlapping local edits. Each must prevent a merge offer. Inspect `.solir-verify-evidence/quality/<commit>.log` and match the verified commit before confirmation.

## Conversation history, side chats and turn review

Use a disposable local project and a verified independent copy. Record the original checkout, the current copy, session IDs, revisions and selected turn. For native desktop input use the private display and background input preflight. Label headless Canvas and controlled provider evidence separately.

1. Create more than 100 blocks and restart the daemon. Continue from the last completed turn with the same local Codex account and scope. Inspect the method names and count submitted prompts without recording credentials. Verify a different account or mismatched native tip cannot resume that thread. Scroll to the top twice. Check the first visible block and its offset survive prepending a page. Retry a failed read, then switch conversations during a read.
2. Edit an earlier prompt containing an attachment. Exercise composition, Shift+Enter, Escape and cancel. Leave another draft in the composer. Review the warning about later messages and files. Change the history from another client before confirming. Check that a stale revision cannot replace the new turn. Confirm against fresh history, reload and verify a single accepted prompt, preserved filename, missing superseded replies and unchanged file contents. Repeat with Retry and with a pending follow-up.
3. Branch from an older answer and use `/fork` at the tip. Try cancel, reuse of the current directory and creation of an independent copy. Compare parent and child transcripts, read permissions and checkout paths. The copied history ends at the selected turn. A new independent copy contains the tracked changes in the source worktree. Request editing from a linked child. Check the directory and branch in the preview, then change a file in the parent. The original confirmation must fail. Review again and confirm that the new copy has the expected content. The parent stays selected when cancelling a branch.
4. Open two side chats from the same conversation using `/side` and the tab menu. Switch focus, add an attachment and leave three distinct drafts. Answer a question, reject an approval and stop an active child. Move a queued follow-up into another side chat, reconnect and check exactly one owner. Finish a response in a hidden tab, check its unread state and insert the answer into the main draft without sending. Rename, close, reopen from the summary and reload. Archive the child and check that an expired tab offers a fresh conversation. Check the unsaved temporary tab warning separately.
5. Edit the same file in two consecutive turns and add a third, unsaved change on disk. Open Last Turn, the earlier message's changes, a file link and both sides of a hunk. Check the exact saved text, line, source label and absence of write actions. Return to live changes. Reopen an inherited snapshot in a branch, then make the original checkpoint unavailable. The historical link must never show the current file. Repeat the narrow layout and keyboard paths with Chinese and English labels.

Run `pnpm exec vitest run packages/stave/src/continuity.test.ts packages/ui-react/src/__tests__/composer-wave3.test.tsx packages/ui-react/src/__tests__/workbench-launcher.test.tsx` and `go test -count=1 -run 'Test(Branch|Side(Chat|Context)|Native(Binding|Continuation)|HistoryRewrite|VersionedPage|RevisePrompt|TurnSnapshot|CodexCold)' ./internal/clef ./internal/sessionlog ./internal/runtime/adapters`. Check the Clef lifecycle and trust models when changing history or queue transitions.

## Workspace tools on a local desktop

Use two temporary projects with the same display name and a verified independent copy in each. Keep the main checkouts unchanged. Run the desktop steps on a private display as described in the live verification skill. Record the selected session, current path, resulting tab and any denied actions.

1. Open Terminal and add the other copy in Source directories. Check `CLEF_OP_TERMINAL_SOURCES` lists the folder names, omitting main checkouts, remote projects and invalid copies. Use Option or Alt plus the second number in an untouched prompt. Verify the same tab now reports the second directory with `pwd`. Type before switching and confirm the input stays with the first shell. Remove an active directory, dismiss the warning and confirm the shell stays open. A new terminal must use a remaining source. Check that agents and paired peers cannot list, read or write the linked terminal.
2. From an open local file, select a language server already installed outside the workspace. `CLEF_OP_NAVIGATION_SETTINGS` must require explicit registration and leave the binary intact on removal. With the network disabled, use F12, Shift+F12, reference filters, Back and Forward. Cancel a pending lookup by switching documents and by pausing navigation. `CLEF_OP_CODE_NAVIGATION` must ignore stale results, reject paths outside the copy and stop paused workers. Verify a missing runtime leads to local setup without downloading anything.
3. On the temporary host, install and enable the Data Explorer plugin. Open a JSON file. Test returning to the built-in viewer before permission, a one-time grant and a persistent grant on a CSV file. Check that `CLEF_OP_FILE_VIEWER` requires another decision after changing the plugin or the pending file. Sort and filter the CSV, then set the built-in viewer as default and reopen it. Revoke the plugin while a view is active. Check that the original file and draft remain intact.
4. Run `go test -count=1 -run 'Test(TerminalSources|PTYLinked|PTYInputWins|CodeNavigation|Offline|Viewer|FileViewer)' ./internal/clef ./internal/sandbox ./internal/navigation ./internal/plugins`. Record real server tests separately using only local executables explicitly provided to the test process.
