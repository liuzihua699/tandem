// Scripted Codex protocol. Refuses to work outside a disposable test project.
const { readFileSync, existsSync } = require('node:fs')
if (process.argv.includes('--version')) {
  console.log('codex 1.0.0 (fixture)')
  process.exit(0)
}
if (process.argv.includes('--help')) {
  console.log('exec --json')
  process.exit(0)
}
if (!process.cwd().includes('tandem-fixture-') || !existsSync('.test-workspace'))
  throw Error('Disposable project required')
const prompt = readFileSync(0, 'utf8')
const fixture = JSON.parse(readFileSync('.test-workspace', 'utf8'))
const node = /单个节点「([^」]+)」/.exec(prompt)?.[1] || ''
const send = data => console.log(JSON.stringify(data))
const recheck = prompt.includes('## 自动排查')
const answer = fixture[node] ?? fixture.default
if (!answer) throw Error('Missing test response for ' + node)
if (answer.fail) process.exit(2)
if (answer.readOnly && !process.argv.includes('read-only')) throw Error('Expected read only')
if (answer.evidence) {
  const cmd = { type: 'command_execution', id: 'result', command: 'node --version' }
  send({ type: 'item.started', item: cmd })
  send({ type: 'item.completed', item: { ...cmd, aggregated_output: process.version, exit_code: 0 } })
}
const text = recheck && answer.retry ? answer.retry : answer.initial
if (!text) throw Error('Missing test response')
send({ type: 'item.completed', item: { type: 'agent_message', text } })
send({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } })
