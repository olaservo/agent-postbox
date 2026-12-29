import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mailbox, call } from '../src/mailbox.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'postbox-test-'))
  const store = mailbox(dir)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const client = store.tools('client', 'alice')
  const worker = store.tools('worker', 'review')
  const input = { recipient: 'review', message: 'Review chapter 1', token: 'first' }
  const { id } = call(client, 'send_request', input)
  return { store, client, worker, input, id }
}

test('separate inboxes and permissions, even with a known id', t => {
  const { store, client, worker, id } = fixture(t)
  const other = store.tools('worker', 'other')
  assert.deepEqual(call(other, 'inbox', {}), [])
  assert.throws(() => call(other, 'reply', { id, message: 'wrong' }), /unavailable/)
  assert.throws(() => call(store.tools('client', 'bob'), 'check_reply', { id }), /unavailable/)
  assert.throws(() => call(client, 'reply', { id, message: 'fake' }), /Unknown/)
  assert.throws(() => call(worker, 'inbox', { recipient: 'other' }))
  assert.throws(() => call(client, 'send_request', { message: ' ', recipient: 'other' }))
})

test('retry tokens do not duplicate or silently replace requests', t => {
  const { client, worker, id, input } = fixture(t)
  assert.deepEqual(call(client, 'send_request', input), { id, status: 'open', duplicate: true })
  assert.throws(() => call(client, 'send_request', { ...input, message: 'different' }), /Token/)
  assert.equal(call(worker, 'inbox', {}).length, 1)
})

test('questions block replies until answered and final replies are immutable', t => {
  const { client, worker, id } = fixture(t)
  const note = { id, message: 'ok' }
  assert.throws(() => call(client, 'answer_question', note))
  call(worker, 'ask_question', note)
  assert.throws(() => call(worker, 'reply', note))
  call(client, 'answer_question', note)
  call(worker, 'reply', note)
  assert.throws(() => call(worker, 'reply', note))
  assert.deepEqual(call(worker, 'inbox', {}), [])
  assert.equal(call(client, 'check_reply', { id }).status, 'done')
})

test('event cursor spans pages without skipping messages', t => {
  const { client, worker, id } = fixture(t)
  for (let i = 1; i <= 51; i++) call(worker, 'post_progress', { id, message: String(i) })
  const first = call(client, 'check_reply', { id })
  assert.equal(first.more, true)
  const next = call(client, 'check_reply', { id, after: first.events.at(-1).seq })
  assert.deepEqual(next.events.map(x => x.message), ['50', '51'])
})
