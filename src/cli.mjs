import { mailbox, call } from './mailbox.mjs'

const [role, actor, tool, ...extra] = process.argv.slice(2)
if (!actor || extra.length) throw new Error('Usage: node src/cli.mjs client|worker <name> [tool] < input.json')
process.umask(0o077)
const store = mailbox()
try {
  const tools = store.tools(role, actor)
  if (!tool) {
    for (const [key, entry] of Object.entries(tools)) console.log(key + '  ' + entry.description)
  } else {
    let json = ''
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      json += chunk
      if (json.length > 65536) throw new Error('Input too long')
    }
    console.log(JSON.stringify(call(tools, tool, JSON.parse(json)), null, 2))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  store.close()
}
