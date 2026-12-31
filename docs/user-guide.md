# Solir desktop manual

An API client retries a request twice when it should stop after one retry. Start by finding the relevant code, then decide whether to make the fix yourself, ask one agent or split the work between two agents.

This guide uses the English controls on macOS in the current source tree. [Install Solir](../README.md#1-install-solir) first. Some controls depend on your release, selected agent and workspace.

| I want to… | Start here |
| --- | --- |
| Ask my first question | [Connect an agent](#connect-an-agent) · [Open a repository](#open-a-repository) |
| Change code | [Start an editing thread](#start-an-editing-thread) · [Coordinate two tasks](#coordinate-two-tasks) |
| Guide the conversation | [Include context](#include-context) · [Follow up or switch agents](#follow-up-or-switch-agents) · [Try a different answer](#try-a-different-answer) · [Set a goal](#set-a-goal) |
| Review work | [Find a task](#find-a-task) · [Handle approvals](#handle-approvals) · [Use the workbench](#use-the-workbench) · [Stage and commit](#stage-and-commit) · [Verify and merge](#verify-and-merge) · [GitHub review](#review-a-github-pull-request) |
| Reuse my setup | [Save instructions](#save-instructions) · [Choose a model provider](#choose-a-model-provider) · [Import settings or chats](#import-settings-or-chats) · [Run an automation](#run-an-automation) |
| Connect another service | [Messaging](#connect-a-messaging-channel) · [SSH and cloud](#work-on-another-machine) · [Self-hosted relay](../deploy/byo-relay/README.md) |
| Recover work | [Resume after an interruption](#resume-after-an-interruption) · [Restore archived work](#restore-archived-work) |

## Connect an agent

1. Install a [supported command-line tool](../README.md#supported-agents), such as Codex or Claude Code. In Solir, select **Connect a tool** or open **Settings → Safety & Isolation → Local Agent CLI Discovery**.
2. To connect one executable, expand **Set an executable path**, choose the tool, paste the full path to the executable and select **Connect a tool**. For example, run `command -v codex` in Terminal and use the path it prints. If it prints nothing, check the installation.
3. Alternatively, turn on discovery and choose **Re-scan Local CLIs**. Look for **Installed** beside the tool. If offered, use **Import local login** to copy your existing sign-in into Solir's isolated environment, or **Use another account** and follow the displayed Terminal instructions.
4. Return to the conversation and select the tool in the top bar. Try the read-only question below. **Installed** confirms Solir found the executable. A successful reply also checks that the account can run the selected model.

Solir keeps history locally. Your chosen tool may send prompts, code and files to its provider. Check the destination before sharing project material.

## Open a repository

1. Select **Add local project** in the sidebar. Use **Choose…** to pick the Git repository and select **Review access**.
2. Check the resolved folder and branch. Expand **Advanced settings** to review the **Coordinator**, the agent that handles the main project conversation. If the path is wrong, change it and review again. Select **Open project** when it matches.
3. Open **Project access** beside the message box and select **Read only**. Send this question.

   > Find where the API client decides to retry. Show the file, the stopping condition and the test that covers the retry count.

4. Follow the file references in the answer. Check whether the limit counts total attempts or retries after the initial request. That distinction changes the test you want to write.

Choose **Chat only** for questions that need no project files. For a blank workspace, leave the folder empty, enter a name and select **Create project**. An optional project goal becomes a saved instruction. To follow the worktree examples, use a Git repository with a commit.

## Start an editing thread

A worktree is a separate working directory for a Git branch. Use this path when you know the change you want and want to pick the agent yourself.

1. Choose **New Thread** on the project row, select an agent and set **Project access → Can edit**. This option belongs to the thread. The coordinator has its own task controls.
2. Send a bounded request such as “Limit the client to one retry after the first failure. Keep the public API unchanged and show the diff.”
3. At **Choose a starting point**, review the commit and files. If your repository has local edits, choose the baseline deliberately.

   | Starting point | What the agent gets |
   | --- | --- |
   | **Latest commit** | Committed files only. Use this for a fix independent of your local edits. |
   | **Current files** | Tracked edits and deletions, plus untracked files you explicitly include. Ignored and protected files stay out. This copy cannot be merged directly. |

4. Choose **Confirm and continue**. Open the thread in [Tasks Overview](#find-a-task) and check its branch and worktree path. If a required file is missing, check which baseline you chose before asking the agent to recreate it.

## Coordinate two tasks

Use the main project conversation when you want Solir to propose or assign the work. To follow this example, choose **Manual** before sending.

> Suggest two independent tasks. One agent should change the retry limit in the client. The other should write regression tests for a second failure and a successful retry. Keep implementation and tests in separate files.

1. Review the suggested tasks in **Overview → Threads**. Open each assignment, check its model, file access and whether it reuses a thread. Add any constraints under **Add instructions for this thread**. New editing assignments start from Git HEAD and exclude uncommitted changes.
2. Select the two tasks and choose **Start selected (2)**. To try just the tests first, select only that task. If the button is disabled, wait for the current turn to finish, check the available slots and select distinct target threads from one request.
3. Watch the tasks in **Threads**. Open a result and choose **Bring to main chat** to append the latest reply to your draft. Read and edit it before sending. The test thread can fail against the old client until you check both changes together.

**Automatic** lets Solir start tasks, check changes and attempt repairs within the project's limits. Read any verification command displayed before sending. You still confirm a merge. Choosing **Manual** or **Automatic** saves the project mode immediately. Use **Stop** to interrupt work already accepted.

To limit how much runs at once, open **Settings → Projects → Advanced settings**, check the project name, adjust **Concurrent threads** and select **Save limits**. Lowering the limit leaves active threads running. Reset a field and save to inherit its default again.

## Include context

- **Files and images.** Drop them into the message box. Check the attachments and remove anything unrelated before sending.
- **Editor selection.** Select code in an open file, then choose `/ide` from the slash menu. At **Review IDE context**, check the selected text, open file paths and recipient. Choose **Send with context** or **Send without context**. If the selection changed, cancel and review it again.
- **Dictation.** Open **Voice Input → Start Voice Capture**, speak, then choose **Stop Listening**. Correct the transcript and select **Insert Text**. Review the draft before sending. If capture is unavailable, paste or type the transcript instead.

## Follow up or switch agents

While a turn is running, type a follow-up and use the control beside Send.

| Choice | Example | What happens |
| --- | --- | --- |
| **Queue** | “After that, check timeouts.” | Waits for the current turn to end. Edit, reorder or remove it in **Queued follow-ups**. |
| **Steer** | “Leave the transport layer alone.” | Redirects the current turn when supported. A different model or reasoning level may require queuing. |
| **Side Chat** | “Why would a retry duplicate this request?” | Hover over a message in the main local chat and choose **Side Chat**. Ask in its own tab. Choose **Add to main chat** on the answer to copy it into the main draft. |

When both send behaviors are available, **⌘+Enter** switches behavior for one message. After an interruption, review waiting messages before choosing **Resume**.

For a second opinion, wait for the turn to finish. Pick another connected tool in the top bar and ask it to review the fix. Expand **Context for the next tool**, edit the handoff and check the recipient and attachments. Choose **Confirm and continue** to send or **Cancel** to reconsider. Changing the model below the draft keeps the same tool.

## Try a different answer

Wait for the run and queue to finish. Hover over a message in the full local conversation to see its actions.

- **Compare answers.** Choose **Retry** on a reply, review the model and confirm. Use the arrows under the original prompt to switch between answers and their follow-ups. Switching versions leaves files alone. Running tools again can change them.
- **Explore a different approach.** Choose **Branch chat from here** on the turn you want to keep. **Use this workspace** or **Use this worktree** shares files for reading. **Create a new worktree** copies current tracked files for editing. The branch point selects conversation history. It does not rewind the filesystem.
- **Correct a prompt.** Choose **Edit** on your message. Sending the edit replaces the reply and removes later messages in that chat. Choose **Copy as new follow-up** to preserve the original discussion.

## Set a goal

Choose `/goal` in a local conversation. Give the agent a stopping condition, such as “Find the cause of the retry failure and identify the smallest reproducing test.” Set a **Token budget** and choose **Set goal**. Solir can continue when the chat is idle and checks the budget after each turn.

Watch the goal status and token count. Choose **Pause goal** to suspend follow-ups. Saving an edit also pauses the goal. Choose **Resume goal** to continue, **Mark complete** when satisfied or **Clear goal** to stop future goal turns and keep the conversation.

## Find a task

Use **Overview → Threads** beside the main chat for a quick follow-up. Choose **Context** to inspect project files and outputs. For the whole project, open **Tasks Overview** on its sidebar row.

1. In **Threads**, switch between **Kanban** and **Grouped List**. Filter by **Needs Action** to see blockers or **Ready to Review** for results. Search by thread title, branch or CLI.
2. Select a card. Check **Overview** for the assignment and **Worktree & Diff** for the branch, directory and changed files. Choose **Open in Tab** for the conversation.
3. If a task is missing, clear the search and return to **All Active**. Check **Archived** for older work. For shared output, open **Artifacts → Preview**. Large text previews show only the first 512 KiB.

## Handle approvals

1. Open the waiting thread and select **Review Approval** when prompted. Read the command or destination, affected files and scope. For the retry example, a request to publish a branch deserves separate scrutiny from a request to run tests.
2. Choose **Allow once** for a single action or **Reject** and explain what the agent should do instead. If a confirmation fails, check whether the request is still pending before trying again.
3. When available, **Always allow** remembers the exact action for this runtime in this thread. **Always allow this host** applies to the host across local projects. Use **Settings → Agent permissions → Trust records → Revoke** to withdraw a saved permission. Review **Activity Log** for earlier decisions.

Project scripts have their own controls. Open **Settings → Project Rules**, choose **Reload** and inspect the command in `solir.yaml`. Only choose **Approve** for a script you trust. **Test** executes the rule and reports its exit status. Review a changed script again before running it.

## Use the workbench

In the top bar, choose **Toggle Workbench** or **Show tabs**. Open **New workbench tab** (+) and use **More tools and shortcut options** for additional choices. Right-click a tab to **Pin to sidebar** or **Pop out window** where available. Use **Dock back** to return it and **Split View** to see chat alongside the tool.

| Tool | Try it on the retry fix |
| --- | --- |
| **Files** | Open the client file. In a writable copy, edit the retry limit and select **Save**. Check the saved lines in **Changes**. |
| **Terminal** | In an editing thread, open a sandboxed terminal. Run `pwd` and `git status --short --branch` to check the directory and branch, then run the project's focused test command. If no worktree exists, send a **Can edit** request to create one. |
| **Browser** | Open the app's preview URL and reproduce the failed request. Use a sandbox preview for temporary site data. Closing the preview clears its site data. Check the profile before signing in. |
| **Changes** | Compare the client and test changes. **View changes** on an earlier reply opens that turn's saved diff. Use **This turn → Open current changes** to see what is on disk now. |
| **Sources** and **Outputs** | Filter by name or path. Choose **Show in conversation** to see why the agent opened a file or produced a result. |
| **Background processes** | Choose **Refresh processes** and inspect the command and output. Use **Stop process** on the specific test server you started. If the list is unavailable, check the original terminal before restarting anything. |

### Jump from a call to its definition

Open **Settings → Code Navigation**. Enable navigation for the project and language. Under **Registered servers**, choose **Register local server**, select the language and choose a trusted installed program outside the project folder or enter its absolute path. Confirm with **Register local server**.

Open the client file in the local workspace copy. Right-click the retry function and choose **Go to Definition** or **Find usages**. If results are stale, refresh them after saving the file. If the server is missing, check the registration and the project and language switches.

## Stage and commit

For a local commit on an independent thread's branch, open **Changes** in its writable worktree.

1. Under **Unstaged**, select **File actions → Stage file** or use **Stage hunk** (+) for a single block. If hunk controls are missing, refresh the current diff and turn off **Hide white space**, **Hide imports** and **Load full files**.
2. Inspect **Staged**. **Unstage hunk** keeps the edit on disk. **Revert hunk** discards it after confirmation.
3. Open **Git actions → Commit**. Verify the branch and file count, enter a message, leave **Include unstaged changes** unchecked and choose **Commit**. If the files changed during review, choose **Review current changes** and check the selection again.
4. Check the new commit with `git log -1 --oneline` in that worktree. A local commit leaves the remote branch unchanged.

## Verify and merge

For coordinated edits, return to the main conversation to check the combined result. For a completed independent editing thread, copy its branch name from **Worktree & Diff** and run the verification command in the main conversation.

1. Check that the repository's `solir.yaml` defines `scripts.verify`. For example, a project whose test command is `npm test` can use this configuration. If `scripts` already exists, add only the `verify` line beneath it.

   ```yaml
   scripts:
     verify: "npm test"
   ```

2. For the independent thread, choose **Read only** in the local coordinator and send `/verify fix/retry`, replacing `fix/retry` with the actual branch. Review any command approval. In **Manual**, messages request task suggestions, so switch modes before using this command.
3. Expand **Local checks passed** to inspect the exact commit, target branch, files and command. If tests failed, open the failure, fix the cause and verify again. If **Needs inspection** appears, recheck the files and target before rerunning verification.
4. Choose **Confirm merge** only if you want that commit applied to the displayed local target. Check the resulting commit and target in the conversation. Remote pull request checks and publication are separate.

## Review a GitHub pull request

1. Open the local thread for a branch with an existing GitHub pull request. Choose **Pull request** in the workbench. Check the repository, PR number, source branch and target. If loading fails, check the GitHub origin, CLI sign-in and network connection.
2. Open **Checks** and inspect a failing job. Choose **Add failed checks to chat** to prepare a question for the agent. Review the attached checks and add a constraint such as “Reproduce the failure before editing.” Send when ready.
3. Review **Files changed** and **Activity**. On a review comment, **Add to chat** adds context to your draft. **Reply → Post reply** publishes your text to GitHub. If posting is unconfirmed, refresh the discussion before sending again.

## Save instructions

Open **Settings → Projects** for the active project. Under **Project instructions**, enter a durable preference such as “Every retry change needs a test for an exhausted retry budget.” Choose **Save instructions**. Reopen the project settings to check the saved text. If another window changed it, copy your draft before reloading, then reconcile the two versions. Instructions grant no additional permissions.

For a reusable review role, open **Role → New role…** by the message box. Name it “Retry reviewer” and enter “Check retry limits, duplicate writes and timeout handling” under **System Prompt**. Choose **Save role**, then select it under **Role** in the thread. Check that your chosen tool and access level are still correct. Select **No role** to stop applying it.

For one Codex conversation, choose `/memories` before the first turn. **Use memories** controls whether existing memories can inform the chat. **Generate memories** controls whether the chat can contribute to later memories. Choose **Done** and check the confirmation. Some choices lock after the conversation starts.

## Choose a model provider

Skip this step to keep using your CLI account. A custom provider receives requests routed to it and may bill for them.

1. Open **Settings → Models & Engines → Add Model Provider**. Select the provider type, enter a display name, the provider's endpoint URL and API key, then choose **Save & Connect**.
2. Under **Available Models**, enable the model for the intended assistant. If the list is empty, check the endpoint and API format, then choose **Sync**.
3. Under **Assistants**, choose the enabled provider for that assistant and select a default model. Check the model in a new conversation and send a short, non-sensitive question. Switch the assistant back to **Local Account** to use its own login again.

## Import settings or chats

Select the destination project first. Allow local discovery in **Settings → Safety & Isolation** only if you want Solir to scan installed tools. Open **Plugins → Import Setup**.

| To bring in… | Preview with | Apply with |
| --- | --- | --- |
| Instructions, skills, tools and scripts | **Scan Local Setup** | **Import Selected** |
| Earlier agent conversations | **Scan CLI History** | **Import Selected Sessions** |

**An empty selection includes every candidate that has not yet been imported.** To import a subset, explicitly check the items you want. To cancel, leave without pressing either import button. Review warnings and the imported count. Inspect **Plugins → Skills & Tools** for registered tools and **Project Rules** for scripts requiring approval.

## Run an automation

1. Open **Automations → New Automation**. Enter a name, select one project under **Scope** and choose the **CLI Engine**.
2. Choose **Manual** under **Trigger**. Enter “Summarize the last commit without changing files” as the prompt. Leave **Run Condition (Optional)** empty and set **Max Parallel Runs** to 1.
3. Select **Create Automation**, then **Run** on its card. Open **History** to check the status. **Started** means the request was dispatched. Open the corresponding `[Auto]` conversation to read the result.
4. If you add a run condition and see **Skipped (No Changes)**, check the command and exit status. A command error can also skip a run. Edit the automation, select **Save Changes** and repeat the manual test before relying on another trigger.

## Connect a messaging channel

For Feishu, Lark, Slack or DingTalk, follow the [messaging guide](im-plugin-guide.md). It covers provider credentials, a private test message, reply destinations and taking over a session locally.

## Work on another machine

Choose the connection based on where the work should run.

### Your own SSH host

1. Check that the remote account can reach its `solird` socket at `.solir/run/solird.sock`. Verify the host key with the server administrator and use a matching entry in your `known_hosts` file.
2. In **Settings → Remote & Devices → Remote Machines (SSH)**, enter a label, host and username. Set the key and `known_hosts` paths if needed. Select **Add Machine → Connect**. Resolve any host verification error before continuing.
3. In a new conversation, open **This Computer** and select the connected machine. Check its label before sending. Active conversations keep their location. Start another chat to switch back, then use **Disconnect** to close the tunnel.

### A SkyMythos cloud workspace

Open **Settings → Cloud Connector**. Enter the **Cluster URL** and one-time **Pairing Code** from the Web Console. Check the destination and select **Pair & Connect**. Wait for **Online** and choose the cluster in a new conversation. Where available, **Authorize Directory** separately grants access to a local folder. Review the path carefully. Use **Revoke** to withdraw folder access or **Unpair** to remove the pairing.

### Peer connectivity

If you are investigating connectivity between devices across networks, see [Self-host an iroh relay](../deploy/byo-relay/README.md). Check the companion support notes before deploying. SSH and Cloud Connector use separate setup paths.

## Resume after an interruption

| What you see | What to do |
| --- | --- |
| **Delivery unconfirmed** | Open the queued message and select **Check delivery**. Review the conversation before **Send again** to avoid duplicating work. |
| **Local service disconnected** | Copy unsent text before quitting and reopening Solir. Check the last reply, active processes and changed files before resubmitting. |
| **Work to inspect** in **Settings → Projects** | Choose **Review**. Inspect the original thread and worktree. Choose **I confirmed the work stopped** only after checking it actually stopped. Recording a review does not restart or verify the change. |

## Restore archived work

Open **Settings → Archive**, choose **Archived Projects** or **Archived Quick Chats**, then **View** the item. Select **Restore** to bring it back to the sidebar. Avoid **Clear All** when looking for a missing chat. Permanent deletion can remove history and associated worktrees.

[Back to the manual index](#solir-desktop-manual) · [Standalone daemon and CLI](../README.md#standalone-daemon-and-cli)
