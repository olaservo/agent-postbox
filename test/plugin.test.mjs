import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { cpSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

test('generated plugin selects a local sender or a fixed SSH command', t => {
  const root = join(import.meta.dirname, '..')
  const dir = mkdtempSync(join(root, '.local-build-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const part of ['plugin', 'build-plugin.mjs', 'src']) {
    cpSync(join(root, part), join(dir, part), { recursive: true })
  }
  const read = file => JSON.parse(readFileSync(join(dir, '.local/marketplace', file), 'utf8'))
  const build = (...args) => execFileSync(process.execPath, ['build-plugin.mjs', ...args],
    { cwd: dir, stdio: 'pipe', windowsHide: true })
  build('local', 'editor')
  const source = read('.agents/plugins/marketplace.json').plugins[0].source.path
  const manifest = read(join(source, '.codex-plugin/plugin.json'))
  const transport = () => read(join(source, manifest.mcpServers)).mcpServers.postbox
  assert.deepEqual(transport().args, [join(dir, 'src', 'server.mjs'), 'client', 'editor'])
  assert.throws(() => build('ssh', '-oProxyCommand=invalid'))
  build('ssh', 'review-host')
  assert.equal(transport().command, 'ssh')
  assert.deepEqual(transport().args.slice(-2), ['review-host', 'agent-postbox'])
  assert.ok(transport().args.includes('StrictHostKeyChecking=yes'))
})
