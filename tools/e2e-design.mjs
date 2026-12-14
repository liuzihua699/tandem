import { seedWorkflows } from './fixtures/workflows.mjs'
import { captureHidden, enterProject } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { strict as assert } from 'node:assert'
const exe = process.argv[2]
mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const profile = mkdtempSync(resolve('.local', 'tandem-design-'))
const env = { ...process.env, TANDEM_DATA_DIR: profile, TANDEM_TEST_HIDDEN: '1', TANDEM_TEST_FIXTURES: '1' }
const { parallel, empty, copy } = seedWorkflows(profile, true)
delete env.ELECTRON_RUN_AS_NODE
const launch = () =>
  electron.launch({
    ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
    env,
    timeout: 35000,
  })
let app = await launch(),
  p = await app.firstWindow()
const errors = []
function bind() {
  p.setDefaultTimeout(9000)
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 1250))
  })
}
bind()
const invoke = (cmd, opts = {}) => p.evaluate(x => window.tandem.invoke(x), { cmd, ...opts })
const state = () => invoke('boot')
const flow = async () => (await state()).flow
const button = (name, where = p) => where.getByRole('button', { name, exact: true }).first()
const click = async (name, where = p) => button(name, where).click()
const field = label => p.getByLabel(label, { exact: true })
const wait = async fn => {
  const start = Date.now()
  while (!(await fn())) {
    if (Date.now() - start > 14000) throw Error('Timeout ' + fn)
    await p.waitForTimeout(120)
  }
}
const shot = async name => {
  await p.waitForTimeout(450)
  await captureHidden(app, resolve('artifacts', name + '.png'))
}
const stage = async label => p.locator('button.stage').filter({ hasText: label }).click()
const tab = name => p.locator('.tab').filter({ hasText: name }).click()
async function add(title, kind, phase, after, mode = 'auto') {
  await click('添加节点')
  const dialog = p.locator('dialog.edit-node')
  await field('节点类型').selectOption(kind)
  await dialog.getByPlaceholder('例如，复核接口兼容性').fill(title)
  await field('所属阶段').selectOption(String(phase))
  await field('前置节点').selectOption(after || '')
  if (kind === 'custom') {
    await field('完成条件').selectOption(mode)
    await field('Matt 技能').selectOption('code-review')
    await field('执行器').selectOption('claude')
    await field('本节点模型 ID').fill('sonnet')
  }
  await dialog.locator('textarea').fill('执行 ' + title + ' 并记录结果')
  await click('添加节点', dialog)
  await dialog.waitFor({ state: 'hidden' })
  return (await flow()).steps.at(-1).id
}
async function reopen() {
  await app.close()
  app = await launch()
  p = await app.firstWindow()
  bind()
  await enterProject(p)
  await p.locator('.flow-tools').waitFor()
}
try {
  await enterProject(p)
  await p.locator('[data-id="ask"]').waitFor()
  const original = await flow()
  await click('新建需求')
  await p.locator('.preset').filter({ hasText: '空白画布' }).click()
  await p.getByPlaceholder('例如，报销单多级审批').fill('发布前复核')
  await shot('30-new')
  assert.equal(await button('仅编排草稿').count(), 0)
  await click('取消', p.locator('dialog'))
  await p.locator('[data-project="' + empty + '"]').click()
  await p.locator('.blank-stage').waitFor()
  assert.equal((await flow()).steps.length, 0)
  assert.ok(!/NaN/.test(await p.locator('body').innerText()))
  await click('编排阶段')
  await field('阶段名称 1').fill('现状分析')
  await click('添加阶段')
  await field('阶段名称 2').fill('方案复核')
  await click('添加阶段')
  await field('阶段名称 3').fill('结论签收')
  await shot('31-stages')
  await click('保存阶段')
  await stage('现状分析')
  const a = await add('核对旧接口', 'custom', 0)
  const b = await add('审查兼容性', 'custom', 1, a, 'check')
  const c = await add('记录发布决定', 'manual', 2, b)
  await click('节点设置')
  await p.locator('button').filter({ hasText: '前置依赖 · ' }).first().click()
  await field('传递内容 · 审查兼容性').selectOption('history')
  await click('完成')
  await stage('全流程')
  await p.locator('.overview-card').first().waitFor()
  await shot('32-custom')
  await click('运行流程')
  await wait(async () => (await flow()).steps.filter(n => n.status === 'done').length === 2)
  await stage('结论签收')
  await tab('协作')
  await field('接收节点').selectOption(b)
  await p.getByPlaceholder('希望对方补充什么信息或核对什么风险？').fill('请总结最需要人工确认的地方。')
  await click('发起协作')
  await click('引用到对话')
  assert.match(await p.locator('.composer textarea').inputValue(), /协作意见/)
  await tab('协作')
  await shot('33-consult')
  await tab('产出')
  await p.getByPlaceholder('填写确认内容或修改意见…').fill('已验证，建议继续。')
  await click('确认并交付')
  await wait(async () => (await flow()).steps.every(s => s.status === 'done'))
  await click('保存为模板')
  await p.getByLabel('模板名称').fill('发布前双重复核')
  await p.locator('dialog textarea').fill('先核对接口与兼容性，再由负责人签收。')
  await click('保存模板')
  await p.locator('.recipe-stage').first().waitFor()
  await shot('34-templates')
  const template = (await state()).templates.find(t => t.name === '发布前双重复核')
  assert.equal(template.count, 3)
  const graph = await invoke('template', { id: template.id })
  assert.equal(graph.steps[1].model, 'sonnet')
  assert.equal(graph.steps[2].inputs[b], 'history')
  await click('设为默认')
  await wait(async () => (await state()).defaultTemplate === template.id)
  const file = join(profile, 'review.tandem.json')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, file)
  await click('导出模板')
  await wait(async () => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')).steps.length === 3
    } catch {
      return false
    }
  })
  assert.doesNotMatch(
    readFileSync(file, 'utf8'),
    /已验证，建议继续|请总结|messages|签收时间|revisions|运行记录/,
  )
  await click('导入 JSON')
  await wait(async () => (await state()).templates.length === 4)
  await click('关闭', p.locator('.template-browser'))
  const source = await flow()
  await reopen()
  assert.equal((await state()).defaultTemplate, template.id)
  assert.equal((await flow()).id, source.id)
  assert.equal((await flow()).exchanges.length, 1)
  await click('新建需求')
  assert.equal(await field('我的模板').inputValue(), template.id)
  const repo = join(profile, '新项目')
  mkdirSync(repo)
  await p.locator('#project-root').fill(repo)
  await p.getByPlaceholder('例如，报销单多级审批').fill('接收工作流')
  await click('创建需求')
  await wait(async () => (await flow()).name === '接收工作流')
  const other = await flow()
  assert.ok(other.steps.every(s => s.status === 'idle' && s.messages.length === 0))
  assert.equal(other.writeAllowed, false)
  await p.locator('.project-select').click()
  await p.locator('.modal .item-line').filter({ hasText: source.name }).getByRole('button').first().click()
  await stage('结论签收')
  await click('阶段资料与交付')
  await click('交付', p.locator('.stage-resources'))
  await field('接收工作流').selectOption(other.id)
  await field('接收阶段').selectOption('0')
  await button('确认交付').waitFor()
  await p.getByText('作为「现状分析」的阶段资料').waitFor()
  await shot('35-handoff')
  await click('确认交付')
  await wait(async () => (await flow()).sent?.length === 1)
  const recipient = (await invoke('boot', { flow: other.id })).flow
  assert.equal(recipient.materials[0].from.step, c)
  assert.equal(recipient.materials[0].content, '已验证，建议继续。')
  assert.match(await invoke('prompt', { flow: other.id, id: a, text: '' }), /已验证，建议继续/)
  assert.doesNotMatch(await invoke('prompt', { flow: other.id, id: b, text: '' }), /已验证，建议继续/)
  await invoke('boot', { flow: source.id })
  await p.locator('[data-project="' + copy + '"]').click()
  await p.locator('[data-id="meeting"]').waitFor()
  await p.locator('[data-id="meeting"]').dblclick()
  await click('移除节点')
  await click('移除')
  await wait(async () => (await flow()).steps.length === 9)
  assert.deepEqual((await flow()).steps.find(n => n.id === 'ask').deps, ['read', 'repository'])
  await p.locator('[data-id="meeting"]').waitFor({ state: 'detached' })
  await p.locator('[data-id="ask"]').waitFor()
  await p.locator('[data-id="read"]').dblclick()
  await click('移除节点')
  await click('移除')
  await p.locator('[data-id="read"]').waitFor({ state: 'detached' })
  await p.locator('[data-id="ask"]').waitFor()
  assert.deepEqual((await flow()).steps.find(n => n.id === 'ask').deps, ['repository'])
  assert.equal((await invoke('template', { id: 'four-steps' })).steps.length, 10)
  assert.equal((await invoke('boot', { flow: original.id })).flow.steps.length, 10)
  await click('新建需求')
  assert.equal(await p.locator('dialog').getByText('并行交付演练').count(), 0)
  assert.equal(await p.locator('dialog').getByText('仅编排草稿').count(), 0)
  await click('取消', p.locator('dialog'))
  await p.reload()
  await enterProject(p, parallel)
  await p.locator('.task-node').first().waitFor()
  assert.equal(await p.locator('.task-node').count(), 2)
  assert.equal(await p.locator('.task-support option').count(), 2)
  assert.equal((await flow()).demoScenario, 'parallel')
  assert.equal((await flow()).steps.find(n => n.id === 'sign').status, 'done')
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await click('运行流程')
  await wait(async () => (await flow()).steps.filter(n => n.status === 'running').length === 2)
  await shot('36-parallel-demo')
  await wait(async () => !(await flow()).auto)
  assert.equal((await flow()).exchanges?.filter(q => q.revision).length, 1)
  await click('交付总览')
  await p.getByText('需要你处理').waitFor()
  assert.equal(await p.locator('.work-queue>button').count(), 2)
  await shot('37-review-queue')
  await p.locator('.work-queue>button').first().click()
  await click('确认模拟合入')
  await wait(async () => (await flow()).steps.filter(n => n.merge && n.status === 'done').length === 1)
  await click('确认模拟合入')
  await wait(async () => (await flow()).steps.filter(n => n.merge && n.status === 'done').length === 2)
  await click('运行流程')
  await wait(async () => (await flow()).steps.find(n => n.id === 'E2E-verify').status === 'done')
  await stage('联合验收')
  const checks = p.locator('.acceptance input[type=checkbox]')
  await checks.first().waitFor()
  assert.equal(await checks.count(), 8)
  for (const c of await checks.all()) await c.check()
  await click('确认交付')
  await wait(async () => (await flow()).steps.every(n => n.status === 'done'))
  assert.deepEqual(errors, [])
  console.log('PASS · parallel delivery practice, review, merge, verification and acceptance')
  console.log(
    'PASS · custom design, scoped handoff, template JSON and defaults, persistence, consultations, independent preset edits',
  )
} catch (e) {
  console.error(errors, (await p.locator('body').innerText()).slice(-680))
  await shot('design-failed')
  throw e
} finally {
  await app.close()
}
