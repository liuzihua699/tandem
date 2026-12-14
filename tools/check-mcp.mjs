// Optional offline compatibility check against an installed native Codex.
// Uses an isolated home, a synthetic document and no model turn or real external account.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { nativePaths } from '../src/main/agents/probe.ts'
import { sandboxEnv, writeCodexProfile } from '../src/main/agents/sandbox.ts'
import { startMcpSession } from '../src/main/agents/mcp-session.ts'
const exe = nativePaths('codex', '').find(p => process.platform !== 'win32' || /\.exe$/i.test(p))
if (!exe) throw Error('Missing native Codex')
const tmp = mkdtempSync(join(tmpdir(), 'tandem-mcp-'))
const cwd = join(tmp, 'workspace')
mkdirSync(cwd)
const env = sandboxEnv(tmp)
writeCodexProfile(env, { servers: [] })
let calls = 0,
  closed = false
const proxy = await startMcpSession(
  [
    {
      name: 'spec-reader',
      tools: [],
      reader: { tool: 'read_text', argument: 'fileId', part: 'last', domain: 'docs.example.test', field: '' },
    },
  ],
  ['https://docs.example.test/docs/Fixture01'],
  () => {},
  undefined,
  async () => ({
    tools: [{ name: 'read_text', args: ['fileId'] }],
    call: async (name, args) => {
      assert.equal(name, 'read_text')
      assert.deepEqual(args, { fileId: 'Fixture01' })
      calls++
      return { structuredContent: { title: 'Fixture', markdown: 'Tandem compatibility check' } }
    },
    close: () => {
      closed = true
    },
  }),
)
Object.assign(env, proxy.env)
const pro = spawn(exe, [...proxy.args, 'app-server', '--listen', 'stdio://'], {
  windowsHide: true,
  cwd,
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
})
let step = 'startup',
  counter = 0
const pending = new Map()
const send = obj => pro.stdin.write(JSON.stringify(obj) + '\n')
const rpc = (method, params) =>
  new Promise((resolve, reject) => {
    step = method
    const id = ++counter
    const timer = setTimeout(() => reject(Error('Timeout ' + method)), 35000)
    pending.set(id, { resolve, reject, timer })
    send({ method, id, params })
  })
const ended = new Promise(resolve => pro.once('close', resolve))
pro.stderr.resume()
pro.stdin.on('error', () => {})
pro.on('close', () => {
  for (const v of pending.values()) {
    clearTimeout(v.timer)
    v.reject(Error('Closed'))
  }
})
createInterface({ input: pro.stdout }).on('line', l => {
  let msg
  try {
    msg = JSON.parse(l)
  } catch {
    return
  }
  const p = pending.get(msg.id)
  if (!p || msg.method) return
  clearTimeout(p.timer)
  pending.delete(msg.id)
  if (msg.error) p.reject(Error('rpc ' + msg.error.code))
  else p.resolve(msg.result)
})
try {
  const hello = await rpc('initialize', {
    clientInfo: { name: 'tandem_validation', title: 'Tandem check', version: '1.6.0' },
    capabilities: { experimentalApi: true },
  })
  send({ method: 'initialized' })
  console.log('Native Codex initialized', !!hello.userAgent)
  const data = await rpc('thread/start', {
    cwd,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    ephemeral: true,
  })
  const threadId = data.thread.id
  const inventory = await rpc('mcpServerStatus/list', {
    threadId,
    serverName: 'spec-reader',
    detail: 'toolsAndAuthOnly',
  })
  const item = inventory.data.find(x => x.name === 'spec-reader')
  console.log(
    'Synthetic reader registered',
    !!item,
    'read registered',
    !!item?.tools?.read_text,
    'tools',
    Object.keys(item?.tools || {}).length,
  )
  assert.deepEqual(Object.keys(item?.tools || {}), ['read_text'])
  const result = await rpc('mcpServer/tool/call', {
    threadId,
    server: 'spec-reader',
    tool: 'read_text',
    arguments: { fileId: 'Fixture01' },
  })
  assert.equal(result.content?.[0]?.text, 'Tandem compatibility check')
  assert.equal(calls, 1)
  assert.ok(proxy.complete())
  console.log('PASS · native CLI registration and MCP read with an isolated profile, no model turn')
} catch (error) {
  console.error(
    'Native compatibility check failed',
    step,
    /^rpc -?\d+$/.test(error.message) ? error.message : 'no usable response',
  )
  process.exitCode = 1
} finally {
  for (const p of pending.values()) clearTimeout(p.timer)
  proxy.close()
  pro.stdin.end()
  pro.kill()
  await ended
  assert.ok(closed)
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}
