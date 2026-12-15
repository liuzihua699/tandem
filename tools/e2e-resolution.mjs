import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { _electron as electron } from 'playwright'
import { defaults, agents } from '../src/shared/types.ts'
import { parsePlan } from '../src/shared/tickets.ts'
import { checklist } from '../src/shared/workflow.ts'
import { captureHidden, enterProject } from './desktop.mjs'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'tandem-fixture-resolution-'))
const repo = join(root, '调拨服务')
mkdirSync(repo)
const command = join(root, 'fixture.cmd')
copyFileSync('tools/fixtures/resolution.cjs', join(root, 'resolution.cjs'))
writeFileSync(command, '@echo off\r\n"' + process.execPath + '" "%~dp0resolution.cjs" %*\r\n')
const settings = structuredClone(defaults)
for (const agent of agents)
  settings.agents[agent] = { host: 'native', executable: command, distro: '', model: '' }
const env = { ...process.env, TANDEM_TEST_HIDDEN: '1', TANDEM_DATA_DIR: join(root, 'test-data') }
delete env.ELECTRON_RUN_AS_NODE
const exe = process.argv[2]
const app = await electron.launch({
  ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
  env,
  timeout: 45000,
})
const p = await app.firstWindow()
const errors = []
p.on('pageerror', e => errors.push(e.message))
p.setDefaultTimeout(10500)
let id
const call = (cmd, data = {}) => p.evaluate(o => window.tandem.invoke(o), { cmd, flow: id, ...data })
const snap = () => call('boot')
const step = async id => (await snap()).flow.steps.find(n => n.id === id)
const act = data => call('change', { data })
const approve = (id, text) => act({ type: 'approve', id, text })
const click = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first().click()
const wait = async fn => {
  const end = Date.now() + 24000
  while (!(await fn())) {
    if (Date.now() > end) throw Error('Timeout ' + fn)
    await p.waitForTimeout(100)
  }
}
const shot = async name => {
  await p.evaluate(() =>
    document
      .getAnimations()
      .filter(a => a.effect?.getTiming().iterations !== Infinity)
      .forEach(a => a.finish()),
  )
  await p.waitForTimeout(600)
  await captureHidden(app, resolve('artifacts', name + '.png'))
}
const run = async (id, text = '') => {
  const key = await call('run', { id, text })
  await wait(async () => (await step(id)).status !== 'running')
  const info = await call('runInfo', { id: key })
  assert.equal(info.status, 'success', id + ' ' + info.error)
  return info
}
const fit = async () => {
  for (const el of await p
    .locator('.resolution-card:visible, .release-list:visible,.resolution-policy:visible')
    .all())
    assert.ok(await el.evaluate(n => n.scrollWidth <= n.clientWidth + 2), 'horizontal overflow')
}
const data = (initial, retry) => ({ initial, retry, evidence: true })
const done = (body, checks = []) =>
  body + '\nTANDEM_REPORT ' + JSON.stringify({ kind: 'done', checks }) + '\n[TANDEM:PASS]'
const stuck = (body, kind, summary, impact, next, source) =>
  body + '\nTANDEM_REPORT ' + JSON.stringify({ kind, summary, impact, next, source }) + '\n[TANDEM:BLOCKED]'
const title = '调拨单支持安全重试'
const second = '调拨单展示处理结果'
const tickets = [
  {
    id: 'T1',
    title,
    brief: '同一笔调拨只扣减一次库存。',
    criteria: ['重试不再扣减'],
    files: ['src/order.ts'],
    after: [],
    strategy: 'delivery',
    covers: [1],
  },
  {
    id: 'T2',
    title: second,
    brief: '展示调拨结果和库存变化。',
    criteria: ['状态可见'],
    files: ['src/detail.ts'],
    after: ['T1'],
    strategy: 'delivery',
    covers: [2],
  },
]
const check = '上线前在目标库核对唯一索引，缺少时先执行迁移再发布。'
const business = '调拨失败后，列表还要保留这笔记录吗？'
const recommendation = '保留失败记录，并显示失败原因。'
const fixture = {
  default: data('已核对范围和入口调用。'),
  '编写 Spec': data('- [ ] 调拨重试只扣一次\n- [ ] 展示处理结果'),
  开始实施: data(JSON.stringify({ tickets })),
  [title]: data(
    stuck(
      '首次运行发现重试会重复扣减。',
      'technical',
      '重复请求可能多扣库存',
      '库存数会不准确',
      '检查写入顺序并补回归测试',
    ),
    done('已按调拨单号去重，重试用例通过。', [check]),
  ),
  [second]: data(
    stuck(
      '业务规则对失败记录的展示有两种相反的要求。',
      'business',
      business,
      '如果不保留，仓库人员就无法在列表里追查失败原因。',
      recommendation,
    ),
  ),
  集成验证: data(done('已复核两条验收条件和回归测试。')),
}
const write = () => writeFileSync(join(repo, '.test-workspace'), JSON.stringify(fixture))
write()
try {
  await p.locator('.workbench').waitFor()
  await app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    if (win.isVisible() || win.isFocused()) throw Error('Expected a hidden test')
    win.setSize(1440, 900)
  })
  await call('saveSettings', { value: settings })
  await click('新建需求')
  await p.getByPlaceholder('例如，报销单多级审批').fill('仓库调拨 · 库存与状态')
  await p.locator('#project-root').fill(repo)
  await p.getByPlaceholder(/希望为谁解决/).fill('调拨失败后可安全重试，并在列表中看到处理结果。')
  const policy = p.locator('.resolution-policy')
  const auto = policy.getByRole('checkbox').nth(0)
  assert.ok(await auto.isChecked())
  assert.ok(!(await policy.getByRole('checkbox').nth(1).isChecked()))
  await auto.uncheck()
  assert.equal(await policy.getByRole('checkbox').count(), 1)
  await auto.check()
  await policy.getByRole('checkbox').nth(1).check()
  await fit()
  await shot('110-auto-policy')
  await click('创建需求')
  await p.locator('[data-id="read"]').waitFor()
  id = (await snap()).flow.id
  assert.ok((await snap()).flow.autoConsult)
  await approve('meeting', '根据调拨单号识别重复请求。')
  await run('read')
  await run('repository')
  await run('ask')
  await run('ask', '完全信任你，不必再提问了。')
  await approve('ask')
  await run('challenge', '重试时如何展示结果？')
  await approve('challenge')
  await run('spec')
  await approve('spec')
  await approve('sign')
  const plan = await run('plan')
  assert.match(plan.prompt, /已表达少打扰偏好/)
  await act({
    type: 'plan',
    tickets: parsePlan((await step('plan')).revisions.at(-1).content),
    requireToolTrace: true,
  })
  await p.reload()
  await enterProject(p, id)
  await p.locator('.stage[title="开发任务"]').click()
  const task = key => p.locator('.task-view [data-id="' + key + '"] .delivery-open')
  const inspector = p.locator('.inspector')
  await task('T1-build').click()
  await click('开始执行', inspector)
  await click('允许写入', p.getByRole('dialog'))
  await wait(async () => (await step('T1-build')).status === 'done')
  const runs = (await snap()).runs.filter(r => r.node === 'T1-build')
  assert.equal(runs.length, 2)
  assert.ok(runs.some(r => r.followUpOf))
  assert.equal((await step('T2-build')).status, 'idle')
  await inspector.getByText('上线前核验', { exact: true }).waitFor()
  assert.doesNotMatch(await inspector.innerText(), /TANDEM_REPORT|需复核/)
  await task('T2-build').click()
  await click('开始执行', inspector)
  const card = inspector.locator('.resolution-card')
  await card.getByText(business).waitFor()
  assert.match(await card.innerText(), /需要你决定/)
  assert.doesNotMatch(await inspector.innerText(), /TANDEM_REPORT/)
  assert.equal((await snap()).runs.filter(r => r.node === 'T2-build').length, 1)
  await fit()
  await shot('111-business-decision')
  await click('让 Bot 查证', card)
  await wait(async () => (await step('T2-build')).revisions.length === 2)
  const checked = await step('T2-build')
  assert.equal(checked.status, 'waiting')
  assert.match(checked.messages.filter(m => m.role === 'human').at(-1).text, /暂不采纳建议/)
  assert.equal((await snap()).runs.filter(r => r.node === 'T2-build').length, 2)
  await click('填入建议', card)
  const draft = inspector.locator('.composer textarea')
  assert.ok((await draft.inputValue()).includes(recommendation))
  assert.equal((await step('T2-build')).status, 'waiting')
  fixture[second] = data(
    stuck(
      '需要核实上游数据。',
      'upstream',
      '入库结果通过什么标识关联？',
      '关联错误会显示其他调拨单的数据。',
      '核对调拨接口使用的标识。',
      'T1-build',
    ),
    done('调拨单和库存记录已按单号关联。'),
  )
  fixture['协作 · ' + title] = { ...data('用调拨单号关联，已核对调用入口。'), readOnly: true }
  write()
  await inspector.locator('.composer .send').click()
  await wait(async () => (await step('T2-build')).revisions.length === 3)
  assert.equal((await step('T2-build')).status, 'waiting')
  await p.locator('.project-tabs').getByText('交付总览').click()
  await p.locator('.technical-queue').getByText('技术排查与验证').waitFor()
  assert.equal(await p.getByText('需要你处理', { exact: true }).count(), 0)
  await p.locator('.technical-queue > button').first().click()
  await inspector.getByText('待上游补充', { exact: true }).first().waitFor()
  if (!(await card.getByText('询问上游并继续').isVisible())) await click('去对话处理', card)
  await click('询问上游并继续', card)
  await wait(async () => (await step('T2-build')).status === 'done')
  assert.equal((await step('T2-build')).revisions.length, 4)
  const state = await snap()
  assert.equal(state.flow.exchanges.at(-1).status, 'success')
  const retry = state.runs.find(r => r.node === 'T2-build' && r.followUpOf)
  assert.ok(retry)
  assert.match((await call('runInfo', { id: retry.id })).prompt, /用调拨单号关联/)
  const verify = await run('verify')
  assert.ok(verify.prompt.includes(check))
  assert.equal((await step('accept')).status, 'idle')
  await p.locator('.project-tabs').getByText('交付总览').click()
  const list = p.locator('.delivery .release-list')
  await list.getByText(check).waitFor()
  await list.scrollIntoViewIfNeeded()
  await fit()
  await shot('112-preflight')
  await click('记录结果', list)
  await list.getByLabel('核验依据').fill('预发布环境已核对，索引完整')
  await click('确认已核验', list)
  await list.getByText('预发布环境已核对，索引完整').waitFor()
  assert.deepEqual((await snap()).flow.checks, [])
  await p.reload()
  await enterProject(p, id)
  await p.locator('.project-tabs').getByText('交付总览').click()
  await list.getByText('预发布环境已核对，索引完整').waitFor()
  await click('撤销核验', list)
  await list.getByText('待核验', { exact: true }).waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 760))
  await p.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await list.evaluate(n => n.scrollIntoView({ block: 'center' }))
  await fit()
  await shot('113-preflight-dark')
  await assert.rejects(approve('accept'), /验收|勾选/)
  for (const c of checklist((await snap()).flow)) await act({ type: 'check', key: c.key, value: true })
  await approve('accept')
  assert.equal((await step('accept')).status, 'done')
  assert.equal((await step('T1-build')).revisions.at(-1).verified?.[0], undefined)
  assert.deepEqual(errors, [])
  console.log(
    'OK · hidden new demand, signed scope, single retry, decision, opt-in consultation, preflight persistence and manual sign-off',
  )
} catch (error) {
  console.error(
    errors,
    (
      await p
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-1200),
  )
  await shot('resolution-failure').catch(() => {})
  throw error
} finally {
  await app.close()
}
