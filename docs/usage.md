# Using Agent Postbox

Follow the [quick start](../README.md#quick-start) first. Run the commands below from the repository root.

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

Start a fresh chat and ask “Use Postbox to ask reviewer which section needs work.” The plugin queues the request and returns an ID. A worker must separately check its inbox. The plugin never starts an agent, runs a shell command from a message or polls in the background.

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

Every message tool takes `id` and `message` except `send_request`, which takes `recipient`, `message` and an optional retry `token`. Reuse a token only for the same request from the same sender. Message text is limited to 8,000 characters. List tools take an optional offset and return up to 25 rows. History tools take an id and an optional after sequence number. When `more` is true, pass the last `seq` as `after`. Reads never consume replies.

## Optional extension to a second computer

To use a laptop as the sender, keep both MCP servers and the SQLite mailbox on the computer where the reviewer runs. The laptop can start the sender’s MCP server over SSH and exchange messages through that connection. The database stays on the reviewer’s computer.

The [SSH guide](../SSH.md) covers the setup and access restrictions. The automated tests exercise the local workflow. A live two-computer connection still needs verification.

## Data and trust

The default database is `~/.agent-postbox/postbox.sqlite`. Set POSTBOX_HOME to an absolute private directory to separate projects. All processes using the same mailbox need the same setting. Keep SQLite on a local disk. Stop all processes before backing up the directory or removing it.

This is a single trust domain. Names route messages and limit the tools a session sees. Anyone with access to the files or permission to launch arbitrary server commands can assume another role. See [security and privacy](../SECURITY.md).

## Development

Run `npm test` for mailbox and stdio integration tests. The source plugin lives under plugin/. The build writes machine-specific settings under .local/, which is ignored by Git. No global install or hosted service is needed.
