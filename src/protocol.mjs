import { MissingRequiredClientCapabilityError, ProtocolError } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { TASKS_EXTENSION_ID } from '@modelcontextprotocol/server/ext/tasks'
import { callsPerMinute } from './mailbox.mjs'
import { supportsForms } from './extensions.mjs'

const version = 'io.modelcontextprotocol/protocolVersion'
const capabilities = 'io.modelcontextprotocol/clientCapabilities'

// The SDK handles subscriptions before routing requests to middleware.
// Keep framing, cancellation and the legacy initialize handshake in the SDK.
export class PostboxTransport extends StdioServerTransport {
  async start() {
    const receive = this.onmessage
    this.onmessage = message => {
      const { id, method, params } = message
      const meta = params?._meta
      const client = meta?.[capabilities]
      if (id != null && method !== 'initialize' && client && !Object.hasOwn(meta, version)) {
        return this.reject(id, -32602, 'Missing protocol version')
      }
      if (method === 'subscriptions/listen' && id != null && meta?.[version] === '2026-07-28' &&
          client && params.notifications?.taskIds?.length && !client.extensions?.[TASKS_EXTENSION_ID]) {
        return this.reject(id, -32021, 'Task subscriptions require MCP Tasks', {
          requiredCapabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } }
        })
      }
      receive(message)
    }
    await super.start()
  }

  reject(id, code, message, data) {
    this.send({ jsonrpc: '2.0', id, error: { code, message, data } }).catch(error => this.onerror?.(error))
  }
}

export function registerGuards(server, store, role, actor) {
  server.use('tools/call', (request, ctx, next) => {
    if (!store.allowCall(role, actor)) {
      throw new ProtocolError(-32025, 'Tool call limit reached. Retry next minute.', { limit: 'toolCallsPerMinute', max: callsPerMinute })
    }
    return next(request, ctx)
  })
  if (role === 'client') server.use('tasks/get', async (request, ctx, next) => {
    const result = await next(request, ctx)
    if (result.status === 'input_required' && !supportsForms(ctx.mcpReq.envelope?.[capabilities])) {
      throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { elicitation: { form: {} } } })
    }
    return result
  })
}
