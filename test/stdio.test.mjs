import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

async function start(t, home, role, actor) {
  const proc = spawn(process.execPath, [join(import.meta.dirname, '../src/server.mjs'), role, actor], {
    env: { ...process.env, POSTBOX_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true
  })
  const closed = once(proc, 'close')
  t.after(async () => { proc.kill(); await closed })
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function rpc(method, params) {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const response = JSON.parse((await lines.next()).value)
    assert.equal(response.id, id)
    assert.ok(!response.error, JSON.stringify(response.error))
    return response.result
  }
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'postbox-test', version: '1' } })
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const tools = (await rpc('tools/list', {})).tools.map(tool => tool.name)
  return {
    tools,
    async call(name, args = {}) {
      const reply = await rpc('tools/call', { name, arguments: args })
      assert.ok(!reply.isError, reply.content[0].text)
      return JSON.parse(reply.content[0].text)
    },
    async stop() { proc.stdin.end(); await closed }
  }
}

test('MCP clients can disconnect and retrieve a later response', { timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'postbox-stdio-'))
  const processes = []
  t.after(async () => {
    for (const close of processes) await close()
    rmSync(dir, { recursive: true, force: true })
  })
  const launch = (role, actor) => start({ after: fn => processes.push(fn) }, dir, role, actor)
  const client = await launch('client', 'editor')
  assert.ok(!client.tools.includes('reply'))
  const { id } = await client.call('send_request', { recipient: 'review', message: 'Café\n📝' })
  await client.stop()
  const worker = await launch('worker', 'review')
  assert.ok(!worker.tools.includes('send_request'))
  assert.equal((await worker.call('inbox'))[0].latest, 'Café\n📝')
  const next = await launch('client', 'editor')
  await worker.call('ask_question', { id, message: 'Which section?' })
  await next.call('answer_question', { id, message: 'Appendix' })
  assert.equal((await worker.call('read_request', { id })).events.at(-1).message, 'Appendix')
  await worker.call('reply', { id, message: 'Reviewed' })
  assert.equal((await next.call('check_reply', { id })).events.at(-1).message, 'Reviewed')
})
