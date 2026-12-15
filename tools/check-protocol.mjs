// Run real, previously installed CLI binaries against an in-process loopback model.
// No user credentials, user settings or project data. Use tools/check-install.mjs first.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { setTimeout as sleep } from 'node:timers/promises'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { agents, defaults } from '../src/shared/types.ts'
import { catalog } from '../src/shared/catalog.ts'
import { discoverModels } from '../src/main/agents/install.ts'

const argv = process.argv.slice(2)
const custom = argv[0] === '--gateway'
const byProfile = argv[0] === '--profile'
const routes = argv[0] === '--sources' || custom || byProfile
if (routes) argv.shift()
if ((byProfile || custom) && argv.some(a => a !== 'codex'))
  throw Error('Use --profile codex or --gateway codex')
if (!argv.length || argv.some(a => !agents.includes(a))) throw Error('Pass CLI ids: ' + agents.join(', '))
const folder = mkdtempSync(join(tmpdir(), 'tandem-loopback-'))
const cliRoot = resolve('.local', 'cli-check')
const sandbox = (...args) => {
  const dest = join(folder, ...args)
  mkdirSync(dest, { recursive: true })
  return dest
}
const requests = []
const managedKey = 'tandem-synthetic-' + crypto.randomUUID()
const answer = 'LOCAL_TANDEM_OK'
const user = 'TANDEM_LOCAL_PROMPT'
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const path = req.url.split('?')[0]
  if (process.env.VERBOSE) console.log(req.method, path)
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({ object: 'list', data: [{ id: 'tandem-test', object: 'model', owned_by: 'fixture' }] }),
    )
    return
  }
  let data = {}
  try {
    data = JSON.parse(body)
  } catch {}
  requests.push({
    path,
    body,
    model: data.model,
    usesKey:
      Object.values(req.headers).some(h => String(h).includes(managedKey)) || req.url.includes(managedKey),
  })
  const sse = (event, value) =>
    res.write((event ? 'event: ' + event + '\n' : '') + 'data: ' + JSON.stringify(value) + '\n\n')
  const sendJson = value => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  if (path.includes('count_tokens')) return sendJson({ input_tokens: 15 })
  if (!data.stream && path.endsWith('/chat/completions'))
    return sendJson({
      id: 'chatcmpl-local',
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: data.model,
      choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    })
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
  } else if (path.endsWith('/messages')) {
    const ev = (type, rest) => sse(type, { type, ...rest })
    ev('message_start', {
      message: {
        type: 'message',
        id: 'msg_local',
        role: 'assistant',
        model: data.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 0 },
      },
    })
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: answer } })
    ev('content_block_stop', { index: 0 })
    ev('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 3 },
    })
    ev('message_stop', {})
  } else if (path.toLowerCase().includes('generatecontent')) {
    sse(null, {
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: answer }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3, totalTokenCount: 15 },
    })
  } else {
    const send = (delta, finish_reason) =>
      sse(null, {
        id: 'chatcmpl-local',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: data.model,
        choices: [{ index: 0, delta, finish_reason }],
      })
    send({ role: 'assistant', content: answer }, null)
    send({}, 'stop')
    res.write('data: [DONE]\n\n')
  }
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
const key = 'local-fixture'
for (const name of Object.keys(process.env))
  if (
    !/^(PATH|COMSPEC|WINDIR|SYSTEMROOT|SystemDrive|ProgramFiles(\(x86\))?|PROCESSOR_ARCHITECTURE|PATHEXT|TEMP|TMP|OS|VERBOSE|NUMBER_OF_PROCESSORS|USERDOMAIN|USERNAME)$/i.test(
      name,
    )
  )
    delete process.env[name]
const home = sandbox('home')
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: sandbox('roaming'),
  LOCALAPPDATA: sandbox('local'),
  XDG_DATA_HOME: sandbox('data'),
  XDG_CONFIG_HOME: sandbox('config'),
  XDG_CACHE_HOME: sandbox('cache'),
  XDG_STATE_HOME: sandbox('state'),
  NO_PROXY: 'localhost,127.0.0.1',
  HTTP_PROXY: 'http://127.0.0.1:1',
  HTTPS_PROXY: 'http://127.0.0.1:1',
  npm_config_userconfig: join(home, '.npmrc'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
  CI: 'true',
  DO_NOT_TRACK: '1',
  NO_UPDATE_NOTIFIER: '1',
  OPENAI_API_KEY: key,
  OPENAI_BASE_URL: base + '/v1',
  TANDEM_FIXTURE_KEY: key,
  LOCAL_FIXTURE_KEY: key,
  PI_CODING_AGENT_DIR: sandbox('pi'),
  CODEX_HOME: sandbox('codex'),
  DSH_HOME: sandbox('dsh'),
  OPENCODE_CONFIG_DIR: sandbox('opencode'),
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  CLAUDE_CONFIG_DIR: sandbox('claude'),
  ANTHROPIC_API_KEY: key,
  ANTHROPIC_BASE_URL: base,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  GEMINI_API_KEY: key,
  GOOGLE_GEMINI_BASE_URL: base,
  GEMINI_CLI_HOME: home,
  QWEN_CODE_HOME: home,
  OPENAI_MODEL: 'tandem-test',
  COPILOT_HOME: sandbox('copilot'),
  COPILOT_PROVIDER_TYPE: 'openai',
  COPILOT_PROVIDER_BASE_URL: base + '/v1',
  COPILOT_PROVIDER_API_KEY: key,
  COPILOT_PROVIDER_MODEL: 'tandem-test',
})
const json = (dest, data) => writeFileSync(dest, JSON.stringify(data, null, 2))
json(join(sandbox('pi'), 'models.json'), {
  providers: {
    fixture: {
      baseUrl: base + '/v1',
      api: 'openai-completions',
      apiKey: key,
      models: [{ id: 'tandem-test', name: 'Local test', contextWindow: 128000, maxTokens: 4096 }],
    },
  },
})
writeFileSync(
  join(sandbox('codex'), 'config.toml'),
  [
    routes ? 'model_provider = "unused"' : 'model_provider = "fixture"',
    'model = "tandem-test"',
    '[model_providers.unused]',
    'name = "Should not run"',
    'base_url = "http://127.0.0.1:1/v1"',
    'env_key = "LOCAL_FIXTURE_KEY"',
    'wire_api = "responses"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    '[model_providers.fixture]',
    'name = "Local"',
    'base_url = "' + base + '/v1"',
    'env_key = "LOCAL_FIXTURE_KEY"',
    'wire_api = "responses"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
  ].join('\n'),
)
if (byProfile) writeFileSync(join(sandbox('codex'), 'work.config.toml'), 'model_provider = "fixture"\n')
const openConfig = {
  providers: {
    fixture: {
      name: 'Fixture',
      env: ['LOCAL_FIXTURE_KEY'],
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: base + '/v1' },
      models: { 'tandem-test': { name: 'Local Test' } },
    },
  },
}
json(join(sandbox('opencode'), 'opencode.json'), openConfig)
process.env.OPENCODE_CONFIG = join(sandbox('opencode'), 'opencode.json')
json(join(sandbox('home', '.qwen'), 'settings.json'), {
  security: { auth: { selectedType: 'openai' } },
  model: { name: 'tandem-test' },
  modelProviders: { openai: [{ id: 'tandem-test', envKey: 'OPENAI_API_KEY', baseUrl: base + '/v1' }] },
})
json(join(sandbox('home', '.gemini'), 'settings.json'), {
  security: { auth: { selectedType: 'gemini-api-key' } },
  general: { enableAutoUpdate: false },
})
json(join(sandbox('dsh'), 'cordis.patch.yml'), [
  {
    id: 'llm-pi-ai',
    config: {
      providers: {
        fixture: {
          apiKeyEnv: 'LOCAL_FIXTURE_KEY',
          api: 'openai-completions',
          baseURL: base + '/v1',
          models: [{ id: 'tandem-test' }, { id: 'alternative-test' }],
        },
      },
    },
  },
  { id: 'agent-default-model', config: { provider: 'fixture', model: 'tandem-test' } },
])
const models = {
  pi: 'fixture/tandem-test',
  opencode: 'fixture/tandem-test',
  claude: 'claude-sonnet-4-6',
  gemini: 'gemini-2.5-flash',
  dsh: 'fixture/alternative-test',
}
process.chdir(sandbox('empty'))
async function check(a) {
  requests.length = 0
  const baseDir = join(cliRoot, a)
  const exe = readdirSync(baseDir)
    .filter(f => f.startsWith(catalog[a].version + '-'))
    .map(f => join(baseDir, f, 'node_modules', '.bin', a + (process.platform === 'win32' ? '.cmd' : '')))
    .find(existsSync)
  if (!exe) throw Error('install the pinned CLI in .local/cli-check first')
  const db = new Store(':memory:')
  const config = structuredClone(defaults)
  config.agents[a] = { host: 'native', executable: exe, distro: '', model: models[a] ?? 'tandem-test' }
  config.timeout = 1
  const gateway = ['claude', 'gemini', 'copilot'].includes(a) || (custom && a === 'codex')
  const source = {
    id: crypto.randomUUID(),
    agent: a,
    mode: byProfile ? 'profile' : gateway ? 'gateway' : 'provider',
    target: byProfile
      ? 'work'
      : gateway
        ? base + (a === 'copilot' || a === 'codex' ? '/v1' : '')
        : a === 'qwen'
          ? 'openai'
          : 'fixture',
    name: 'Fixture ' + a,
    models: [config.agents[a].model.replace(/^fixture\//, '')],
  }
  const route = routes ? { sourceId: source.id, model: source.models[0] } : {}
  if (routes) {
    config.sources = [source]
    config.profiles = [{ id: 'loopback', name: 'Mock', agent: a, ...route }]
    config.defaultProfileId = 'loopback'
    if (gateway) {
      const stale = {
        codex: 'OPENAI_BASE_URL',
        claude: 'ANTHROPIC_BASE_URL',
        gemini: 'GOOGLE_GEMINI_BASE_URL',
        copilot: 'COPILOT_PROVIDER_BASE_URL',
      }
      process.env[stale[a]] = 'http://127.0.0.1:1'
    }
  }
  let saved
  const engine = new Engine(
    db,
    () => '',
    () => {},
    sandbox('worktrees'),
    {
      seal: async v => {
        saved = v
        return Buffer.from('fixture')
      },
      open: async () => saved,
    },
  )
  if (gateway && routes) await engine.enroll(config, { id: source.id, secret: managedKey })
  else engine.settings(config)
  try {
    const test = async (flow, id, input) => {
      const rid = engine.run(flow, id, input)
      const end = Date.now() + 40000
      while (engine.running && Date.now() < end) await sleep(90)
      if (engine.running) engine.stop(flow, id)
      const result = db.detail(rid)
      if (result.status !== 'success') {
        const notes = result.events
          .filter(x => x.kind !== 'output')
          .slice(-7)
          .map(x => [x.title, x.detail].join(' ').slice(-550))
          .join('\n')
        throw Error([result.status, result.error?.slice(-1000), notes].filter(Boolean).join('\n'))
      }
      const reply = db
        .get(flow)
        .steps.find(s => s.id === id)
        .messages.at(-1).text
      assert.ok(reply.includes(answer), 'CLI did not use the local service')
      assert.ok(
        requests.some(req => req.body.includes(input)),
        'Input did not reach the mock',
      )
      if (routes) {
        assert.equal(result.sourceId, source.id)
        assert.equal(result.sourceName, source.name)
        const matches = requests.filter(r => r.body.includes(input))
        assert.ok(
          matches.some(r => r.model === result.model || r.path.includes('/' + result.model + ':')),
          'Local provider received unexpected model ' + matches.map(r => r.model || r.path).join(','),
        )
        if (gateway) assert.ok(!result.command.includes(base))
        if (gateway)
          assert.ok(
            matches.some(r => r.usesKey),
            'Selected provider did not receive its fixture key',
          )
        assert.ok(!JSON.stringify(result).includes(key))
        assert.ok(!JSON.stringify(result).includes(managedKey))
      }
      console.log(
        'PASS',
        a,
        result.version,
        id,
        requests
          .filter(req => req.body.includes(input))
          .map(req => req.path + ' ' + (req.model || ''))
          .join(', '),
      )
    }
    const chat = engine.chat({ root: '', agent: a, ...route })
    await test(chat.id, 'dialog', user)
    if (a === 'dsh') {
      assert.ok(
        requests.some(q => q.body.includes(user) && q.model === 'alternative-test'),
        'Model override did not take effect',
      )
      const first = engine.create({
        name: 'A',
        agent: routes ? undefined : a,
        root: sandbox('a'),
        goal: 'test',
      })
      const second = engine.create({
        name: 'B',
        agent: routes ? undefined : a,
        root: sandbox('b'),
        goal: 'test',
      })
      for (const [w, model] of [
        [first, 'fixture/tandem-test'],
        [second, 'fixture/alternative-test'],
      ]) {
        engine.change(w.id, {
          type: 'assign',
          id: 'read',
          agent: a,
          ...route,
          model: routes ? model.split('/')[1] : model,
        })
      }
      requests.length = 0
      await Promise.all([test(first.id, 'read', 'TANDEM_MODEL_A'), test(second.id, 'read', 'TANDEM_MODEL_B')])
      assert.ok(requests.some(q => q.body.includes('TANDEM_MODEL_A') && q.model === 'tandem-test'))
      assert.ok(requests.some(q => q.body.includes('TANDEM_MODEL_B') && q.model === 'alternative-test'))
      assert.ok(!requests.some(q => q.body.includes('TANDEM_MODEL_B') && q.model === 'tandem-test'))
    }
    if (a === 'pi' || a === 'codex') {
      const second = 'SECOND_MESSAGE'
      await test(chat.id, 'dialog', second)
      assert.ok(
        requests.some(q => q.body.includes(user) && q.body.includes(answer) && q.body.includes(second)),
      )
      requests.length = 0
      const project = engine.create(
        { name: 'Loopback', agent: routes ? undefined : a, root: sandbox('test-project'), goal: 'test' },
        [{ name: 'Local', content: 'FIELD_MATERIAL' }],
      )
      await test(project.id, 'read', 'LOCAL_PROJECT_PROMPT')
      assert.ok(requests.some(q => q.body.includes('FIELD_MATERIAL')))
      assert.ok(requests.every(q => !q.body.includes(second)))
    }
    if (!routes && catalog[a].list) {
      const ids = await discoverModels(a, config.agents[a])
      console.log('MODEL LIST', a, ids.length, ids.slice(0, 3))
    }
  } finally {
    engine.dispose()
    db.close()
  }
}
for (const a of argv)
  try {
    await check(a)
  } catch (error) {
    console.error(
      'FAIL',
      a,
      error.message.slice(-1600),
      'HTTP requests:',
      requests.map(q => q.path).slice(0, 8),
    )
    process.exitCode = 1
  }
server.close()
server.closeAllConnections()
