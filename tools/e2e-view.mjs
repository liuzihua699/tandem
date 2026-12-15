// Exercise the shipped renderer and IPC with an isolated local profile and offline content.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { step } from '../src/shared/workflow.ts'
import { captureHidden } from './desktop.mjs'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'view-'))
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
const call = (cmd, data = {}) => p.evaluate(req => window.tandem.invoke(req), { cmd, ...data })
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
const job = engine.create({ name: '订单归档与批量筛选', root, goal: '批量处理订单、打印并导出结果。' }, [])
const second = engine.create({ name: '工单分组', root, goal: '为工单增加分组。' }, [])
job.tickets = Array.from({ length: 25 }, (_, i) => ({
  id: 'T' + (i + 1),
  title: '订单处理步骤 ' + (i + 1),
  brief: '处理订单',
  criteria: ['检查结果'],
  after: i ? ['T' + i] : [],
}))
job.steps.push(
  ...job.tickets.flatMap((t, i) => [
    {
      ...step(t.id + '-build', '实现与自测', 'build', 2, i ? ['T' + i + '-review'] : ['plan']),
      ticket: t.id,
    },
    { ...step(t.id + '-review', '代码审查', 'review', 2, [t.id + '-build']), ticket: t.id },
  ]),
)
seed.save(job)
seed.close()
const phase = async name => {
  await p.locator('.stage[title="' + name + '"]').click()
}
const view = async () => {
  await p.locator('.react-flow__node').first().waitFor({ state: 'attached' })
  await p.waitForFunction(() =>
    document.querySelector('.react-flow__viewport')?.style.transform.includes('scale('),
  )
  await p.waitForTimeout(1200)
  return p.locator('.react-flow__viewport').evaluate(el => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform)
    const { clientWidth: w, clientHeight: h } = el.closest('.canvas-view')
    return [m.a, (w / 2 - m.e) / m.a, (h / 2 - m.f) / m.a]
  })
}
// Hidden Electron windows can deliver animation frames a second apart. Wait for the actual transform.
const waitForZoomIn = previous =>
  p.waitForFunction(
    z =>
      new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a >
      z,
    previous,
    { polling: 30 },
  )
const same = (actual, expected) =>
  actual.forEach((n, i) =>
    assert.ok(Math.abs(n - expected[i]) < (i ? 0.1 : 0.001), JSON.stringify({ actual, expected })),
  )
const visibleCards = () =>
  p.locator('.react-flow__node').evaluateAll(nodes => {
    const box = nodes[0].closest('.canvas-view').getBoundingClientRect()
    return nodes
      .filter(el => {
        const r = el.getBoundingClientRect()
        return r.left > box.left && r.top > box.top && r.right < box.right && r.bottom < box.bottom
      })
      .map(el => el.dataset.id)
      .sort()
  })
const zoom = async () => {
  const pane = await p.locator('.canvas-view').boundingBox()
  const x = pane.x + pane.width * 0.5,
    y = pane.y + pane.height * 0.42
  await p.mouse.move(x, y)
  for (let i = 0; i < 7; i++) {
    await p.mouse.wheel(0, -230)
    await p.waitForTimeout(70)
  }
  await p.waitForTimeout(260)
  await p.mouse.move(pane.x + 100, pane.y + 130)
  await p.mouse.down()
  await p.mouse.move(pane.x + 160, pane.y + 185, { steps: 6 })
  await p.mouse.up()
  return view()
}
try {
  await start()
  await rail(job.id).click()
  await phase('开发任务')
  const first = await view()
  assert.ok(first[0] >= 0.77)
  await click('步骤连线')
  const base = await view()
  assert.equal(await p.locator('.react-flow__node[data-id*="-build"]').count(), 25)
  const picked = await zoom()
  const onScreen = await visibleCards()
  assert.ok(onScreen.length > 0 && onScreen.length < 10, JSON.stringify(onScreen))
  assert.ok(picked[0] > base[0] * 2, JSON.stringify({ base, picked }))
  await phase('需求对齐')
  const aligned = await view()
  await phase('开发任务')
  same(await view(), picked)
  await p.locator('[title="收起节点详情"]').click()
  same(await view(), picked)
  await p.locator('[title="列表视图"]').click()
  await p.locator('[title="画布视图"]').click()
  same(await view(), picked)
  await click('任务图')
  const tasksBefore = await view()
  const tasks = await zoom()
  assert.ok(tasks[0] > tasksBefore[0])
  await click('步骤连线')
  same(await view(), picked)
  await click('任务图')
  same(await view(), tasks)
  await phase('需求对齐')
  same(await view(), aligned)
  await rail(second.id).click()
  await rail(job.id).click()
  await phase('开发任务')
  same(await view(), tasks)
  await click('步骤连线')
  same(await view(), picked)
  assert.deepEqual(await visibleCards(), onScreen)
  await shot('98-resume')
  await click('任务图')
  same(await view(), tasks)
  await app.close()
  await start()
  await rail(job.id).click()
  await phase('开发任务')
  same(await view(), tasks)
  await click('步骤连线')
  same(await view(), picked)
  assert.deepEqual(await visibleCards(), onScreen)
  await p.locator('.zoom').click()
  same(await view(), base)
  await phase('需求拆分')
  await phase('开发任务')
  same(await view(), base)
  await p.locator('[title="放大"]').click()
  await waitForZoomIn(base[0])
  const toolbar = await view()
  assert.ok(toolbar[0] > base[0])
  await phase('需求对齐')
  await phase('开发任务')
  same(await view(), toolbar)
  const pane = await p.locator('.canvas-view').boundingBox()
  await p.mouse.move(pane.x + pane.width * 0.6, pane.y + pane.height * 0.6)
  await p.mouse.wheel(0, -210)
  await waitForZoomIn(toolbar[0])
  await phase('需求对齐')
  await phase('开发任务')
  assert.ok((await view())[0] > toolbar[0])
  assert.deepEqual(errors, [])
  console.log(
    'PASS · 50 nodes, wheel/pan, phase, inspector resize, list, task graph, demand switch, restart, explicit fit, toolbar and immediate switch',
    base[0],
    picked[0],
    onScreen,
  )
} finally {
  await app?.close()
}
