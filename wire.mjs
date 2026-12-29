// Small 2026-07-28 stdio client for the example and integration tests.
// Calls are sequential. No server mocks or model credentials.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

export const capabilities = {
  extensions: { 'io.modelcontextprotocol/tasks': {}, 'io.modelcontextprotocol/events': {} },
  elicitation: { form: {} }
}

export function connect(home, role, actor, trace = () => {}) {
  const proc = spawn(process.execPath, [join(import.meta.dirname, 'src/server.mjs'), role, actor], {
    env: { ...process.env, POSTBOX_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true
  })
  const closed = once(proc, 'close')
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  let id = 0
  function send(method, params = {}, caps = capabilities) {
    const request = { jsonrpc: '2.0', id: ++id, method, params: { ...params, _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'postbox-example', version: '0.2.0' },
      'io.modelcontextprotocol/clientCapabilities': caps
    } } }
    trace(role, request)
    proc.stdin.write(JSON.stringify(request) + '\n')
    return id
  }
  async function next() {
    const guard = setTimeout(() => proc.kill(), 10000)
    try {
      const line = await lines.next()
      if (line.done) throw new Error('Postbox closed before replying')
      const response = JSON.parse(line.value)
      trace(role, response)
      return response
    } finally { clearTimeout(guard) }
  }
  async function rpc(method, params, caps) {
    const expected = send(method, params, caps)
    const response = await next()
    if (response.id !== expected || response.error) throw new Error(JSON.stringify(response))
    return response.result
  }
  return {
    send, next, rpc,
    tool: (name, args = {}, caps) => rpc('tools/call', { name, arguments: args }, caps),
    poll: (cursor = null, options = {}) => rpc('events/poll', { name: 'postbox.inbox', arguments: {}, cursor, ...options }),
    async close() {
      proc.stdin.end()
      const guard = setTimeout(() => proc.kill(), 2000)
      try { await closed } finally { clearTimeout(guard) }
    }
  }
}
