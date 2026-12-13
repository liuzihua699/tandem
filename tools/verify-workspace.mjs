/**
 * Optional native smoke test. Uses only a temporary folder, a synthetic request
 * and a single marker file. No project data, no credentials are logged.
 */
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { probe } from '../src/main/agents/probe.ts'
import { cliArgs, makeCommand, launch } from '../src/main/agents/process.ts'
import { defaults } from '../src/shared/types.ts'
if (!process.argv.includes('--live'))
  throw Error('Pass --live to test the CLI with a temporary project. Uses the configured Codex account.')
const agent = 'codex'
const dir = mkdtempSync(join(tmpdir(), 'Tandem-workspace-'))
const found = await probe(agent, defaults.agents[agent])
assert.ok(found.ok)
const events = []
const cmd = makeCommand(found, dir, cliArgs(agent, '', true), 100000)
const content = 'TANDEM_FILE_OK'
const prompt =
  'File system integration probe. In the current empty directory create only a new plain text file named sample.txt containing only ' +
  content +
  ' (newline optional). Do not access other directories, use network or external tools. Read sample.txt back to verify and answer with just ' +
  content +
  ' after success, otherwise just FAILED.'
const result = await launch(cmd, prompt, e => events.push(e)).result
const file = join(dir, 'sample.txt')
const wrote = existsSync(file) && readFileSync(file, 'utf8').trim() === content
console.log(
  'Native Codex',
  result.status,
  'confirmed marker file:',
  wrote,
  'output OK:',
  result.text.trim() === content,
  'file events:',
  events.filter(e => e.kind === 'file').length,
  'tool events:',
  events.filter(e => e.kind === 'tool').length,
)
if (!wrote) {
  const errors = [
    result.error,
    ...events.filter(e => ['error', 'warning', 'result'].includes(e.kind)).map(e => e.detail),
  ].join('\n')
  console.log(
    'Reported failure class(es)',
    [
      'sandbox',
      'Windows',
      'read-only',
      'access denied',
      'network',
      'timeout',
      'permission',
      '认证',
      '登录',
      '权限',
    ].filter(k => errors.toLowerCase().includes(k.toLowerCase())),
  )
}
assert.equal(wrote, true)
assert.equal(result.status, 'success')
assert.ok(readdirSync(dir).includes('sample.txt'))
