# Optional SSH transport

The laptop can launch SSH as the MCP client transport. The server and database stay on the host. This requires an existing, verified SSH setup. The plugin builder does not configure SSH, create accounts, transfer files, start workers or change firewalls.

1. Install this repo and its locked dependencies on the host. Run the worker there and verify a local conversation first.
2. Have the host administrator bind a dedicated key to one fixed command such as `/usr/bin/node /opt/agent-postbox/src/server.mjs client editor`. Use trusted absolute paths, a non-admin account, a fixed private mailbox and no client-controlled arguments. Disable shell, PTY and forwarding access for this account. The server must ignore the requested command and run only the fixed command. Verify restrictions on your specific SSH implementation before use.
3. On the laptop configure a dedicated SSH alias such as `review-host`. Pin the host key after independent verification. Use the intended key and avoid interactive prompts. Keep login banners and diagnostics off stdout.
4. Run `npm run plugin -- ssh review-host` on the laptop. Review the generated .mcp.json. Install the generated marketplace as described in the README. If changing modes, remove the old cached plugin and reinstall.
5. Send a synthetic request, verify it in the worker inbox, reply and retrieve it from a fresh client session. Check that an unrelated worker cannot open that thread.

The generated command requests `agent-postbox` over SSH. It does not upload the local server or send credentials in tool arguments. A dropped connection can leave delivery uncertain. Check list_requests or retry with the same token. No laptop queue is created. A laptop path is not a file transfer.

The repository tests cover local stdio, not a deployed SSH service. Keep the mailbox on the host's local filesystem.

References: [OpenSSH server settings](https://man.openbsd.org/sshd_config#ForceCommand) and [Windows OpenSSH configuration](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh-server-configuration).
