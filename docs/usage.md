# Using Agent Postbox

Follow the [quick start](../README.md#quick-start) first. Run the commands below from the repository root.

## Follow one request

`npm run demo` uses the [scripted clients](../tasks-demo.mjs) with [stdio](../wire.mjs). The editor and reviewer connect to separate processes that share one database. Add `-- --wire` to inspect each exchange. Use `npm run demo:mailbox` for the original mailbox example.

| Step | Editor | Reviewer |
| --- | --- | --- |
| Start | Calls `send_request` and receives a task ID | Gets a `postbox.inbox` event and calls `read_request` with the thread ID |
| Check | Sees `working` and a message via `tasks/get` | Calls `post_progress` |
| Clarify | Sees `input_required` with a form and sends its answer via `tasks/update` | Calls `ask_question`, then gets an answer event |
| Finish | Receives the final tool result via `tasks/get` on the original task | Reads the answer and calls `reply` |

The [Tasks extension](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) tracks the sender’s call. Postbox stores the conversation and routes mail. Task IDs and thread IDs serve different purposes. A sender can resume a task after reconnecting if it kept the task ID and uses the same name and database.

- Without Tasks, or with `queueOnly: true`, the sender gets a thread receipt immediately. Use `check_reply` later. This also works if the reviewer is offline or the host has a short timeout.
- If a question has no matching form or the client lacks form support, that question completes the call with a `waiting` result. Continue the thread with `answer_question` and `check_reply`. The completed task keeps its original result.
- Declining or cancelling the form, or calling `tasks/cancel` on an active task, closes the thread. A completed reply stays final. Postbox cannot stop other processes or undo work.

## Choose which questions get forms

By default, questions come back as ordinary messages. To offer a choice on the same task, put `forms.json` beside `postbox.sqlite` before starting the sender. The demo does this in a temporary directory.

```json
{
  "Stable or preview?": ["Stable", "Preview"],
  "Which region?": ["Europe", "Americas"]
}
```

Give the worker the exact question wording to use with `ask_question`. Only the listed choices are accepted through `tasks/update`. Each task keeps its original list across restarts. A client that reconnects without form support can resume a pending form later with a compatible client.

Use non-sensitive questions only. Keep the file private and restart the sender after editing it. On upgrade, existing pending free-text forms move to ordinary mail. Finished tasks keep their results.

## Exchange messages in a terminal

Try the following commands in PowerShell or a POSIX shell. Replace ID with the returned thread ID.

```sh
echo '{"recipient":"reviewer","message":"Which section needs work?","token":"review-1"}' | node src/cli.mjs client editor send_request
echo '{}' | node src/cli.mjs worker reviewer inbox
echo '{"id":"ID","message":"The install section needs an example."}' | node src/cli.mjs worker reviewer reply
echo '{"id":"ID"}' | node src/cli.mjs client editor check_reply
```

## Install the sender plugin in Codex

Build the local marketplace on the computer that will run Codex. The generated plugin points to the current checkout and Node executable. Keep both in place. Review the generated configuration before installation.

```sh
npm run plugin -- local editor
codex plugin marketplace add ./.local/marketplace
codex plugin add agent-postbox@postbox-local
codex plugin list
```

Start a fresh chat and ask “Use Postbox to leave a request for reviewer to check the install section. Queue it for later.” Ask the reviewer to check its inbox in a separate session. For a live exchange, connect the reviewer first and ask the sender to wait for the answer. The host controls task support and timeouts.

To remove the plugin, run `codex plugin remove agent-postbox@postbox-local` and `codex plugin marketplace remove postbox-local`. Removing the plugin leaves your data intact.

## Connect a worker or another MCP client

For a reviewer using Codex, add this entry to the worker's own config.toml. Substitute an absolute path. Other MCP clients can use the same command and arguments with the stdio transport.

```toml
[mcp_servers.postbox_review]
command = "node"
args = ["/absolute/path/to/agent-postbox/src/server.mjs", "worker", "reviewer"]
```

For a sender without the plugin, use `client` and `editor` as the last two arguments instead. Both processes must use the same local data directory. Names start with a lowercase letter and can contain lowercase letters, digits, underscores and hyphens up to 40 characters.

Ask the reviewer to check `inbox`, call `read_request` for a thread and use the following tools as appropriate. Use one active worker per recipient. Reading a thread does not reserve it.

| Sender | Worker | What happens |
| --- | --- | --- |
| send_request | inbox | Stores an open request for the named recipient |
| list_requests | read_request | Finds threads and retrieves their history |
| check_reply | post_progress | Reads updates while work continues |
| answer_question | ask_question | A question pauses the thread until the sender answers |
| check_reply | reply | A final response closes the thread |

- `send_request` takes `recipient` and `message`. Set `queueOnly` for a receipt or reuse a `token` to retry the same request from the same sender.
- Other message tools take `id` and `message`. Messages can contain up to 8,000 characters.
- List tools take an optional `offset` and return up to 25 rows. History tools take `id` and an optional `after`. When `more` is true, pass the last `seq` as `after`. Reading keeps the reply in the mailbox.

## Wake a connected reviewer

Postbox exposes the [Events extension](https://modelcontextprotocol.io/extensions/events/overview) over stdio. Discover `postbox.inbox` with `events/list`. The demo uses `events/poll`. A host can also keep `events/stream` open for push delivery. No webhook or relay is required.

With [fast-agent](https://fast-agent.ai/mcp/events/), add this worker to your project configuration and substitute an absolute path. Start the interactive live interface with this server enabled.

```yaml
mcp:
  servers:
    postbox:
      command: node
      args: ["/absolute/path/to/agent-postbox/src/server.mjs", "worker", "reviewer"]
      events:
        - name: postbox.inbox
          wake: true
```

Check the subscription with `/events`. Give the reviewer a specific job and instruct it to read the thread, handle only open requests in scope, and wait after asking a question. Enabling wake can use model quota. Postbox never starts a stopped agent.

Workers receive request and answer events. Senders receive question and reply events. Each payload contains only `id` and `kind`. Progress is available through Tasks and thread history. A null cursor starts at the current end, so subscribe first and check `inbox` for earlier mail. Save the cursor and deduplicate by event ID. If the server reports `truncated: true`, rescan `inbox` or `list_requests` for missed mail. Always read the thread before acting on a replay.

## Optional extension to a second computer

To use a laptop as the sender, keep both MCP servers and the SQLite mailbox on the computer where the reviewer runs. The laptop can start the sender’s MCP server over SSH and exchange messages through that connection. The database stays on the reviewer’s computer.

The [SSH guide](../SSH.md) covers the setup and access restrictions. The automated tests exercise the local workflow. A live two-computer connection still needs verification.

## Data and trust

The default database is `~/.agent-postbox/postbox.sqlite`. Set POSTBOX_HOME to an absolute private directory to separate projects. All processes using the same mailbox need the same setting. Keep SQLite on a local disk. Stop all processes before backing up the directory or removing it.

Each role and name can make 120 MCP tool calls per calendar minute across processes sharing a mailbox. If you reach the limit, retry next minute.

Use a single trusted account. Names route messages and limit the tools a session sees. Anyone with access to the files or permission to launch arbitrary server commands can assume another role. See [security and privacy](../SECURITY.md).

## Development

Run `npm test` for mailbox and stdio integration tests. The source plugin lives under plugin/. The build writes machine-specific settings under .local/, which is ignored by Git. No global install or hosted service is needed.
