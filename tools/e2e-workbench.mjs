import { captureHidden } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { agents, defaults } from '../src/shared/types.ts'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'workbench-'))
const env = { ...process.env, TANDEM_DATA_DIR: join(root, 'profile'), TANDEM_TEST_HIDDEN: '1' }
delete env.ELECTRON_RUN_AS_NODE
const exe = process.argv[2]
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
  p.setDefaultTimeout(11000)
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 320))
  })
}
bind()
const invoke = (cmd, opt = {}) => p.evaluate(request => window.tandem.invoke(request), { cmd, ...opt })
const state = flow => invoke('boot', { flow, background: !!flow })
const field = name => p.getByLabel(name, { exact: true })
const click = (label, scope = p) => scope.getByRole('button', { name: label, exact: true }).first().click()
const visible = selector => p.locator(selector).first().waitFor()
const rail = id => p.locator('[data-project="' + id + '"]')
const title = t =>
  p
    .locator('[title="' + t + '"]')
    .first()
    .click()
const settings = async name => {
  await title('工作台设置')
  await click(name, p.locator('.settings .choice-list'))
}
const wait = async (callback, ms = 16500) => {
  const end = Date.now() + ms
  while (!(await callback())) {
    if (Date.now() > end) throw Error('Timed out: ' + String(callback))
    await p.waitForTimeout(120)
  }
}
const resize = async (width, height) => {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win.isVisible()) throw Error('Expected a hidden window')
      win.setSize(...size)
    },
    [width, height],
  )
  await p.waitForTimeout(230)
}
const shot = async name => {
  await p.waitForTimeout(340)
  await captureHidden(app, resolve('artifacts/' + name + '.png'))
}
const input = () => p.locator('.direct-input textarea')
const send = async text => {
  await input().fill(text)
  await title('发送消息')
}
const home = async () => {
  await title('工作台')
  await visible('.workbench')
}
const close = () => click('关闭', p.locator('.settings'))
const noOverflow = async selector => {
  const issues = await p
    .locator(selector)
    .evaluateAll(elements =>
      elements
        .filter(e => e.scrollWidth > e.clientWidth + 2)
        .map(e => [e.className, e.scrollWidth, e.clientWidth]),
    )
  assert.deepEqual(issues, [])
}
const config = structuredClone(defaults)
copyFileSync('tools/fixtures/chat.cjs', join(root, 'chat.cjs'))
for (const agent of agents) {
  const executable = join(root, agent + '.cmd')
  writeFileSync(executable, '@echo off\r\n"' + process.execPath + '" "%~dp0chat.cjs" ' + agent + ' %*\r\n')
  config.agents[agent] = { host: 'native', distro: '', model: '', executable }
}
const requirements = [
  ['导入清单时提示重复行', 'sheet-import'],
  ['审批提醒支持静默时段', 'notify'],
  ['库存查询增加仓库筛选', 'warehouse'],
  ['多语言报表导出', 'reports'],
  ['同步门店与配送范围', 'store-api'],
  ['优化搜索联想排序', 'search-ui'],
  ['异常订单批量标注', 'order-desk'],
  ['移动端简化登录流程', 'portal'],
  ['补充运费规则单元测试', 'pricing'],
  ['发票抬头历史记录', 'billing'],
]
const ids = []
try {
  await visible('.workbench')
  await resize(1400, 920)
  assert.equal(await p.locator('.project-tabs').count(), 0)
  await shot('40-first-open')
  await invoke('saveSettings', { value: config })
  await wait(
    async () =>
      Object.values((await state()).probes).filter(v => v.ok && v.path.includes('workbench-')).length ===
      agents.length,
  )
  for (const [i, [name, project]] of requirements.entries()) {
    const folder = join(root, project)
    mkdirSync(folder)
    ids.push(
      await invoke('new', {
        data: { name, root: folder, agent: 'codex', goal: '交付' + name },
        materials: [{ name: '范围说明', content: '需求专属材料-' + project }],
      }),
    )
    if (i === 2 || i === 4 || i === 6)
      await invoke('change', { flow: ids[i], data: { type: 'approve', id: 'meeting', text: '材料已确认' } })
  }
  const run = (flow, id, text) => invoke('run', { flow, id, text })
  const finished = async rid => {
    await wait(async () => (await invoke('runInfo', { id: rid })).status !== 'running')
    return invoke('runInfo', { id: rid })
  }
  for (const i of [1, 2, 4, 6, 9]) {
    const r = await finished(await run(ids[i], 'read', i === 9 ? '请返回错误' : '开始研读'))
    assert.equal(r.status, i === 9 ? 'error' : 'success', r.error)
    if (i === 2 || i === 4) {
      await finished(await run(ids[i], 'repository', '阅读实现'))
      await finished(await run(ids[i], 'ask', '需要补充哪些材料'))
    }
  }
  await p.reload()
  await visible('.workbench')
  await wait(async () => (await p.locator('[data-job]').count()) === 10)
  assert.equal(await p.locator('[data-project]').count(), 10)
  await field('筛选需求和对话').fill('重复行')
  assert.equal(await p.locator('[data-project]').count(), 1)
  await field('筛选需求和对话').clear()
  await field('查找需求').fill('仓库筛选')
  assert.equal(await p.locator('[data-job]').count(), 1)
  await field('查找需求').clear()
  await p.locator('.demand-line').filter({ hasText: '导入清单' }).locator('[title="置顶需求"]').click()
  assert.equal(await p.locator('[data-job]').first().getAttribute('data-job'), ids[0])
  const running = await run(ids[5], 'read', '并行验证')
  const running2 = await run(ids[8], 'read', '并行验证')
  await wait(async () => (await p.locator('.running-count').count()) === 2)
  await shot('41-workbench')
  await p.locator('.desk-tabs button').filter({ hasText: '运行中' }).click()
  assert.equal(await p.locator('[data-job]').count(), 2)
  await p.locator('.desk-tabs button').first().click()
  await noOverflow('.workbench,.desk-filters,.demand-grid,.rail')
  await resize(1040, 655)
  await shot('42-compact-workbench')
  await noOverflow('.workbench,.desk-filters,.demand-grid,.rail')
  await resize(1400, 920)
  writeFileSync(join(root, 'finish-jobs'), 'ready')
  await finished(running)
  await finished(running2)
  await rail(ids[2]).click()
  await visible('[data-id="ask"]')
  await shot('43-demand')
  await rail(ids[0]).click()
  await wait(async () => (await state()).flow.id === ids[0])
  assert.equal(await p.locator('.project-tabs').count(), 1)
  await title('需求资料')
  await p.locator('.library .item-line').first().getByRole('button').first().click()
  assert.match(await p.locator('.article').innerText(), /需求专属材料-sheet-import/)
  await click('关闭')
  await title('工作流')
  await home()
  console.log(
    'PASS · workbench, 10 demands, two parallel agents, scoped materials, priority, sidebar and compact layout',
  )
  await settings('执行器方案')
  await click('新建执行器')
  await field('执行器名称').fill('接口审查')
  await field('方案 Agent').selectOption('claude')
  await field('方案模型').fill('sonnet')
  await click('保存执行器')
  await visible('[title="编辑 接口审查"]')
  const profile = (await state()).settings.profiles[0]
  await click('Bots', p.locator('.settings .choice-list'))
  await click('新建 Bot')
  await field('Bot 名称').fill('后端 CR')
  await field('Bot 角色').fill('接口审查员')
  await field('执行器方案').selectOption(profile.id)
  assert.equal(await field('Bot 模型').inputValue(), 'sonnet')
  await field('角色指令').fill('核对接口契约、事务边界和重复请求处理。每个结论都附上验证依据。')
  await field('Bot 技能').selectOption('code-review')
  await click('执行器方案', p.locator('.settings .choice-list'))
  await click('Bots', p.locator('.settings .choice-list'))
  assert.equal(await field('Bot 名称').inputValue(), '后端 CR')
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await shot('44-bot-edit')
  await click('保存 Bot')
  await visible('[title="编辑 后端 CR"]')
  const bot = (await state()).settings.bots[0]
  assert.equal(bot.agent, 'claude')
  assert.equal(bot.profile, profile.name)
  assert.equal(bot.model, 'sonnet')
  await shot('45-bots')
  await close()
  await rail(ids[0]).click()
  await p.locator('[data-id="read"] .node-owner').click()
  await field('选择 Bot').selectOption(bot.id)
  assert.equal(await field('执行器').inputValue(), 'claude')
  assert.equal(await field('本节点模型 ID').inputValue(), 'sonnet')
  await click('管理 Bot')
  await visible('.settings .library-item')
  await close()
  assert.equal(await field('选择 Bot').inputValue(), bot.id)
  await shot('46-assign')
  await click('应用')
  const read = await finished(await run(ids[0], 'read', '先检查导入逻辑'))
  assert.equal(read.status, 'success', read.error)
  assert.equal(read.bot.name, bot.name)
  assert.equal(read.agent, 'claude')
  assert.equal(read.model, 'sonnet')
  assert.match(read.prompt, /核对接口契约/)
  assert.doesNotMatch(read.prompt, /需求专属材料-warehouse/)
  await home()
  await settings('Bots')
  await title('编辑 后端 CR')
  await field('角色指令').fill('仅检查请求字段和唯一编号。')
  await click('保存 Bot')
  await visible('[title="编辑 后端 CR"]')
  assert.equal((await state(ids[0])).flow.steps[0].bot.instructions, bot.instructions)
  await title('与 后端 CR 对话')
  await visible('.direct-input')
  await shot('47-new-chat')
  await send('导入表格时，怎么处理重复的行？')
  await visible('.direct-msg.ai')
  const chat1 = await state()
  assert.equal(chat1.chats.length, 1)
  assert.equal(chat1.summaries.filter(s => !s.demo).length, 10)
  assert.equal(chat1.runs[0].model, 'sonnet')
  await send('这个规则怎么验收？')
  await wait(async () => (await p.locator('.direct-msg.ai').count()) === 2)
  const second = await invoke('runInfo', { id: (await state()).runs[0].id })
  assert.match(second.prompt, /重复的行/)
  assert.match(second.prompt, /保留第一条/)
  assert.match(second.prompt, /仅检查请求字段/)
  assert.doesNotMatch(second.prompt, /需求专属材料-|先检查导入逻辑|核对接口契约/)
  await title('重命名对话')
  await field('对话标题').fill('讨论表格去重规则')
  await title('保存对话标题')
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await shot('48-chat')
  await click('动向', p.locator('.direct-shell'))
  await visible('.direct-events .trace-event')
  await shot('49-chat-trace')
  await title('关闭动向')
  await input().fill('对话一的草稿')
  await title('新对话')
  await visible('.chat-intro')
  assert.equal(await input().inputValue(), '')
  await field('执行器').selectOption('pi')
  await field('聊天模型').fill('local/test')
  await send('请做独立校验')
  await visible('.direct-msg.ai')
  const chat2 = await state()
  assert.notEqual(chat2.flow.id, chat1.flow.id)
  assert.notEqual(chat2.flow.root, chat1.flow.root)
  const third = await invoke('runInfo', { id: chat2.runs[0].id })
  assert.equal(third.agent, 'pi')
  assert.equal(third.model, 'local/test')
  assert.ok(!third.bot)
  assert.doesNotMatch(third.prompt, /需求专属材料-|唯一编号|重复的行|验收|先检查导入逻辑/)
  await send('请返回错误')
  await visible('.direct-shell .warning-block')
  await click('填回上一条')
  assert.equal(await input().inputValue(), '请返回错误')
  await send('等待取消')
  await title('停止回复')
  await visible('.direct-shell .warning-block')
  await rail(chat1.flow.id).click()
  await wait(async () => (await input().inputValue()) === '对话一的草稿')
  await home()
  assert.equal(await p.locator('[data-job]').count(), 10)
  assert.equal(await p.locator('[data-project]').count(), 12)
  console.log(
    'PASS · saved executor, CR bot, assignment snapshots, role instructions, two independent sessions, retry, stop, history isolation',
  )
  await settings('通用')
  await field('主题').selectOption('dark')
  await click('保存设置')
  await resize(1100, 680)
  await shot('50-dark')
  await title('新对话')
  await visible('.direct-input')
  await shot('51-compact-chat')
  await noOverflow('.direct-shell,.direct-foot,.direct-input')
  await settings('Bots')
  await shot('52-compact-bots')
  await noOverflow('.settings,.settings .choice-detail')
  await close()
  await home()
  await app.close()
  app = await launch()
  p = await app.firstWindow()
  bind()
  await visible('.workbench')
  assert.equal(await p.locator('[data-job]').first().getAttribute('data-job'), ids[0])
  assert.equal((await state()).settings.bots.length, 1)
  await rail(chat1.flow.id).click()
  await visible('.direct-msg.ai')
  assert.equal(await input().inputValue(), '对话一的草稿')
  assert.equal((await state()).flow.name, '讨论表格去重规则')
  await title('删除对话')
  await click('删除对话', p.locator('dialog'))
  await visible('.workbench')
  assert.equal((await state()).chats.length, 1)
  assert.equal((await state()).summaries.filter(s => !s.demo).length, 10)
  for (const agent of agents) {
    const flow = await invoke('newChat', { data: { agent, root: '', model: agent === 'dsh' ? '' : 'test' } })
    const result = await finished(await run(flow, 'dialog', '独立校验'))
    assert.equal(result.status, 'success', agent + ' ' + result.error)
    assert.match((await state(flow)).flow.steps[0].messages.at(-1).text, /独立校验完成/)
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS · restart to home, retained pins, bot, chat title and draft, selective deletion, all eight adapter fixtures',
  )
} catch (e) {
  await shot('failed-workbench')
  console.error('Renderer errors', errors, (await p.locator('body').innerText()).slice(-650))
  throw e
} finally {
  await app.close()
}
