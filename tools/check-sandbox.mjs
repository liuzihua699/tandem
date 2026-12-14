// Independent local Codex CLI + loopback Responses and MCP. Never read a real provider profile.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { defaults } from '../src/shared/types.ts'
import { _electron as electron } from 'playwright'
import { AgentSandboxes } from '../src/main/agents/sandbox.ts'
const packaged = process.argv.includes('--packaged')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const launch = packaged
  ? { executablePath: resolve('release', 'Tandem-' + version + '-win32-x64', 'Tandem.exe'), args: [] }
  : { args: ['.'] }
if (!existsSync(packaged ? launch.executablePath : 'dist/main.cjs'))
  throw Error('Run npm run ' + (packaged ? 'package' : 'build') + ' first.')
const base = resolve('.local', 'boxcheck')
const boxes = new AgentSandboxes(join(base, 'agent-sandboxes'))
let app
const id = '34567890-aaaa-4bcd-89ab-000000000001'
const personal = join(base, 'synthetic-parent')
mkdirSync(personal, { recursive: true })
const sentinel = 'EXCLUDED_PARENT_RUNTIME_MARKER'
const fake = join(personal, 'config.toml')
writeFileSync(fake, 'model = "' + sentinel + '"\n')
process.env.CODEX_HOME = personal
process.env.OPENAI_API_KEY = sentinel
process.env.CODEX_THREAD_ID = sentinel
const requests = [],
  mcp = []
const answer = 'RESULT_FROM_INDEPENDENT_SANDBOX'
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const path = req.url.split('?')[0]
  const data = body ? JSON.parse(body) : {}
  if (path === '/mcp') {
    mcp.push(data.method)
    if (!data.id && data.id !== 0) {
      res.writeHead(202)
      return res.end()
    }
    const result =
      data.method === 'initialize'
        ? {
            protocolVersion: data.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'tandem-check', version: '1' },
          }
        : data.method === 'tools/list'
          ? {
              tools: [
                {
                  name: 'fixturecheck',
                  description: 'Test fixture only',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            }
          : {}
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: data.id, result }))
  }
  if (!path.endsWith('/responses')) {
    res.writeHead(404)
    return res.end()
  }
  requests.push({ data, body, auth: req.headers.authorization })
  const sse = (event, value) => res.write('event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n')
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'close',
  })
  if (path.endsWith('/responses')) {
    const ev = (type, rest) => sse(type, { type, ...rest })
    const item = {
      id: 'msg_tandem',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: answer, annotations: [] }],
      status: 'completed',
    }
    const response = {
      id: 'resp_tandem',
      object: 'response',
      status: 'in_progress',
      model: data.model,
      created_at: Math.floor(Date.now() / 1000),
      output: [],
    }
    ev('response.created', { response })
    ev('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    })
    ev('response.content_part.added', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    })
    ev('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: answer })
    ev('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text: answer })
    ev('response.output_item.done', { output_index: 0, item })
    ev('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
      },
    })
  }
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const box = {
  id,
  name: '独立测试',
  agent: 'codex',
  skills: ['code-review'],
  localSkills: [{ name: 'local-review', content: 'LOCAL_SKILL_ONLY_IN_FIRST_TURN' }],
  servers: [{ name: 'test_mcp', url: url + '/mcp' }],
}
try {
  if (!existsSync(join(base, 'agent-sandboxes', id, 'runtime.json'))) await boxes.provision(box)
  const { env, config } = boxes.open(box)
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.CODEX_THREAD_ID, undefined)
  assert.notEqual(env.CODEX_HOME, personal)
  assert.ok(config.executable.includes('agent-sandboxes'))
  const file = join(env.CODEX_HOME, 'config.toml')
  writeFileSync(
    file,
    [
      'model_provider = "fixture"',
      'model = "tandem-test"',
      'cli_auth_credentials_store = "file"',
      'mcp_oauth_credentials_store = "file"',
      '[skills.bundled]',
      'enabled = false',
      '[model_providers.fixture]',
      'name = "Local"',
      'base_url = "' + url + '/v1"',
      'wire_api = "responses"',
      'request_max_retries = 0',
      'stream_max_retries = 0',
    ].join('\n'),
  )
  const settings = structuredClone(defaults)
  settings.sandboxes = [box]
  settings.agents.codex.executable = join(base, 'intentionally-unavailable.cmd')
  settings.agents.codex.model = sentinel
  settings.agents.codex.host = 'native'
  const desktop = { ...process.env, TANDEM_DATA_DIR: base, TANDEM_TEST_HIDDEN: '1' }
  delete desktop.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ ...launch, env: desktop, timeout: 50000 })
  const p = await app.firstWindow()
  await p.locator('.workbench').waitFor()
  const hidden = async () =>
    assert.ok(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every(w => !w.isVisible() && !w.isFocused()),
      ),
    )
  await hidden()
  const call = (cmd, fields = {}) => p.evaluate(q => window.tandem.invoke(q), { cmd, ...fields })
  await call('saveSettings', { value: settings })
  const bot = {
    id: 'sandbox-test',
    agent: 'codex',
    name: '测试审查',
    role: 'CR',
    instructions: 'CHECK_THIS_SANDBOX',
    model: 'tandem-test',
    sandbox: id,
  }
  const flow = await call('newChat', { data: { agent: 'codex', root: '', model: 'tandem-test', bot } })
  async function send(message) {
    const runId = await call('run', { flow, id: 'dialog', text: message })
    const start = Date.now()
    while ((await call('runInfo', { id: runId })).status === 'running' && Date.now() - start < 45000)
      await sleep(120)
    const r = await call('runInfo', { id: runId })
    await hidden()
    console.log('Desktop Codex run', r.status, r.version, r.sandbox, r.model)
    if (r.status !== 'success')
      console.error(
        r.error,
        r.events
          .filter(e => e.kind === 'error' || e.kind === 'warning')
          .map(e => e.title)
          .slice(-5),
      )
    assert.equal(r.status, 'success')
    assert.ok(r.command.includes('agent-sandboxes'))
    assert.match(r.command, /--sandbox read-only/)
    assert.equal(r.sandbox, box.name)
    assert.equal(requests.at(-1).data.model, 'tandem-test')
    assert.ok(requests.at(-1).body.includes(message))
    assert.ok(requests.at(-1).body.includes('CHECK_THIS_SANDBOX'))
    assert.ok(!requests.at(-1).body.includes(sentinel) && !requests.at(-1).auth?.includes(sentinel))
  }
  await send('SANDBOX_CHECK_FIRST')
  assert.ok(requests[0].body.includes('Two-axis review of the diff'))
  assert.ok(!requests[0].body.includes('TDD is the red → green loop'))
  assert.ok(requests[0].body.includes('LOCAL_SKILL_ONLY_IN_FIRST_TURN'))
  assert.ok(mcp.includes('initialize') && mcp.includes('tools/list'), 'MCP not initialized ' + mcp.join(','))
  const count = mcp.length
  await call('saveSettings', {
    value: { ...settings, sandboxes: [{ ...box, servers: [], skills: [], localSkills: [] }] },
  })
  await send('SANDBOX_CHECK_SECOND')
  assert.equal(mcp.length, count)
  assert.ok(!requests.at(-1).body.includes('Two-axis review of the diff'))
  assert.ok(!requests.at(-1).body.includes('LOCAL_SKILL_ONLY_IN_FIRST_TURN'))
  assert.equal(readFileSync(fake, 'utf8'), 'model = "' + sentinel + '"\n')
  console.log(
    'PASS · isolated Codex CLI and two real turns on loopback, managed MCP enabled/disabled, skills allowlist, no personal model, env or configuration',
  )
  // Assign the analysis role once. Both repository nodes must inherit that Bot and run in their own directory.
  const root = join(base, 'source-app'),
    root2 = join(base, 'source-api')
  for (const d of [root, root2]) {
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'sample.txt'), 'synthetic for sandbox launch test')
  }
  settings.sandboxes = [{ ...box, servers: [] }]
  settings.bots = [{ ...bot, id: 'builtin-analysis', name: '隔离研读 Bot' }]
  await call('saveSettings', { value: settings })
  const fid = await call('new', {
    data: { name: '独立执行器的双仓库测试', goal: '合成样本，仅验证工作区。', root, repositories: [root2] },
  })
  const w = (await call('boot', { flow: fid })).flow
  const repos = w.steps.filter(s => s.kind === 'repository')
  assert.equal(repos.length, 2)
  const ids = []
  for (const s of repos) {
    assert.equal(s.bot.name, '隔离研读 Bot')
    assert.equal(s.bot.agent, 'codex')
    assert.equal(s.bot.model, 'tandem-test')
    assert.equal(s.bot.sandbox, box.id)
    ids.push(
      await call('run', { flow: fid, id: s.id, text: 'LOCAL_REPO_CHECK_' + (s.extraRoot ? 'API' : 'APP') }),
    )
  }
  await Promise.all(
    ids.map(async (rid, i) => {
      const started = Date.now()
      while ((await call('runInfo', { id: rid })).status === 'running' && Date.now() - started < 48000)
        await sleep(210)
      const r = await call('runInfo', { id: rid })
      assert.equal(r.status, 'success', r.error)
      assert.ok(r.command.includes('agent-sandboxes'))
      assert.match(r.command, /--sandbox read-only/)
      assert.equal(r.workspace, repos[i].extraRoot || root)
      assert.equal(r.sandbox, box.name)
      assert.equal(r.model, 'tandem-test')
      assert.match(r.prompt, /LOCAL_SKILL_ONLY_IN_FIRST_TURN/)
      console.log('PASS · repository in desktop sandbox', i + 1, r.version, r.sandbox, r.model)
    }),
  )
  assert.ok(
    requests.some(r => r.body.includes('LOCAL_REPO_CHECK_API') && !r.body.includes('LOCAL_REPO_CHECK_APP')),
  )
  assert.ok(
    requests.some(r => r.body.includes('LOCAL_REPO_CHECK_APP') && !r.body.includes('LOCAL_REPO_CHECK_API')),
  )
  assert.equal(requests.filter(r => r.body.includes(sentinel)).length, 0)
  assert.equal(mcp.length, count)
  await hidden()
} finally {
  server.closeAllConnections()
  server.close()
  if (app) await app.close()
}
