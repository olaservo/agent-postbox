import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { name } from './src/mailbox.mjs'

const [mode = 'local', target = 'editor', ...extra] = process.argv.slice(2)
if (extra.length || !['local', 'ssh'].includes(mode)) throw new Error('Expected local <sender> or ssh <host-alias>')
name.parse(target)
const root = join(import.meta.dirname, '.local', 'marketplace')
const plugin = join(root, 'plugins', 'agent-postbox')
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
mkdirSync(join(root, '.agents', 'plugins'), { recursive: true })
cpSync(join(import.meta.dirname, 'plugin'), plugin, { recursive: true })
const transport = mode === 'ssh'
  ? { command: 'ssh', args: ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-o', 'ConnectTimeout=10', target, 'agent-postbox'] }
  : { command: process.execPath, args: [join(import.meta.dirname, 'src', 'server.mjs'), 'client', target] }
save(join(plugin, '.mcp.json'), {
  mcpServers: { postbox: { ...transport } }
})
save(join(root, '.agents', 'plugins', 'marketplace.json'), {
  name: 'postbox-local',
  interface: { displayName: 'Local Postbox' },
  plugins: [{
    name: 'agent-postbox', source: { source: 'local', path: './plugins/agent-postbox' },
    policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity'
  }]
})
console.log(root)
