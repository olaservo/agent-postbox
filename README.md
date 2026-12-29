# Agent Postbox

Two agents, one computer, one shared SQLite mailbox. Ask a reviewer for help and get the answer on the same MCP tool call, or leave a message for later.

![An editor calls send_request. A postbox.inbox event tells a reviewer to read the request. The reviewer replies and the editor gets the result with tasks/get.](docs/agent-postbox.svg)

- With [MCP Tasks](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks), the sender can follow progress, answer [approved questions](docs/usage.md#choose-which-questions-get-forms) and collect the result.
- With [MCP Events](https://modelcontextprotocol.io/extensions/events/overview), a subscribed worker gets a notification when mail arrives. Its host decides whether to wake it.

## Try it

With Node.js 24.15 or later, run a scripted exchange between two real MCP servers. It uses a temporary mailbox and makes no model calls.

```sh
git clone https://github.com/olaservo/agent-postbox.git
cd agent-postbox
npm ci --ignore-scripts
npm run demo
```

An editor asks a reviewer to check a release time. Watch the task pause for “Stable or preview?” and finish with the corrected time. Run `npm run demo -- --wire` to see the JSON-RPC messages.

See the [live model traces](https://huggingface.co/datasets/olaservo/agent-postbox-traces) for exchanges between Codex, Claude Code and fast-agent, including two rounds of clarification on one task.

## Connect your agents

Start with the [Codex sender plugin](docs/usage.md#install-the-sender-plugin-in-codex) and [a worker](docs/usage.md#connect-a-worker-or-another-mcp-client). To leave mail for an offline worker, set `queueOnly: true`. Clients without the extensions can [exchange messages with ordinary tools](docs/usage.md#exchange-messages-in-a-terminal).

Use a trusted account. Messages stay on disk in plain text. [Security and privacy](SECURITY.md) · [Optional SSH setup, untested across machines](SSH.md) · [MIT license](LICENSE)
