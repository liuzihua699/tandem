// Exercise the shipped renderer and IPC with an isolated local profile and offline content.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron } from 'playwright'
import { Store } from '../src/main/store.ts'
import { example } from '../src/main/example.ts'
import { Engine } from '../src/main/engine.ts'
import { begin, settle } from '../src/shared/workflow.ts'
import { captureHidden } from './desktop.mjs'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'archive-'))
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
const archived = id => p.locator('[data-archive="' + id + '"]')
const shot = async name => {
  await p.waitForTimeout(450)
  await captureHidden(app, resolve('artifacts', name + '.png'))
}
async function verifyEditor() {
  const state = () => call('boot')
  const before = await state()
  await p.locator('[title="工作台设置"]').click()
  await click('流程编排', p.locator('.settings .choice-list'))
  await p.locator('.choice').filter({ hasText: '空白画布' }).click()
  await click('编辑编排')
  const editor = p.locator('dialog.template-editor')
  await editor.locator('.blank-stage').waitFor()
  assert.equal(await editor.getByText('运行流程').count(), 0)
  await click('编排阶段', editor)
  await p.getByLabel('阶段名称 1').fill('现状分析')
  await click('添加阶段')
  await p.getByLabel('阶段名称 2').fill('复核')
  await click('保存阶段')
  await click('添加节点', editor)
  const dialog = p.locator('dialog.edit-node')
  await dialog.getByPlaceholder('例如，复核接口兼容性').fill('核对订单字段')
  await dialog.locator('textarea').fill('对照需求文档核对订单字段')
  await click('添加节点', dialog)
  await editor.locator('.flow-card').first().waitFor()
  await shot('84-editor')
  await click('返回模板库', editor)
  await p.getByText('放弃尚未保存的编排？').waitFor()
  await click('取消', p.locator('dialog').filter({ hasText: '放弃尚未保存的编排？' }))
  await click('保存为模板', editor)
  const save = p.locator('dialog[aria-label="保存为模板"]')
  await save.getByLabel('模板名称').fill('字段核对')
  await click('保存模板', save)
  await p.locator('.template-browser .choice').filter({ hasText: '字段核对' }).waitFor()
  const after = await state()
  const template = after.templates.find(t => t.name === '字段核对')
  assert.ok(template)
  const graph = await call('template', { id: template.id })
  assert.deepEqual(graph.stages, ['现状分析', '复核'])
  assert.equal(graph.steps[0].title, '核对订单字段')
  assert.deepEqual(after.summaries, before.summaries)
  assert.deepEqual(after.chats, before.chats)
  assert.deepEqual(after.archives, before.archives)
  await click('编辑编排')
  await editor.locator('.flow-card').first().waitFor()
  await click('编辑节点', editor)
  await dialog.getByPlaceholder('例如，复核接口兼容性').fill('放弃本次修改')
  await click('保存设置', dialog)
  await click('返回模板库', editor)
  await click('放弃修改')
  await p.locator('.template-browser').waitFor()
  assert.deepEqual(await call('template', { id: template.id }), graph)
  await click('关闭', p.locator('.template-browser'))
  await p.keyboard.press('Escape')
  console.log('PASS · edit graph and save template without adding any demand, trial or draft record')
}
const seed = new Store(join(profile, 'studio.sqlite'))
const engine = new Engine(
  seed,
  () => '',
  () => {},
  join(profile, 'spaces'),
)
example(seed, engine.load)
const job = engine.create(
  { name: '订单列表按月筛选', root, goal: '用户可以按自然月浏览订单，首次打开默认显示本月。' },
  [{ name: '产品纪要', content: '展示订单编号、下单时间和实付金额。' }],
)
engine.change(job.id, { type: 'approve', id: 'meeting', text: '默认展示本月，保留手动选择月份的入口。' })
seed.save({ ...seed.get(job.id), root: 'D:/workspace/order-service' })
const chat = engine.chat({ root: '', agent: 'codex' })
engine.renameChat(chat.id, '导出文件的命名规则')
const thread = seed.get(chat.id)
begin(thread, 'dialog', '导出的文件怎么命名更容易查找？', 'suggestion')
settle(thread, 'dialog', 'suggestion', {
  status: 'success',
  text: '建议使用 **订单明细-年-月.csv**，例如 `订单明细-2026-12.csv`。',
})
seed.start(
  thread,
  {
    id: 'suggestion',
    flow: thread.id,
    node: 'dialog',
    title: '命名建议',
    agent: 'codex',
    host: 'native',
    model: '',
    command: 'test',
    start: Date.now(),
    status: 'success',
  },
  '仅供测试',
)
seed.append('suggestion', { kind: 'status', title: '已完成', at: Date.now() })
seed.close()
const legacy = new DatabaseSync(join(profile, 'studio.sqlite'))
legacy.exec('PRAGMA user_version=3')
legacy.close()

try {
  await start()
  assert.doesNotMatch(await p.locator('body').innerText(), /演练与草稿|体验内置演练|新建演练/)
  assert.equal((await call('boot')).summaries.length, 1)
  await click('置顶需求', p.locator('.demand-line'))
  await rail(job.id).hover()
  await click('归档需求', p.locator('.rail-entry').filter({ has: rail(job.id) }))
  await rail(job.id).waitFor({ state: 'detached' })
  assert.equal(await p.locator('[data-job]').count(), 0)
  await click('归档', p.locator('.sidebar-bottom'))
  await archived(job.id).waitFor()
  await p.locator('.archive-preview').getByText(job.goal).waitFor()
  await p.locator('.archive-preview summary').filter({ hasText: '产品会议笔记' }).click()
  await p
    .locator('.archive-node')
    .getByText(/保留手动选择月份/)
    .first()
    .waitFor()
  await p.locator('.archive-preview summary').filter({ hasText: '产品纪要' }).click()
  await p.locator('.archive-text').filter({ hasText: '实付金额' }).waitFor()
  await click('恢复并打开')
  await p.locator('.project-tabs').waitFor()
  assert.equal((await call('boot')).flow.id, job.id)
  await click('归档需求', p.locator('.project-tabs'))
  await p.locator('.workbench').waitFor()
  await p.locator('.undo-archive').click()
  await p.locator('.pin-job.active').waitFor()
  await p.locator('.demand-line').hover()
  await click('归档需求', p.locator('.demand-line'))
  await rail(job.id).waitFor({ state: 'detached' })
  await rail(chat.id).click()
  await p.locator('.direct-msg.ai').waitFor()
  const pending = '需要按自然月还是账期？'
  await p.locator('.direct-input textarea').fill(pending)
  await click('归档对话', p.locator('.chat-head').first())
  await p.locator('.workbench').waitFor()
  const empty = await call('boot')
  assert.equal(empty.chats.length, 0)
  assert.equal(empty.summaries.length, 0)
  assert.equal(empty.flow, undefined)
  assert.equal(empty.archives.length, 2)
  assert.equal(await p.locator('[data-project]').count(), 0)
  await p.locator('[title="搜索工作台"]').click()
  await p.getByPlaceholder('查找需求、项目目录或对话…').fill('订单')
  assert.equal(await p.locator('.ref-row').count(), 0)
  await p.keyboard.press('Escape')
  await app.close()
  app = null
  await start()
  assert.equal(await p.locator('[data-project]').count(), 0)
  await p.getByText('需求已全部归档').waitFor()
  assert.doesNotMatch(await p.locator('body').innerText(), /创建第一条需求|演练|编排草稿/)
  await verifyEditor()
  assert.equal((await call('boot')).flow, undefined)
  await click('查看归档')
  await p.locator('.archive-preview').getByText('订单明细-2026-12.csv').waitFor()
  assert.equal(await p.locator('[data-archive]').count(), 2)
  assert.equal(await p.locator('.sidebar-bottom .selected').count(), 1)
  await shot('82-archive-chat')
  const tab = name => p.locator('.archive-tabs button').filter({ hasText: name }).click()
  await tab('需求')
  await archived(chat.id).waitFor({ state: 'detached' })
  await p.keyboard.press('Control+k')
  assert.ok(await p.getByLabel('搜索归档').evaluate(e => document.activeElement === e))
  await p.getByLabel('搜索归档').fill('不存在')
  await click('查看全部归档')
  assert.equal(await p.locator('[data-archive]').count(), 2)
  await p.locator('.search-btn').click()
  assert.ok(await p.getByLabel('搜索归档').evaluate(e => document.activeElement === e))
  await p.getByLabel('搜索归档').fill('按月')
  await archived(chat.id).waitFor({ state: 'detached' })
  await archived(job.id).click()
  await click('清除归档搜索')
  await p.locator('.archive-preview').getByText(job.goal).waitFor()
  await p.locator('.archive-preview summary').filter({ hasText: '产品会议笔记' }).click()
  await p.mouse.move(6, 5)
  await shot('81-archive-home')
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w.isVisible() || w.isFocused()) throw Error('Unexpected visible window')
    w.setSize(1040, 655)
  })
  await p.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })
  await tab('对话')
  await p.locator('.archive-preview').getByText('订单明细-2026-12.csv').waitFor()
  await p.locator('.archive-view').evaluate(el =>
    el
      .getAnimations({ subtree: true })
      .filter(a => a instanceof CSSTransition)
      .forEach(a => a.finish()),
  )
  await shot('83-archive-dark')
  assert.ok(await p.locator('.archive-view').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await click('恢复并打开')
  await p.locator('.direct-msg.ai').waitFor()
  assert.equal(await p.locator('.direct-input textarea').inputValue(), pending)
  assert.equal((await call('runInfo', { id: 'suggestion' })).events.at(-1).title, '已完成')
  await click('归档', p.locator('.sidebar-bottom'))
  await archived(job.id).waitFor()
  await click('恢复并打开')
  await p.locator('.project-tabs').waitFor()
  assert.equal((await call('boot')).archives.length, 0)
  await p.locator('button[title="工作台"]').click()
  await p.locator('.pin-job.active').waitFor()
  assert.equal(await p.locator('[data-project]').count(), 2)
  await click('归档', p.locator('.sidebar-bottom'))
  await p.getByText('暂无归档').waitFor()
  await click('返回工作台')
  await p.locator('.workbench').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS · archive, undo, preview, filter, restart, restore, pins, input, runs and no demo workspaces',
  )
} finally {
  if (app) await app.close()
}
