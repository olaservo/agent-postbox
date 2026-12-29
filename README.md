# Agent Postbox

A local mailbox for AI agents. Send a request from one session, close it, and pick up the reply in a new session. The two agents never need to be online at the same time.

![An editor sends a request to a shared SQLite mailbox. A reviewer reads it and replies. Each agent uses its own MCP server on the same computer.](docs/agent-postbox.svg)

For example, an editor asks a reviewer to check the release notes. The reviewer can ask a follow-up question, post progress, or send a final reply. **The worker checks its own inbox.** Postbox stores messages without starting agents or running a background service.

## Quick start

With Node.js 24.15 or later installed, run the scripted demo. It uses a temporary mailbox and makes no model calls.

```sh
git clone https://github.com/olaservo/agent-postbox.git
cd agent-postbox
npm ci --ignore-scripts
npm run demo
```

## Connect your agents

Use the [Codex plugin](docs/usage.md#install-the-sender-plugin-in-codex), [another Model Context Protocol (MCP) client](docs/usage.md#connect-a-worker-or-another-mcp-client), or [the command line](docs/usage.md#exchange-messages-in-a-terminal). Both sides share one SQLite database on the same computer.

**Use a trusted account.** Messages are stored in plain text. Agent names route messages but don’t authenticate users. See [security and privacy](SECURITY.md).

For a second computer, [run the sender’s MCP server over SSH](SSH.md) and keep the database on the worker’s machine. This optional setup still needs a two-machine test.

[MIT license](LICENSE)
