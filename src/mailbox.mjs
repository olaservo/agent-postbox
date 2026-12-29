import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { z } from 'zod'

export const callsPerMinute = 120
export const name = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/)
const message = z.string().trim().min(1).max(8000)
const id = z.uuid()
const request = z.object({ id })
const note = request.extend({ message })
const transition = {
  progress: ['open', 'open'],
  question: ['open', 'waiting'],
  answer: ['waiting', 'open'],
  reply: ['open', 'done']
}

export function mailbox(folder = process.env.POSTBOX_HOME ?? join(homedir(), '.agent-postbox')) {
  if (!isAbsolute(folder)) throw new Error('POSTBOX_HOME must be absolute')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(folder, 'postbox.sqlite'))
  db.exec('PRAGMA busy_timeout = 5000')
  // On simultaneous first open, upgrading the journal mode can return
  // SQLITE_BUSY immediately, bypassing SQLite's busy handler.
  const deadline = performance.now() + 5000
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL')
      break
    } catch (error) {
      if ((error.errcode & 255) !== 5 || performance.now() >= deadline) {
        db.close()
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL,
      status TEXT NOT NULL, token TEXT, UNIQUE(sender, token)
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, thread TEXT NOT NULL UNIQUE REFERENCES threads(id),
      forms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_forms (
      task TEXT PRIMARY KEY REFERENCES tasks(id), questions TEXT NOT NULL,
      after_seq INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS limits (
      role TEXT, actor TEXT, minute INTEGER, calls INTEGER, PRIMARY KEY(role,actor)
    );
    CREATE TABLE IF NOT EXISTS mailbox_info (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id),
      kind TEXT NOT NULL, message TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS by_thread ON events(thread,seq);
    CREATE INDEX IF NOT EXISTS pending ON threads(recipient,status);
  `)
  function atomic(fn) {
    if (db.isTransaction) return fn()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  // Upgrade existing mailboxes once. Keep completed tasks and answered forms
  // intact. An outstanding free-text question moves to ordinary mail.
  const info = db.prepare('SELECT id FROM mailbox_info')
  if (!info.get()) atomic(() => {
    if (info.get()) return
    db.prepare('INSERT INTO mailbox_info VALUES (1,?)').run(randomUUID())
    db.exec(`
      INSERT INTO task_forms(task, questions, after_seq)
      SELECT k.id, '{}', max(e.seq) - (t.status='waiting')
      FROM tasks k JOIN threads t ON t.id=k.thread JOIN events e ON e.thread=t.id
      WHERE k.forms=1 GROUP BY k.id`)
  })
  const count = db.prepare(`
    INSERT INTO limits VALUES (?, ?, unixepoch()/60, 1)
    ON CONFLICT(role,actor) DO UPDATE SET minute=excluded.minute,
      calls=CASE WHEN minute=excluded.minute THEN calls+1 ELSE 1 END
    WHERE minute<>excluded.minute OR calls<${callsPerMinute}`)
  const allowCall = (role, actor) => count.run(role, actor).changes === 1
  const event = db.prepare('INSERT INTO events(thread,kind,message) VALUES (?,?,?)')
  const events = db.prepare('SELECT seq,kind,message,at FROM events WHERE thread=? AND seq>? ORDER BY seq LIMIT 51')
  function tools(role, actor) {
    name.parse(actor)
    if (!['client', 'worker'].includes(role)) throw new Error('Expected client or worker')
    const client = role === 'client'
    const column = client ? 'sender' : 'recipient'
    function lookup(key) {
      const row = db.prepare('SELECT id,sender,recipient,status FROM threads WHERE id=? AND ' + column + '=?').get(key, actor)
      if (!row) throw new Error('Thread unavailable')
      return row
    }
    function change(kind) {
      return ({ id, message }) => atomic(() => {
        const row = lookup(id)
        const [before, after] = transition[kind]
        if (row.status !== before) throw new Error('Cannot ' + kind + ' while ' + row.status)
        db.prepare('UPDATE threads SET status=? WHERE id=?').run(after, id)
        event.run(id, kind, message)
        return { id, status: after }
      })
    }
    const read = {
      description: 'Read a thread, including questions, updates and replies. Pass the last seq as after to read more.',
      schema: request.extend({ after: z.int().nonnegative().default(0) }),
      run: ({ id, after }) => {
        const row = lookup(id)
        const page = events.all(id, after)
        return { ...row, events: page.slice(0, 50), more: page.length > 50 }
      }
    }
    const list = {
      description: client ? 'List your sent requests, newest first.' : 'List your unfinished requests, oldest first. Only open requests can be answered.',
      schema: z.object({ offset: z.int().nonnegative().default(0) }),
      run: ({ offset }) => {
        const order = client ? 'ORDER BY t.rowid DESC' : "AND status IN ('open','waiting') ORDER BY t.rowid"
        return db.prepare(`SELECT t.id,sender,recipient,status,
          (SELECT substr(message,1,160) FROM events WHERE thread=t.id ORDER BY seq DESC LIMIT 1) AS latest
          FROM threads t WHERE ${column}=? ${order} LIMIT 25 OFFSET ?`).all(actor, offset)
      }
    }
    if (!client) return {
      inbox: list,
      read_request: read,
      post_progress: { description: 'Share a progress update.', schema: note, run: change('progress') },
      ask_question: { description: 'Ask one non-sensitive question. Use the exact configured wording for a choice form. Never ask for secrets.', schema: note, run: change('question') },
      reply: { description: 'Send the final reply and close this request.', schema: note, run: change('reply') }
    }
    return {
      send_request: {
        description: 'Send a request. With MCP Tasks, wait for a worker reply unless queueOnly is true. Otherwise return a storage receipt. Reuse the same token for retries.',
        schema: z.object({ recipient: name, message, queueOnly: z.boolean().optional(), token: z.string().trim().min(1).max(128).optional() }),
        run: ({ recipient, message, token }) => atomic(() => {
          if (token) {
            const prior = db.prepare('SELECT * FROM threads WHERE sender=? AND token=?').get(actor, token)
            if (prior) {
              if (prior.recipient !== recipient || events.get(prior.id, 0).message !== message) throw new Error('Token already used for a different request')
              return { id: prior.id, status: prior.status, duplicate: true }
            }
          }
          const id = randomUUID()
          db.prepare("INSERT INTO threads VALUES (?,?,?,'open',?)").run(id, actor, recipient, token ?? null)
          event.run(id, 'request', message)
          return { id, status: 'open' }
        })
      },
      list_requests: list,
      check_reply: read,
      answer_question: { description: 'Answer a pending question and reopen the request.', schema: note, run: change('answer') }
    }
  }
  return { db, folder, mailboxId: info.get().id, atomic, allowCall, tools, close: () => db.close() }
}

export function call(tools, key, input) {
  if (!Object.hasOwn(tools, key)) throw new Error('Unknown tool for this role')
  const tool = tools[key]
  return tool.run(tool.schema.strict().parse(input))
}
