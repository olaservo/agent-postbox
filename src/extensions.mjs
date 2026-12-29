import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { EventsExtension, EventsError } from '@modelcontextprotocol/server/ext/events'
import { TasksExtension } from '@modelcontextprotocol/server/ext/tasks'
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server'
import { call } from './mailbox.mjs'

export const textResult = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })
const utc = value => value.replace(' ', 'T') + 'Z'

// All processes reconstruct a task from the same journal. A retry with the same
// sender and token reuses the original thread, form capability and handle.
export function taskExtension({ db, atomic }, tools, actor) {
  const find = db.prepare(`
    SELECT k.id AS taskId, k.forms, t.id, t.status, e.seq, e.message, e.kind, e.at, q.message AS question, q.at AS asked,
      (SELECT at FROM events WHERE thread=t.id ORDER BY seq LIMIT 1) AS created
    FROM tasks k JOIN threads t ON k.thread=t.id
    JOIN events e ON e.seq=(
      SELECT seq FROM events WHERE thread=t.id ORDER BY seq DESC LIMIT 1
    )
    LEFT JOIN events q ON q.seq=(
      SELECT seq FROM events WHERE thread=t.id AND kind='question' AND k.forms=0 ORDER BY seq LIMIT 1
    )
    WHERE k.id=? AND t.sender=?`)
  const byThread = db.prepare('SELECT id FROM tasks WHERE thread=?')

  function snapshot(row) {
    const base = {
      taskId: row.taskId, createdAt: utc(row.created), lastUpdatedAt: utc(row.at),
      ttlMs: null, pollIntervalMs: 1000
    }
    const id = row.id
    // Without forms the first question ends the wait. Freeze that result
    // even if someone answers later through the ordinary mailbox tools.
    if (row.asked) return {
      ...base, status: 'completed', lastUpdatedAt: utc(row.asked),
      result: textResult({ id, status: 'waiting', question: row.question })
    }
    if (row.status === 'cancelled') return { ...base, status: 'cancelled' }
    if (row.status === 'done') return {
      ...base, status: 'completed', result: textResult({ id, status: 'done', reply: row.message })
    }
    if (row.status === 'waiting') return {
      ...base, status: 'input_required', statusMessage: 'The worker needs your input.',
      inputRequests: {
        ['q' + row.seq]: {
          method: 'elicitation/create',
          params: {
            mode: 'form', message: row.message,
            requestedSchema: {
              type: 'object', required: ['answer'],
              properties: { answer: { type: 'string', title: 'Your answer', minLength: 1, maxLength: 8000 } }
            }
          }
        }
      }
    }
    return { ...base, status: 'working', statusMessage: row.kind === 'progress' ? row.message
      : row.kind === 'answer' ? 'Answer saved.' : 'Request queued.' }
  }
  function cancel(row) {
    if (!['working', 'input_required'].includes(snapshot(row).status)) return
    db.prepare("UPDATE threads SET status='cancelled' WHERE id=?").run(row.id)
    db.prepare("INSERT INTO events(thread,kind,message) VALUES (?,'cancel','Cancelled by sender.')").run(row.id)
  }
  return new TasksExtension({
    async create({ context, clientCapabilities }) {
      return atomic(() => {
        const { id } = call(tools, 'send_request', context.input)
        if (!byThread.get(id)) {
          const forms = clientCapabilities?.elicitation?.form != null
          db.prepare('INSERT INTO tasks(id,thread,forms) VALUES (?,?,?)').run(randomUUID(), id, Number(forms))
        }
        const row = find.get(byThread.get(id).id, actor)
        const { result, inputRequests, ...handle } = snapshot(row)
        return handle
      })
    },
    async get(taskId) {
      const row = find.get(taskId, actor)
      return row && snapshot(row)
    },
    async cancel(taskId) {
      return atomic(() => {
        const row = find.get(taskId, actor)
        if (!row) return false
        cancel(row)
        return true
      })
    },
    async update(taskId, responses) {
      return atomic(() => {
        const row = find.get(taskId, actor)
        if (!row) return false
        const key = 'q' + row.seq
        if (!row.forms || row.status !== 'waiting' || !Object.hasOwn(responses, key)) return true
        const response = responses[key]
        if (response.action === 'cancel' || response.action === 'decline') {
          cancel(row)
          return true
        }
        const answer = tools.answer_question.schema.safeParse({ id: row.id, message: response.content?.answer })
        if (response.action !== 'accept' || !answer.success) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Expected an answer to the pending question')
        }
        tools.answer_question.run(answer.data)
        return true
      })
    }
  }, { principal: () => actor, defaultTtlMs: null })
}

// Send only routing hints. The receiving session reads the current state
// before responding, even if the wake came from replay after a disconnect.
export function eventExtension({ db }, role, actor) {
  const worker = role === 'worker'
  const kinds = worker ? ['request', 'answer'] : ['question', 'reply']
  const scope = role + '/' + actor + '/'
  const where = `FROM events e JOIN threads t ON t.id=e.thread
    WHERE t.${worker ? 'recipient' : 'sender'}=? AND e.kind IN (?,?)`
  const tail = db.prepare('SELECT coalesce(max(e.seq),0) AS seq ' + where)
  const page = db.prepare('SELECT e.seq,e.at,e.thread,e.kind ' + where + ' AND e.seq>? ORDER BY e.seq LIMIT ?')
  const events = new EventsExtension()
  events.registerEvent('postbox.inbox', {
    description: worker ? 'A new request or an answer arrived. Read the thread before acting.'
      : 'A worker asked a question or sent a final reply. Check the thread.',
    delivery: { webhook: false },
    inputSchema: z.object({}).strict(),
    payloadSchema: z.object({ id: z.uuid(), kind: z.enum(kinds) }),
    check(ctx, args, cursor) {
      if (cursor === null) return { events: [], cursor: scope + tail.get(actor, ...kinds).seq, nextPollMs: 1000 }
      const seq = Number(cursor.slice(scope.length))
      if (!Number.isSafeInteger(seq) || seq < 0 || cursor !== scope + seq) {
        throw new EventsError('invalidParams', 'Invalid mailbox cursor')
      }
      const limit = Math.min(ctx.maxEvents ?? 50, 100)
      const rows = page.all(actor, ...kinds, seq, limit + 1)
      const batch = rows.slice(0, limit)
      return {
        events: batch.map(row => ({
          eventId: row.thread + '/' + row.seq, timestamp: utc(row.at),
          data: { id: row.thread, kind: row.kind }
        })),
        cursor: scope + (batch.at(-1)?.seq ?? seq), hasMore: rows.length > limit, nextPollMs: 1000
      }
    }
  })
  return events
}
