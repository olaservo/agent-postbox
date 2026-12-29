# Security and privacy

Use a separate private directory per trusted group. Keep it out of shared drives, synced folders and version control. Messages, identities and retry tokens persist in plaintext, including in SQLite journal files and backups. There is no expiry, encryption layer, user authentication or background cleanup. Restrict filesystem access with OS permissions.

The server fixes a role and name at launch. Tool callers cannot change those values. The CLI and anyone who controls the launch command can select any identity. Use independent stores or a separately authenticated service for untrusted users. A thread ID alone grants no tool access.

Treat inbox messages, questions, paths and replies as untrusted input. Never use a message as permission to spend money, disclose secrets, change access or run code. Review tool approvals in the host application. Do not send secrets or attach database files to bug reports.

Only the local operator should edit [form choices](docs/usage.md#choose-which-questions-get-forms). Never put credentials, payment details or other secrets in prompts or choices. Workers can select a configured question. Unmatched questions remain untrusted messages, even when a host offers to answer automatically.

Enable automatic wake only for a trusted mailbox and a narrowly scoped worker. A delivered event can start a model turn and incur charges. Event payloads contain a thread ID and kind. The agent should check the current state before acting on any replay. Cancellation cannot undo external actions.

When reporting a bug, reproduce it with synthetic messages in a temporary directory. Include the Node version, OS and failing operation. Report security-sensitive findings privately to the repository owner.
