import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { EventsExtension, EventsError } from '@modelcontextprotocol/server/ext/events'
import { TasksExtension } from '@modelcontextprotocol/server/ext/tasks'
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server'
import { call } from './mailbox.mjs'

export const textResult = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] })
const utc = value => value.replace(' ', 'T') + 'Z'

// Only a local operator can define form prompts and allowed values.
const choices = z.array(z.string().trim().min(1).max(120)).min(2).max(30)
  .refine(values => new Set(values).size === values.length)
const formSchema = z.record(z.string().min(1).max(300), choices)

function readForms(folder) {
  try {
    return formSchema.parse(JSON.parse(readFileSync(join(folder, 'forms.json'), 'utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error('Invalid forms.json. Expected a map of questions to distinct choices.')
  }
}

export function supportsForms(capabilities) {
  const modes = capabilities?.elicitation
  return modes != null && (modes.form != null || Object.keys(modes).length === 0)
}

// All processes reconstruct a task from the same journal. A retry with the same
// sender and token reuses the original thread, form capability and handle.
export function taskExtension({ db, folder, atomic }, tools, actor) {
  const approved = readForms(folder)
  const find = db.prepare(`
    SELECT k.id AS taskId, f.questions, t.id, t.status, e.seq, e.message, e.kind, e.at, q.message AS question, q.at AS asked,
      (SELECT at FROM events WHERE thread=t.id ORDER BY seq LIMIT 1) AS created
    FROM tasks k JOIN threads t ON k.thread=t.id
    LEFT JOIN task_forms f ON f.task=k.id
    JOIN events e ON e.seq=(
      SELECT seq FROM events WHERE thread=t.id ORDER BY seq DESC LIMIT 1
    )
    LEFT JOIN events q ON q.seq=(
      SELECT x.seq FROM events x
      WHERE x.thread=t.id AND x.kind='question' AND x.seq>coalesce(f.after_seq,0)
        AND NOT EXISTS (SELECT 1 FROM json_each(f.questions) WHERE key=x.message)
      ORDER BY x.seq LIMIT 1
    )
    WHERE k.id=? AND t.sender=?`)
  const byThread = db.prepare('SELECT id FROM tasks WHERE thread=?')

  function options(row) {
    return JSON.parse(row.questions ?? '{}')[row.message]
  }

  function snapshot(row) {
    const base = {
      taskId: row.taskId, createdAt: utc(row.created), lastUpdatedAt: utc(row.at),
      ttlMs: null, pollIntervalMs: 1000
    }
    const id = row.id
    // The first question outside the approved list ends the wait. Freeze that result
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
              properties: { answer: { type: 'string', title: 'Your answer', enum: options(row) } }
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
        let taskId = byThread.get(id)?.id
        if (!taskId) {
          taskId = randomUUID()
          const forms = supportsForms(clientCapabilities)
          db.prepare('INSERT INTO tasks(id,thread,forms) VALUES (?,?,?)').run(taskId, id, Number(forms))
          if (forms) db.prepare('INSERT INTO task_forms(task,questions) VALUES (?,?)').run(taskId, JSON.stringify(approved))
        }
        const row = find.get(taskId, actor)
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
        if (row.asked || row.status !== 'waiting' || !Object.hasOwn(responses, key)) return true
        const response = responses[key]
        if (response.action === 'cancel' || response.action === 'decline') {
          cancel(row)
          return true
        }
        const answer = tools.answer_question.schema.safeParse({ id: row.id, message: response.content?.answer })
        if (response.action !== 'accept' || !answer.success || !options(row).includes(answer.data.message)) {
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
export function eventExtension({ db, mailboxId }, role, actor) {
  const worker = role === 'worker'
  const kinds = worker ? ['request', 'answer'] : ['question', 'reply']
  const scope = role + '/' + actor + '/'
  const prefix = scope + mailboxId + '/'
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
      const latest = tail.get(actor, ...kinds).seq
      const reset = { events: [], cursor: prefix + latest, nextPollMs: 1000 }
      if (cursor === null) return reset
      // Old cursors have no mailbox ID. A reset requires an inbox rescan.
      const match = cursor.startsWith(scope) && /^(?:([a-f0-9-]{36})\/)?(0|[1-9]\d*)$/.exec(cursor.slice(scope.length))
      if (!match || !Number.isSafeInteger(Number(match[2]))) {
        throw new EventsError('invalidParams', 'Invalid mailbox cursor')
      }
      const seq = Number(match[2])
      if (match[1] !== mailboxId || seq > latest) return { ...reset, truncated: true }
      // The SDK attaches a batch's final cursor to its last push only.
      const limit = ctx.mode === 'push' ? 1 : Math.min(ctx.maxEvents ?? 50, 100)
      const rows = page.all(actor, ...kinds, seq, limit + 1)
      const batch = rows.slice(0, limit)
      return {
        events: batch.map(row => ({
          eventId: row.thread + '/' + row.seq, timestamp: utc(row.at),
          data: { id: row.thread, kind: row.kind }
        })),
        cursor: prefix + (batch.at(-1)?.seq ?? seq), hasMore: rows.length > limit, nextPollMs: 1000
      }
    }
  })
  return events
}
