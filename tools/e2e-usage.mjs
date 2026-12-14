// Exercise the shipped renderer and IPC with an isolated local profile and offline content.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { captureHidden } from './desktop.mjs'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'usage-'))
const profile = join(root, 'profile')
mkdirSync(profile)
const env = { ...process.env, TANDEM_TEST_HIDDEN: '1', TANDEM_DATA_DIR: profile }
delete env.ELECTRON_RUN_AS_NODE
const exe = process.argv[2]
const launch = () =>
  electron.launch({
    ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
    env,
    timeout: 40000,
  })
const errors = []
let app, p
const start = async () => {
  app = await launch()
  p = await app.firstWindow()
  p.setDefaultTimeout(12000)
  p.on('pageerror', e => errors.push(e.message))
  await p.locator('.workbench').waitFor()
  await app.evaluate(({ BrowserWindow }) => {
    const [w] = BrowserWindow.getAllWindows()
    if (w.isVisible() || w.isFocused()) throw Error('Unexpected visible window')
    w.setSize(1366, 820)
  })
}

const click = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first().click()
const rail = id => p.locator('[data-project="' + id + '"]')
const shot = async name => {
  await p.waitForTimeout(450)
  await captureHidden(app, resolve('artifacts', name + '.png'))
}

const seed = new Store(join(profile, 'studio.sqlite'))
const engine = new Engine(
  seed,
  () => '',
  () => {},
  join(profile, 'spaces'),
)

const job = engine.create({ name: '订单导出与权限校验', root, goal: '按角色导出订单并记录审计日志。' }, [])
job.root = 'D:/workspace/order-service'
const chat = engine.chat({ root: '', agent: 'codex' })
const other = engine.create({ name: '结算页支持多币种', root, goal: '按结算币种展示价格。' }, [])
const then = new Date()
then.setHours(0, 0, 0, 0)
let total = 0,
  projectTotal = 0,
  oldTotal = 0
for (let i = 0; i < 48; i++) {
  const flow = i % 7 === 0 ? chat : i % 3 === 0 ? other : job
  const old = i % 8 === 1
  const start = old
    ? +then - (1 + (i % 6)) * 86400000 + 15600000
    : +then + Math.floor(((Date.now() - Number(then)) * i) / 50)
  const agent = i % 4 === 0 ? 'claude' : i % 4 === 1 ? 'pi' : 'codex'
  const names = { codex: 'gpt-5.4', claude: 'claude-sonnet-4-6', pi: 'gemini-3-pro' }
  const model = names[agent]
  const k = (((i + 6) * 127) % 73) + 2
  const cached = k * 773,
    fresh = k * 152,
    output = k * 62
  const detail =
    agent === 'codex'
      ? { input_tokens: cached + fresh, cached_input_tokens: cached, output_tokens: output }
      : agent === 'pi'
        ? { cacheRead: cached, input: fresh, output }
        : {
            cache_read_input_tokens: cached,
            input_tokens: fresh,
            output_tokens: output,
            total_cost_usd: k / 500,
          }
  const node = i % 2 ? 'read' : 'repository'
  const title = flow === chat ? '直接对话' : node === 'read' ? 'AI 研读文档' : '代码仓库'
  const id = 'sim-' + i
  seed.start(
    flow,
    {
      id,
      flow: flow.id,
      node,
      title,
      agent,
      model,
      start,
      end: start + 85000 + k * 1823,
      status: i === 10 ? 'error' : 'success',
      host: 'native',
      command: 'private command',
    },
    'private prompt',
  )
  seed.append(id, { kind: 'usage', at: start + 100, title: 'Token 用量', detail: JSON.stringify(detail) })
  const sum = cached + fresh + output
  if (!old) total += sum
  if (job === flow) projectTotal += sum
  oldTotal += sum
}
seed.close()
try {
  await start()
  const area = p.locator('.usage-panel')
  const metric = id => area.locator('[data-usage="' + id + '"]')
  const verify = async n => {
    await p.waitForFunction(
      n =>
        document
          .querySelector('[data-usage="total"]')
          ?.parentElement.title.includes(n.toLocaleString('zh-CN') + ' Token'),
      n,
    )
  }
  await verify(total)
  assert.equal(await metric('hit').innerText(), '83.6%')
  assert.equal(await metric('count').innerText(), '42')
  await shot('94-usage-workbench')
  await metric('total').click()
  await area.locator('.usage-bars button').first().hover()
  await area.locator('.usage-tooltip').waitFor()
  await shot('95-usage-expanded')
  const range = area.getByLabel('统计时间')
  await range.selectOption('all')
  await verify(oldTotal)
  assert.ok((await area.innerText()).includes('CLI 费用估算'))
  const source = area.getByLabel('统计来源')
  await source.selectOption('chat')
  assert.equal(await metric('count').innerText(), '7')
  await source.selectOption('all')
  assert.equal(await metric('count').innerText(), '48')
  await area.getByLabel('筛选执行器').selectOption('claude')
  assert.equal(await area.locator('tbody tr').count(), 1)
  await area.getByLabel('筛选模型').selectOption('claude-sonnet-4-6')
  await click('运行明细', area)
  assert.ok((await area.locator('tbody tr').count()) > 1)
  assert.ok(!(await area.innerText()).includes('private'))
  await rail(job.id).click()
  await click('交付总览', p.locator('.project-tabs'))
  await verify(projectTotal)
  await metric('duration').click()
  await click('节点', area)
  await area.scrollIntoViewIfNeeded()
  await shot('96-usage-delivery')
  assert.equal(await area.locator('tbody tr').count(), 2)
  await p.locator('.project-tabs button').filter({ hasText: '需求资料' }).click()
  const generic = p.locator('.library .select select').first()
  await generic.waitFor()
  assert.equal(await generic.evaluate(el => getComputedStyle(el).appearance), 'base-select')
  await generic.click()
  await p.locator('select:open').waitFor({ state: 'attached' })
  await shot('97-source-picker')
  await p.keyboard.press('Escape')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 750))
  await click('交付总览', p.locator('.project-tabs'))
  await area.locator('.usage-toggle').click()
  await p.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await p.mouse.move(10, 240)
  await p.waitForTimeout(700)
  await area.scrollIntoViewIfNeeded()
  await shot('99-usage-compact')
  assert.ok(await area.evaluate(el => el.clientWidth === el.scrollWidth))
  assert.deepEqual(errors, [])
  console.log(
    'PASS · historical usage, date, model, scope, totals, time, cache, tabs, compact and source dropdown',
  )
} finally {
  await app?.close()
}
