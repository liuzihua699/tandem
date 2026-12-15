// Offline end-to-end tests: all agent binaries, credentials, workspaces and sandbox homes are fixtures.
import { captureHidden } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname, delimiter } from 'node:path'
import { createHash } from 'node:crypto'
import { agents, defaults } from '../src/shared/types.ts'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const base = mkdtempSync(resolve('.local', 'profile-routes-'))
const data = join(base, 'user')
const home = join(base, 'home')
const root = join(base, 'project')
for (const dir of [data, home, root]) mkdirSync(dir)
const secret = crypto.randomUUID()
const newSecret = crypto.randomUUID()
const digest = key => createHash('sha256').update(key).digest('hex').slice(0, 12)
const endpoint = 'https://gateway.example.test'
const config = structuredClone(defaults)
const box = {
  agent: 'pi',
  id: crypto.randomUUID(),
  name: '代码审查',
  skills: ['code-review', 'tdd'],
  servers: [],
}
config.sandboxes = [box]
function cli(dir, agent) {
  const executable = join(dir, agent + '.cmd')
  writeFileSync(executable, '@echo off\r\n"' + process.execPath + '" "%~dp0routes.cjs" ' + agent + ' %*\r\n')
  copyFileSync('tools/fixtures/routes.cjs', join(dir, 'routes.cjs'))
  copyFileSync('tools/fixtures/chat.cjs', join(dir, 'chat.cjs'))
  return executable
}
const folder = '0.0.1-ABC123'
const boxRoot = join(data, 'agent-sandboxes', box.id)
const bin = join(boxRoot, 'tools', 'pi', folder, 'node_modules', '.bin')
mkdirSync(bin, { recursive: true })
cli(bin, 'pi')
writeFileSync(join(boxRoot, 'runtime.json'), JSON.stringify({ agent: 'pi', folder }))
for (const [dir, name] of [
  [join(boxRoot, 'home', '.pi-agent'), 'team'],
  [join(home, '.pi-agent'), 'private'],
]) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'models.json'),
    JSON.stringify({
      providers: {
        [name]: { apiKey: 'never-import-this', models: [{ id: 'review-fast' }, { id: 'review-pro' }] },
      },
    }),
  )
}
for (const a of agents) {
  const executable = a === 'pi' ? join(home, 'not-installed', 'pi.cmd') : cli(home, a)
  config.agents[a] = { host: 'native', distro: '', model: '', executable }
}
for (const sub of ['Roaming', 'Local']) mkdirSync(join(home, 'AppData', sub), { recursive: true })
const env = {
  ...process.env,
  TANDEM_DATA_DIR: data,
  TANDEM_TEST_HIDDEN: '1',
  USERPROFILE: home,
  HOME: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  PI_CODING_AGENT_DIR: join(home, '.pi-agent'),
}
for (const k of Object.keys(env))
  if (/^(?:PATH|ELECTRON_RUN_AS_NODE|ANTHROPIC_.*|GOOGLE_.*|GEMINI_.*|COPILOT_.*|OPENAI_.*)$/i.test(k))
    delete env[k]
env.PATH = [
  home,
  dirname(process.execPath),
  join(process.env.SystemRoot, 'System32'),
  process.env.SystemRoot,
].join(delimiter)
const exe = process.argv[2]
let app, p
const errors = []
const launch = async () => {
  app = await electron.launch({
    ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
    env,
    timeout: 60000,
  })
  p = await app.firstWindow()
  p.setDefaultTimeout(15000)
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', e => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 320))
  })
  await p.locator('.workbench').waitFor()
}
const call = (cmd, fields = {}) => p.evaluate(r => window.tandem.invoke(r), { cmd, ...fields })
const state = flow => call('boot', { flow, background: !!flow })
const field = name => p.getByLabel(name, { exact: true })
const click = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first().click()
const title = name =>
  p
    .locator('[title="' + name + '"]')
    .first()
    .click()
const tab = name => click(name, p.locator('.settings .choice-list'))
const settings = async name => {
  await title('工作台设置')
  await tab(name)
}
const close = () => click('关闭', p.locator('.settings'))
const wait = async fn => {
  const end = Date.now() + 22000
  while (!(await fn())) {
    if (Date.now() > end) throw Error('Timed out: ' + String(fn))
    await p.waitForTimeout(110)
  }
}
async function screenshot(file) {
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await p.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(a => a.effect?.getComputedTiming().endTime < 1000)
        .map(a => a.finished),
    )
  })
  await p.waitForTimeout(250)
  await captureHidden(app, resolve('artifacts', file + '.png'))
}
async function resize(width, height) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const w = BrowserWindow.getAllWindows()[0]
      if (w.isVisible() || w.isFocused()) throw Error('Expected a hidden app')
      w.setSize(...size)
    },
    [width, height],
  )
  await p.waitForTimeout(300)
}
async function run(flow, id = 'dialog') {
  const rid = await call('run', { flow, id, text: '本地测试消息' })
  let result
  await wait(async () => {
    result = await call('runInfo', { id: rid })
    return result.status !== 'running'
  })
  return result
}
async function send() {
  await p.locator('.direct-input textarea').fill('请核对 API 变更。')
  await title('发送消息')
  await p.locator('.direct-msg.ai').first().waitFor()
  const snapshot = await state()
  return call('runInfo', { id: snapshot.runs[0].id })
}
async function noOverflow() {
  const bad = await p
    .locator(
      '.settings,.settings .choice-detail,.direct-foot,.binding,.direct-options,.binding .field-grid,.binding label',
    )
    .evaluateAll(list =>
      list
        .filter(e => e.clientWidth > 0 && e.scrollWidth - e.clientWidth > 2)
        .map(e => [e.className, e.scrollWidth - e.clientWidth]),
    )
  assert.deepEqual(bad, [], 'Unexpected horizontal overflow: ' + JSON.stringify(bad))
}
async function lacksSecret(obj) {
  const raw = JSON.stringify(obj)
  for (const key of [secret, newSecret, 'never-import-this']) assert.equal(raw.includes(key), false)
}
try {
  await launch()
  await resize(1380, 900)
  await call('saveSettings', { value: config })
  await wait(async () => Object.keys((await state()).probes).length === 8)
  assert.equal((await state()).probes.pi.ok, false, 'only the sandbox has a Pi CLI')
  await title('新对话')
  assert.equal(await field('执行器').inputValue(), 'codex')
  await field('运行环境').selectOption(box.id)
  assert.equal(await field('执行器').inputValue(), 'pi')
  await click('添加来源', p.locator('.binding'))
  assert.equal(await field('来源 Agent').inputValue(), 'pi')
  assert.equal(await field('来源环境').inputValue(), box.id)
  await field('来源名称').fill('研发网关')
  await click('从当前环境读取')
  await field('发现的配置').selectOption('0')
  assert.equal(await field('来源目标').inputValue(), 'team')
  assert.equal(await field('来源模型').inputValue(), 'review-fast\nreview-pro')
  assert.ok(!(await p.locator('.settings').innerText()).includes('never-import-this'))
  await screenshot('180-source')
  await click('保存并使用')
  await p.locator('.settings').waitFor({ state: 'hidden' })
  const src = (await state()).settings.sources[0]
  assert.equal(await field('模型来源').inputValue(), src.id)
  assert.equal(await field('聊天模型').inputValue(), 'review-fast')
  await field('运行环境').selectOption('')
  assert.equal(await field('模型来源').inputValue(), '')
  assert.equal(await field('聊天模型').inputValue(), '')
  assert.equal(
    await field('模型来源')
      .locator('option[value="' + src.id + '"]')
      .count(),
    0,
  )
  await field('运行环境').selectOption(box.id)
  await field('模型来源').selectOption(src.id)
  await field('聊天模型列表').selectOption('review-pro')
  const first = await send()
  assert.equal(first.agent, 'pi')
  assert.equal(first.status, 'success', first.error)
  assert.equal(first.sandbox, box.name)
  assert.equal(first.sourceName, '研发网关')
  assert.match(first.command, /--provider team --model review-pro/)
  await lacksSecret(first)
  console.log(
    'PASS · discovered isolated Pi source directly from default Codex chat, selected model, confirmed actual CLI invocation',
  )
  await settings('执行器方案')
  await click('新建执行器')
  await field('执行器名称').fill('快速审查')
  await field('运行环境').selectOption(box.id)
  assert.equal(await field('方案 Agent').inputValue(), 'pi')
  await field('模型来源').selectOption(src.id)
  await click('保存执行器')
  await title('将 快速审查 设为工作台默认')
  await wait(async () => !!(await state()).settings.defaultProfileId)
  const profile = (await state()).settings.profiles[0]
  await tab('角色库')
  await click('新建角色')
  await field('角色名称').fill('接口审查')
  await field('角色职责').fill('兼容性审查员')
  await field('角色指令').fill('关注请求字段变更，给出兼容性证据。')
  await field('角色技能').selectOption('code-review')
  await click('保存角色')
  await title('用 接口审查 创建 Bot')
  await field('Bot 名称').fill('接口 CR')
  assert.equal(await field('执行器方案').inputValue(), '$follow')
  assert.equal(await field('执行器').inputValue(), 'pi')
  assert.equal(await field('运行环境').inputValue(), box.id)
  await field('执行器方案').selectOption(profile.id)
  await noOverflow()
  await screenshot('180-bot')
  await click('保存 Bot')
  await p.locator('[title="编辑 接口 CR"]').waitFor()
  const bot = (await state()).settings.bots[0]
  assert.equal(bot.sourceId, src.id)
  assert.equal(bot.roleId, (await state()).settings.personas[0].id)
  await title('复制 接口 CR')
  await field('Bot 名称').fill('独立复核')
  await field('执行器').selectOption('claude')
  assert.equal(await field('运行环境').inputValue(), '')
  assert.equal(await field('模型来源').inputValue(), '')
  assert.equal(await field('执行器方案').inputValue(), '')
  await field('Bot 模型').fill('sonnet')
  await click('保存 Bot')
  await p.locator('[title="编辑 独立复核"]').waitFor()
  await screenshot('180-library')
  await close()
  await title('新对话')
  assert.equal(await field('运行环境').inputValue(), box.id)
  await field('选择 Bot').selectOption(bot.id)
  await field('聊天模型列表').selectOption('review-pro')
  await noOverflow()
  await screenshot('180-chat')
  await click('恢复 Bot 配置')
  assert.equal(await field('聊天模型').inputValue(), 'review-fast')
  assert.equal(await field('执行器方案').inputValue(), profile.id)
  await field('聊天模型列表').selectOption('review-pro')
  const cr = await send()
  assert.match(cr.prompt, /关注请求字段变更/)
  assert.equal(cr.sourceId, src.id)
  assert.equal(cr.model, 'review-pro')
  await title('更换 Bot、Agent 或模型')
  await field('聊天模型列表').selectOption('review-fast')
  await title('更换 Bot、Agent 或模型')
  await p.locator('.direct-input textarea').fill('再看一下边界条件。')
  await title('发送消息')
  await p.locator('.direct-msg.ai').nth(1).waitFor()
  const changed = await call('runInfo', { id: (await state(cr.flow)).runs[0].id })
  assert.equal(changed.model, 'review-fast')
  assert.equal(changed.sourceId, src.id)
  assert.match(changed.command, /--provider team --model review-fast/)
  assert.equal((await state()).settings.profiles[0].model, 'review-fast')
  assert.equal((await state()).settings.bots.find(b => b.id === bot.id).model, 'review-fast')
  console.log(
    'PASS · reusable role, two Bots, workspace profile, per-chat override, no mutation of library settings',
  )

  const flow = await call('new', {
    data: { name: '订单查询兼容性', root, goal: '新增可选字段并保持旧版客户端正常运行' },
    materials: [{ name: '接口说明', content: '保持客户端兼容' }],
  })
  const initial = (await state(flow)).flow.steps.find(s => s.id === 'read')
  assert.equal(initial.agent, 'pi')
  assert.equal(initial.sandbox, box.id)
  assert.equal(initial.sourceId, src.id)
  await p.reload()
  await p.locator('.workbench').waitFor()
  const panel = p.locator('.workbench .usage-panel')
  await panel.locator('[data-usage="total"]').click()
  await click('模型来源', panel)
  await panel
    .locator('tbody')
    .getByText(/研发网关 · Pi · 代码审查/)
    .waitFor()
  await panel.locator('.usage-toggle').click()
  await p.locator('[data-project="' + flow + '"]').click()
  await p.locator('[data-id="read"] .node-owner').click()
  await field('选择 Bot').selectOption(bot.id)
  await noOverflow()
  await screenshot('180-assign')
  await click('应用')
  await wait(async () => (await state(flow)).flow.steps.find(s => s.id === 'read').bot.id === bot.id)
  await settings('角色库')
  await title('编辑 接口审查')
  await field('角色指令').fill('重点核对删除字段和兼容性。')
  await click('保存角色')
  await p.locator('[title="编辑 接口审查"]').waitFor()
  const lib = (await state()).settings
  assert.equal(lib.bots.filter(b => b.instructions.includes('重点核对删除字段')).length, 2)
  const prior = (await state(flow)).flow.steps.find(s => s.id === 'read')
  assert.match(prior.bot.instructions, /关注请求字段/)
  const oldChat = (await state(cr.flow)).flow.steps[0]
  assert.match(oldChat.bot.instructions, /关注请求字段/)
  await tab('通用')
  await field('工作台默认方案').selectOption('')
  await field('执行器').selectOption('claude')
  await field('主题').selectOption('dark')
  await click('保存设置')
  await p.locator('.settings').waitFor({ state: 'hidden' })
  await resize(1090, 690)
  await title('新对话')
  assert.equal(await field('执行器').inputValue(), 'claude')
  await field('选择 Bot').selectOption('builtin-analysis')
  assert.equal(await field('执行器').inputValue(), 'claude')
  await field('选择 Bot').selectOption(bot.id)
  assert.equal(await field('执行器').inputValue(), 'pi')
  await noOverflow()
  await screenshot('180-compact')
  const result = await run(flow, 'read')
  assert.equal(result.status, 'success', result.error)
  assert.match(result.prompt, /关注请求字段/)
  assert.equal(result.sourceId, src.id)
  await resize(1380, 900)
  console.log(
    'PASS · new nodes use default profile, assigned node and conversation retain prior role after two linked Bots change, compact dark theme',
  )
  await settings('模型来源')
  await click('添加来源')
  await field('来源 Agent').selectOption('codex')
  await field('来源方式').selectOption('gateway')
  await field('网关密钥').fill(secret)
  await field('来源方式').selectOption('provider')
  await field('来源方式').selectOption('gateway')
  assert.equal(await field('网关密钥').inputValue(), '')
  await field('来源名称').fill('独立网关')
  await field('来源 Agent').selectOption('claude')
  await field('来源目标').fill(endpoint)
  await field('网关密钥').fill(secret)
  await field('来源模型').fill('network-test')
  await click('保存来源')
  await p.locator('[title="编辑 独立网关"]').waitFor()
  const gateway = (await state()).settings.sources.find(s => s.agent === 'claude')
  await close()
  await title('新对话')
  await field('模型来源').selectOption(gateway.id)
  const initialRun = await send()
  assert.equal(initialRun.status, 'success', initialRun.error)
  const usage = await call('usage', { flow: initialRun.flow })
  assert.equal(usage[0].sourceName, gateway.name)
  assert.equal(usage[0].sourceId, gateway.id)
  assert.ok(JSON.stringify(initialRun).includes(digest(secret)))
  assert.ok(!initialRun.command.includes(endpoint))
  await lacksSecret(initialRun)
  await lacksSecret(await state())
  await settings('模型来源')
  await title('编辑 独立网关')
  assert.equal(await field('网关密钥').inputValue(), '')
  await field('网关密钥').fill(newSecret)
  await click('保存来源')
  await p.locator('[title="编辑 独立网关"]').waitFor()
  await close()
  await app.close()
  app = undefined
  function checkDisk() {
    for (const ext of ['', '-wal', '-shm']) {
      const file = join(data, 'studio.sqlite' + ext)
      if (existsSync(file)) {
        const bytes = readFileSync(file)
        for (const key of [secret, newSecret]) assert.equal(bytes.includes(Buffer.from(key)), false)
      }
    }
  }
  checkDisk()
  await launch()
  const restored = await run(initialRun.flow)
  assert.equal(restored.status, 'success', restored.error)
  assert.ok(JSON.stringify(restored).includes(digest(newSecret)))
  await lacksSecret(restored)
  const { settings: next } = await state()
  await call('saveSettings', { value: { ...next, sources: next.sources.filter(s => s.id !== gateway.id) } })
  const blocked = await run(initialRun.flow)
  assert.equal(blocked.status, 'error')
  assert.match(blocked.error, /来源已移除/)
  assert.equal(blocked.command, '')
  checkDisk()
  await lacksSecret(await state())
  assert.deepEqual(errors, [])
  console.log(
    'PASS · encrypted credential rotation and restart, no plaintext in SQLite or trace, missing source stops before CLI',
  )
} catch (e) {
  if (p && !p.isClosed()) {
    await p
      .locator('input[type=password]')
      .evaluateAll(nodes =>
        nodes.forEach(el => {
          el.value = ''
        }),
      )
      .catch(() => {})
    await captureHidden(app, resolve('artifacts/180-failure.png')).catch(() => {})
    console.error(errors.slice(0, 3))
  }
  throw e
} finally {
  if (app) await app.close()
}
