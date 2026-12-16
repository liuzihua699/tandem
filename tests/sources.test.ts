import test from 'node:test'
import assert from 'node:assert/strict'
import {
  readFileSync,
  existsSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localCatalog } from '../src/main/agents/model-catalog.ts'
import { nativeCommand, makeCommand } from '../src/main/agents/process.ts'
import { invocation, gatewayEnv } from '../src/main/agents/routing.ts'
import { Engine } from '../src/main/engine.ts'
import { Store } from '../src/main/store.ts'
import { modelSourceSchema, requestSchema, type Agent, type ModelSource } from '../src/shared/types.ts'

const testSource = (agent: Agent, target: string, mode: ModelSource['mode'] = 'provider') =>
  modelSourceSchema.parse({
    id: 'ff8bb2d0-ce8e-4290-933a-08436c315ba1',
    agent,
    target,
    mode,
    name: '推理',
    models: ['team/model-x'],
  })
const options = { model: 'model-x', write: false, detachedChat: true, version: '2.0.0' }
test('五种原生渠道使用各自 CLI 语义，保留只读模式和已有 DSH 覆盖文件的生命周期', () => {
  const args = (agent: Agent, target: string, mode?: ModelSource['mode']) =>
    invocation({ agent, ...options, source: testSource(agent, target, mode) }).args
  const codex = args('codex', 'team')
  assert.deepEqual(codex.slice(codex.indexOf('-c'), codex.indexOf('-c') + 2), ['-c', 'model_provider=team'])
  assert.ok(codex.includes('read-only'))
  assert.doesNotThrow(() => nativeCommand('D:\\program files\\codex.cmd', codex))
  assert.ok(args('codex', 'fast', 'profile').join(' ').includes('--profile fast'))
  assert.ok(args('pi', 'proxy').join(' ').includes('--provider proxy --model model-x'))
  assert.ok(args('pi', 'proxy').includes('--no-tools'))
  assert.ok(args('qwen', 'openai').join(' ').includes('--auth-type openai --model model-x'))
  assert.ok(args('opencode', 'company').join(' ').includes('--model company/model-x'))
  const dsh = invocation({ agent: 'dsh', ...options, source: testSource('dsh', 'my-dsh') })
  const path = dsh.args[dsh.args.indexOf('--patch') + 1]
  try {
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), [
      { id: 'agent-default-model', config: { provider: 'my-dsh', model: 'model-x' } },
    ])
  } finally {
    dsh.dispose?.()
  }
  assert.equal(existsSync(path), false)
})

test('三个网关适配器只为指定进程注入配置，敏感信息不会加入参数或带入别的环境', () => {
  const secret = 'test-only-key-987654'
  const endpoint = 'https://gateway.example.test/v1'
  for (const [agent, urlKey, tokenKey] of [
    ['claude', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY'],
    ['gemini', 'GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_KEY'],
    ['copilot', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_API_KEY'],
  ] as const) {
    const src = testSource(agent, endpoint, 'gateway')
    const base = {
      HOME: 'test',
      ANTHROPIC_AUTH_TOKEN: 'inherited',
      GOOGLE_GENAI_USE_VERTEXAI: 'true',
      COPILOT_PROVIDER_API_KEY_COMMAND: 'inherited',
    }
    const env = gatewayEnv(src, secret, base, 'native')
    assert.equal(env[urlKey], endpoint)
    assert.equal(env[tokenKey], secret)
    assert.equal(base.ANTHROPIC_AUTH_TOKEN, 'inherited')
    assert.equal(env.HOME, 'test')
    if (agent === 'claude') assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined)
    if (agent === 'gemini') assert.equal(env.GOOGLE_GENAI_USE_VERTEXAI, undefined)
    if (agent === 'copilot') assert.equal(env.COPILOT_PROVIDER_API_KEY_COMMAND, undefined)
    const args = invocation({ agent, ...options, source: src }).args
    const linux = makeCommand(
      { ok: true, host: 'wsl', agent, version: '1', path: '/bin/tool' },
      '.',
      args,
      3000,
    )
    assert.ok(!JSON.stringify(linux).includes(secret))
    assert.ok(!JSON.stringify(linux).includes(endpoint))
    assert.ok(gatewayEnv(src, secret, base, 'wsl').WSLENV?.includes(tokenKey + '/u'))
    assert.throws(() => gatewayEnv(src, '', base, 'native'), /密钥/)
  }
})
test('模型来源拒绝伪造参数、错误协议和混入 URL 的凭据', () => {
  for (const t of ['-x', 'bad option', 'x=true', 'x&more', 'foo/bar', 'false'])
    assert.throws(() => testSource('codex', t))
  for (const t of [
    'http://remote.example',
    'https://user:key@host/',
    'https://cloud/?token=123',
    'https://a/#test',
    'not a url',
  ])
    assert.throws(() => testSource('claude', t, 'gateway'))
  assert.throws(() => testSource('pi', 'https://host/', 'gateway'))
  assert.throws(() => testSource('gemini', 'foo', 'provider'))
  assert.doesNotThrow(() => testSource('copilot', 'http://127.0.0.1:8000/v1', 'gateway'))
})

test('网关使用系统密钥库，编辑只更新可见设置。切换地址不能复用旧凭据，删除清理密文', async () => {
  const db = new Store(':memory:')
  const src = testSource('claude', 'https://api.example.test', 'gateway')
  const secret = 'gateway-synthetic-only'
  let plain = ''
  const vault = {
    seal: async (value: string) => {
      plain = value
      return Buffer.from('opaque')
    },
    open: async () => plain,
  }
  const e = new Engine(
    db,
    () => '',
    () => {},
    undefined,
    vault,
  )
  try {
    const st = { ...db.settings, sources: [src] }
    const req = requestSchema.parse({ cmd: 'saveSettings', value: st, credential: { id: src.id, secret } })
    assert.ok(req.cmd === 'saveSettings' && req.credential)
    assert.throws(() => e.settings(st), /密钥/)
    for (const exposed of [{ name: secret }, { target: src.target + '/' + secret }, { models: [secret] }]) {
      await assert.rejects(e.enroll({ ...st, sources: [{ ...src, ...exposed }] }, req.credential), /密钥/)
      assert.equal(db.ciphertext(src.id), undefined)
      assert.equal(db.settings.sources.length, 0)
    }
    await e.enroll(st, req.credential)
    assert.ok(plain.includes(secret))
    assert.equal(db.ciphertext(src.id), 'b3BhcXVl')
    assert.ok(!JSON.stringify(db.settings).includes(secret))
    e.settings({ ...st, sources: [{ ...src, name: '换名字' }] })
    assert.throws(
      () => e.settings({ ...st, sources: [{ ...src, target: 'https://other.example.test' }] }),
      /新建/,
    )
    assert.throws(
      () =>
        e.settings({
          ...st,
          profiles: [{ id: 'p', name: '不匹配', agent: 'pi', model: 'x', sourceId: src.id }],
        }),
      /不匹配/,
    )
    e.settings({ ...st, sources: [] })
    assert.equal(db.ciphertext(src.id), undefined)
  } finally {
    db.close()
  }
})

test('按环境读取四种本地模型目录，只返回提供方、配置档和模型 ID，不读取认证文件或输出完整配置', t => {
  // Windows runners may spell TEMP as an 8.3 alias. The catalog intentionally
  // rejects paths that differ from their resolved directory.
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'tandem-catalog-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const put = (dir: string, file: string, content: string) => {
    const p = join(home, dir)
    mkdirSync(p, { recursive: true })
    writeFileSync(join(p, file), content)
  }
  const env = { HOME: home }
  put(
    '.codex',
    'config.toml',
    'model_provider="company"\nmodel="m1"\n[model_providers.company]\nbase_url="https://sensitive.example.test"\n[profiles.legacy]\nmodel="m2"',
  )
  put('.codex', 'speed.config.toml', 'model="m3"')
  put(
    '.pi/agent',
    'models.json',
    JSON.stringify({ providers: { team: { apiKey: 'synthetic-secret', models: [{ id: 'model-v1' }] } } }),
  )
  put('.pi/agent', 'auth.json', '{"personal":{"apiKey":"secret"}}')
  put('box', 'models.json', JSON.stringify({ providers: { private: { models: [{ id: 'local/id' }] } } }))
  put('.qwen', 'settings.json', '{"modelProviders":{"openai":[{"id":"qwen-v1","apiKey":"secret"}]}}')
  put(
    '.config/opencode',
    'opencode.jsonc',
    '{// comment\n"provider":{"internal":{"models":{"company/test":{"name":"test"}}}}}',
  )
  assert.deepEqual(localCatalog('codex', env), [
    { mode: 'provider', target: 'company', models: ['m1'] },
    { mode: 'profile', target: 'speed', models: ['m3'] },
  ])
  assert.deepEqual(localCatalog('pi', env), [{ mode: 'provider', target: 'team', models: ['model-v1'] }])
  assert.deepEqual(localCatalog('pi', { ...env, PI_CODING_AGENT_DIR: join(home, 'box') }), [
    { mode: 'provider', target: 'private', models: ['local/id'] },
  ])
  assert.deepEqual(localCatalog('qwen', env), [{ mode: 'provider', target: 'openai', models: ['qwen-v1'] }])
  assert.deepEqual(localCatalog('opencode', env), [
    { mode: 'provider', target: 'internal', models: ['company/test'] },
  ])
  put(
    'box',
    'opencode.json',
    JSON.stringify({
      providers: {
        developer: { models: { 'test-id': { name: 'Demo' } }, settings: { baseURL: 'https://example.test' } },
      },
    }),
  )
  assert.deepEqual(localCatalog('opencode', { ...env, OPENCODE_CONFIG_DIR: join(home, 'box') }), [
    { mode: 'provider', target: 'internal', models: ['company/test'] },
    { mode: 'provider', target: 'developer', models: ['test-id'] },
  ])
  assert.deepEqual(localCatalog('gemini', env), [])
  put('box', 'models.json', 'not JSON: sensitive')
  assert.deepEqual(localCatalog('pi', { ...env, PI_CODING_AGENT_DIR: join(home, 'box') }), [])
})

test('Codex 可单次指定 Responses 网关。临时提供方读取专用环境变量，密钥不会进命令或来自个人账号', () => {
  const target = 'https://provider.example.test/v1'
  const src = testSource('codex', target, 'gateway')
  const secret = 'local-test-ephemeral'
  const env = gatewayEnv(src, secret, { OPENAI_API_KEY: 'private', CODEX_API_KEY: 'other' }, 'native')
  assert.equal(env.TANDEM_PROVIDER_KEY, secret)
  assert.equal(env.OPENAI_API_KEY, undefined)
  assert.equal(env.CODEX_API_KEY, undefined)
  const wsl = gatewayEnv(
    src,
    secret,
    { WSLENV: 'TEMP/p:TANDEM_PROVIDER_KEY/p:OPENAI_API_KEY/u:EXTRA' },
    'wsl',
  )
  assert.equal(wsl.WSLENV, 'TEMP/p:EXTRA:TANDEM_PROVIDER_KEY/u')
  const args = invocation({ agent: 'codex', ...options, source: src }).args
  assert.ok(args.some(s => s.endsWith('.env_key=TANDEM_PROVIDER_KEY')))
  assert.ok(args.some(s => s.endsWith('.wire_api=responses')))
  assert.ok(!args.join(' ').includes(secret))
  assert.doesNotThrow(() => nativeCommand('D:\\codex.cmd', args))
  assert.throws(() => testSource('codex', 'https://unsafe.example/%PATH%', 'gateway'))
})
