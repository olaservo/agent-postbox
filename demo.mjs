import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mailbox, call } from './src/mailbox.mjs'

const dir = mkdtempSync(join(tmpdir(), 'postbox-demo-'))
const box = mailbox(dir)
try {
  const editor = box.tools('client', 'editor')
  const reviewer = box.tools('worker', 'reviewer')
  const { id } = call(editor, 'send_request', { recipient: 'reviewer', message: 'Check the release notes for missing links.' })
  call(reviewer, 'post_progress', { id, message: 'Found one missing link.' })
  call(reviewer, 'ask_question', { id, message: 'Should I check the archived notes too?' })
  call(editor, 'answer_question', { id, message: 'Only this release, please.' })
  call(reviewer, 'reply', { id, message: 'The install guide needs a link in the first paragraph.' })
  for (const event of call(editor, 'check_reply', { id }).events) console.log(event.kind.padEnd(10), event.message)
} finally {
  box.close()
  rmSync(dir, { recursive: true, force: true })
}
