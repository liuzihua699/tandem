// Exercise the shipped renderer and IPC with an isolated local profile and offline content.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { change, node, begin, settle } from '../src/shared/workflow.ts'
import { captureHidden } from './desktop.mjs'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'delivery-'))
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
    w.setSize(1512, 920)
  })
}
const flow = () => p.evaluate(async () => (await window.tandem.invoke({ cmd: 'boot' })).flow)
const click = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first().click()
const rail = id => p.locator('[data-project="' + id + '"]')
const shot = async name => {
  await p.evaluate(() =>
    document
      .getAnimations()
      .filter(a => a.effect?.getTiming().iterations !== Infinity)
      .forEach(a => a.finish()),
  )
  await p.waitForTimeout(620)
  await captureHidden(app, resolve('artifacts', name + '.png'))
}

const seed = new Store(join(profile, 'studio.sqlite'))
const engine = new Engine(
  seed,
  () => '',
  () => {},
  join(profile, 'spaces'),
)

const req = name => {
  const w = engine.create({ name, root, goal: '为订单提供可追溯的归档、检索和下载能力。' }, [])
  for (const s of w.steps) if (s.phase === 0) s.status = 'done'
  change(w, {
    type: 'save',
    id: 'spec',
    text: '# 订单归档\n- [ ] 导入订单重复提交时返回已有结果\n- [ ] 订单页可按日期筛选\n- [ ] 下载文件只包含当前筛选结果',
  })
  change(w, { type: 'approve', id: 'spec' })
  change(w, { type: 'approve', id: 'sign' })
  return w
}
const run = (w, id, text) => {
  begin(w, id, '开始', id)
  settle(w, id, id, { status: 'success', text })
}
const item = (id, title, after = [], strategy = 'delivery', covers = [1]) => ({
  id,
  title,
  brief: '完成' + title + '，保留原有订单记录。',
  criteria: ['已有订单数据保持完整'],
  after,
  strategy,
  covers,
})
const old = req('订单中心 · 已有任务')
const legacy = [
  ...[1, 2, 3].map(i => item('R' + i, '核对归档规则 ' + i, [], 'research')),
  ...[
    '增加归档状态字段',
    '归档接口支持幂等',
    '恢复已归档订单',
    '按客户查询订单',
    '增加订单导入入口',
    '订单筛选条件联动',
    '导出订单明细',
    '记录订单变更',
    '增加到期提醒',
    '按用户限制导出范围',
    '订单页增加批量操作',
    '订单详情展示变更记录',
    '导入失败后继续处理',
    '导出进度通知',
  ].map((title, i) => item('T' + (i + 1), title, i ? ['T' + i] : ['R1', 'R2', 'R3'], 'implementation', [2])),
  item('V1', '核对订单明细', ['T14'], 'validation', [3]),
  item('V2', '核对导出文件', ['T14'], 'validation', [3]),
]
change(old, { type: 'plan', tickets: legacy })
run(old, 'R1-research', '历史结论保留。\n[TANDEM:PASS]')
run(old, 'R2-research', '另一条结论。\n[TANDEM:PASS]')
run(old, 'R1-review', '需业务人员确认边界条件。\n[TANDEM:CHANGES]')
const legacyCount = old.steps.filter(s => s.ticket).length
assert.equal(legacyCount, 50)
for (const t of old.tickets) if (t.strategy === 'implementation') delete t.strategy
seed.save(old)
const fresh = req('批量导入与导出')
const tickets = [
  {
    ...item('T1', '订单导入接口支持幂等重试'),
    brief: '按订单号识别重复请求。对同一批次的重试，返回第一次导入的结果。',
    criteria: ['重复提交同一订单只创建一条记录', '重试返回原有的订单编号'],
    files: ['src/orders/import.ts', 'tests/import.test.ts'],
  },
  {
    ...item('T2', '订单页增加日期筛选', [], 'delivery', [2]),
    brief: '提供日期范围选择，离开列表再返回时保留上次的筛选条件。',
    criteria: ['切换页面后保留所选日期'],
  },
  {
    ...item('T3', '按筛选结果导出订单', ['T1', 'T2'], 'delivery', [3]),
    brief: '在列表工具栏提供下载入口，按当前筛选范围输出 CSV 文件。',
    criteria: ['文件中的订单与筛选范围一致'],
  },
]
run(fresh, 'plan', JSON.stringify({ tickets }))
seed.save(fresh)
const processPlan = req('旧格式的规划建议')
run(
  processPlan,
  'plan',
  JSON.stringify({ tickets: [item('R1', '内部调研', [], 'research', [1, 2, 3]), ...tickets] }),
)
seed.save(processPlan)
seed.close()
const phase = async name => p.locator('.stage[title="' + name + '"]').click()
const checkWidth = async () => {
  const overflow = await p
    .locator(
      '.task-strip, .has-work .tabbar, .has-work .task-detail, .task-actions, .task-node .delivery-open',
    )
    .evaluateAll(items =>
      items
        .filter(
          el =>
            el.scrollWidth > el.clientWidth + 1 ||
            (el.matches('.delivery-open') && el.scrollHeight > el.clientHeight + 1),
        )
        .map(el => [el.className, el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight]),
    )
  assert.deepEqual(overflow, [])
}
try {
  await start()
  await rail(fresh.id).click()
  await click('编辑并确认任务')
  assert.equal(await p.getByLabel('任务类型', { exact: true }).inputValue(), 'delivery')
  assert.equal(await p.locator('.plan-editor .choice').count(), 3)
  await shot('101-delivery-plan')
  await click('确认并生成节点')
  await p.locator('.task-view .task-node').first().waitFor()
  await p.locator('.task-detail').waitFor()
  const built = await flow()
  assert.deepEqual(
    built.steps.filter(s => s.ticket).map(s => s.id),
    ['T1-build', 'T2-build', 'T3-build'],
  )
  assert.deepEqual(node(built, 'T3-build').deps, ['T1-build', 'T2-build'])
  const card = id => p.locator('.task-view [data-id="' + id + '"] .delivery-open')
  const a = await card('T1-build').boundingBox(),
    b = await card('T2-build').boundingBox(),
    c = await card('T3-build').boundingBox()
  assert.ok(c.x > a.x && c.x > b.x && b.y !== a.y, JSON.stringify({ a, b, c }))
  assert.ok(Math.abs(c.y - (a.y + b.y) / 2) < 2, 'single join should be vertically balanced')
  assert.doesNotMatch(await p.locator('.task-view').innerText(), /调研与分析|编写失败测试|独立审查/)
  await card('T1-build').click()
  await p.mouse.move(30, 35)
  await p.locator('.toast').waitFor({ state: 'hidden' })
  const panel = p.locator('.inspector')
  for (const word of [
    '订单导入接口支持幂等重试',
    '按订单号识别重复请求',
    '重试返回原有的订单编号',
    'src/orders/import.ts',
    '开始执行',
    '关联的 Spec 条款',
  ])
    assert.ok((await panel.innerText()).includes(word), word)
  await checkWidth()
  await shot('102-delivery-cards')
  await card('T1-build').locator('.task-owner').click()
  await p.getByRole('dialog').getByText('分配 Bot', { exact: true }).first().waitFor()
  await click('取消', p.locator('dialog'))
  await card('T3-build').click()
  assert.equal(await panel.locator('.task-blockers .ref-row').count(), 2)
  await panel.locator('.task-blockers .ref-row').first().click()
  await panel.getByText(tickets[0].title, { exact: true }).waitFor()
  await click('开始执行', panel)
  await p.getByText('允许在这个工程中开发？').waitFor()
  await click('取消', p.locator('dialog'))
  assert.equal(node(await flow(), 'T1-build').status, 'idle')
  await rail(old.id).click()
  await phase('开发任务')
  await card('T1-test').waitFor()
  assert.equal(await p.locator('.task-node').count(), 14)
  assert.equal(await p.locator('.task-support option').count(), 6)
  await card('T1-test').click()
  await panel.getByText('增加归档状态字段', { exact: true }).waitFor()
  assert.equal(await panel.locator('.task-member').count(), 3)
  assert.equal(await panel.locator('.task-blockers .ref-row').count(), 3)
  await checkWidth()
  await shot('103-legacy-cards')
  await p.getByLabel('前置与验证', { exact: true }).selectOption('R1-review')
  await panel.getByText('核对归档规则 1', { exact: true }).waitFor()
  await panel.locator('.task-member').first().click()
  await panel
    .getByText(/历史结论保留/)
    .first()
    .waitFor()
  await p.getByLabel('定位任务', { exact: true }).selectOption('T11-test')
  await panel.getByText('订单页增加批量操作', { exact: true }).waitFor()
  await p.waitForTimeout(460)
  await click('步骤连线')
  await p.locator('[data-id="R1-review"]').waitFor()
  assert.equal(await p.locator('.react-flow__node[data-id^="T"]').count(), 42)
  await click('任务图')
  await card('T1-test').waitFor()
  await p.locator('[title="列表视图"]').click()
  assert.equal(await p.locator('.step-list .item-line').count(), 19)
  await p.locator('[title="画布视图"]').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 764))
  await p.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await p.waitForTimeout(500)
  await checkWidth()
  await shot('104-legacy-dark')
  const kept = await flow()
  assert.equal(kept.steps.filter(s => s.ticket).length, 50)
  assert.equal(node(kept, 'R1-review').status, 'waiting')
  assert.equal(
    node(kept, 'R1-research').revisions.at(-1).content,
    node(old, 'R1-research').revisions.at(-1).content,
  )
  await click('步骤连线')
  await click('合并测试与实施')
  await p.getByText(/从 50 减少到 36/).waitFor()
  await click('取消', p.locator('dialog'))
  assert.equal((await flow()).steps.filter(s => s.ticket).length, 50)
  await click('合并测试与实施')
  await click('确认合并步骤')
  await card('T1-build').waitFor()
  const updated = await flow()
  assert.equal(updated.steps.filter(s => s.ticket).length, 36)
  assert.equal(updated.steps.filter(s => s.kind === 'review').length, 14)
  assert.equal(node(updated, 'R1-review').status, 'waiting')
  assert.deepEqual(node(updated, 'T1-build').deps, ['R1-review', 'R2-review', 'R3-review'])
  assert.deepEqual(node(updated, 'T2-build').deps, ['T1-review'])
  assert.equal(node(updated, 'plan').revisions.length, 2)
  assert.equal(updated.writeAllowed, false)
  await rail(processPlan.id).click()
  await click('编辑并确认任务')
  assert.ok(await p.getByText('确认并生成节点').isDisabled())
  await p.getByText('按交付结果重新拆分').waitFor()
  await p.getByTitle('移除任务').click()
  assert.ok(await p.getByText('确认并生成节点').isEnabled())
  await click('取消', p.locator('dialog'))
  assert.deepEqual(errors, [])
  console.log(
    'PASS · new delivery plan, horizontal layout, two dependencies, permissions, 50 existing steps / 14 deliveries, legacy gates, outputs, navigation, compact and dark views, invalid proposals',
  )
} catch (e) {
  if (p) await shot('105-delivery-failure').catch(() => {})
  throw e
} finally {
  await app?.close()
}
