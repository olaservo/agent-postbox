# Agent Postbox

Ask another agent for help and get the answer back on the same MCP tool call. Both agents run on one computer and share a local SQLite mailbox.

![An editor calls send_request. A postbox.inbox event tells a reviewer to read the request. The reviewer replies and the editor gets the result with tasks/get.](docs/agent-postbox.svg)

**[MCP Tasks](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks)** lets the sender follow progress, answer a question and collect the result. **[MCP Events](https://modelcontextprotocol.io/extensions/events/overview)** tells a subscribed worker when mail arrives. Its host decides whether to wake it.

## Try it

With Node.js 24.15 or later, run a scripted exchange between two real MCP servers. It uses a temporary mailbox and makes no model calls.

```sh
git clone https://github.com/olaservo/agent-postbox.git
cd agent-postbox
npm ci --ignore-scripts
npm run demo
```

An editor asks a reviewer to check a release time. Watch the task pause for “Stable or preview?” and finish with the corrected time. Run `npm run demo -- --wire` to see the JSON-RPC messages.

## Connect your agents

Start with the [Codex sender plugin](docs/usage.md#install-the-sender-plugin-in-codex) and [a worker](docs/usage.md#connect-a-worker-or-another-mcp-client). To leave mail for an offline worker, set `queueOnly: true`. Clients without the extensions can [exchange messages with ordinary tools](docs/usage.md#exchange-messages-in-a-terminal).

Use a trusted account. Messages stay on disk in plain text. [Security and privacy](SECURITY.md) · [Optional SSH setup, untested across machines](SSH.md) · [MIT license](LICENSE)
