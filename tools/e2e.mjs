import { seedWorkflows } from './fixtures/workflows.mjs'
import { captureHidden, enterProject } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { strict as assert } from 'node:assert'
const artifacts = path.resolve('artifacts')
mkdirSync(artifacts, { recursive: true })
const exe = process.argv[2]
const profile = path.resolve('.local', 'e2e-' + Date.now())
const options = exe ? { executablePath: path.resolve(exe), args: [] } : { args: ['.'] }
const env = { ...process.env, TANDEM_DATA_DIR: profile, TANDEM_TEST_HIDDEN: '1', TANDEM_TEST_FIXTURES: '1' }
seedWorkflows(profile)
delete env.ELECTRON_RUN_AS_NODE
const errors = []
const launch = async () => electron.launch({ ...options, env, timeout: 35000 })
let app = await launch()
try {
  const p = await app.firstWindow()
  p.setDefaultTimeout(8500)
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 220))
  })
  const shot = async s => {
    await p.waitForTimeout(380)
    await captureHidden(app, path.join(artifacts, s + '.png'))
  }
  const ui = async selector => p.locator(selector).first().waitFor()
  const state = async () => p.evaluate(async () => window.tandem.invoke({ cmd: 'boot' }))
  const phase = async title => p.locator('button.stage').filter({ hasText: title }).click()
  const tab = async title => p.locator('.inspector .tab').filter({ hasText: title }).click()
  const nav = async title => {
    if (['Matt 技能库', '设置', '执行器'].includes(title)) {
      await p.locator('[title="工作台设置"]').click()
      if (title !== '设置')
        await p
          .locator('.settings .choice')
          .filter({ hasText: title === '执行器' ? 'Codex' : title })
          .first()
          .click()
    } else await p.locator('.project-tabs .nav-row').filter({ hasText: title }).first().click()
  }
  const waitStep = async (id, status = 'done', timeout = 18000) => {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const s = (await state()).flow.steps.find(s => s.id === id)
      if (s?.status === status) {
        await p.waitForTimeout(120)
        return
      }
      if (s?.status === 'error') throw Error(s.lastError)
      await p.waitForTimeout(180)
    }
    throw Error('Timeout waiting for ' + id + ' / ' + status)
  }
  const click = async s => p.getByRole('button', { name: s, exact: true }).first().click()
  const step = async id => p.locator('.react-flow__node[data-id="' + id + '"]').click()
  const input = p.getByPlaceholder('回复 AI，补充业务规则…')
  try {
    await enterProject(p)
    await p.locator('.react-flow__node[data-id="ask"]').waitFor()
    await input.waitFor()
    await p.waitForTimeout(680)
    await p
      .locator('.agent-count')
      .filter({ hasText: '检测中' })
      .waitFor({ state: 'hidden', timeout: 6500 })
      .catch(() => {})
    await shot('01-dialogue')
    assert.ok(!(await p.locator('body').innerText()).includes('ELK 不可用'))
    await tab('上下文')
    await ui('.context-content pre')
    assert.match(await p.locator('.context-content pre').first().textContent(), /产品会议笔记/)
    await shot('01-context')
    await tab('动向')
    await ui('.trace-event')
    await p.locator('.trace-event summary').last().click()
    await shot('01-activity')
    await tab('对话')
    await input.fill('可以，修改后必须重新提交。')
    await click('发送')
    await click('完成提问')
    await step('challenge')
    await p
      .getByPlaceholder('提出一个场景，检验 AI 的理解…')
      .fill('新版已经提交，这时旧版审批才通过，怎么办？')
    await click('发送')
    await p.getByText('新版仍然是', { exact: false }).first().waitFor()
    await shot('02-challenge')
    await click('完成反问')
    await click('确认并进入需求拆分')
    await click('生成 Spec')
    await click('审阅 Spec')
    await ui('.artifact .markdown')
    await shot('03-spec')
    await click('送交确认')
    await click('退回')
    await p.locator('dialog textarea').fill('请明确旧版审批要继续保留。')
    await click('退回节点')
    await ui('.output-content .warning-block')
    assert.equal(await p.getByRole('button', { name: '送交确认' }).isDisabled(), true)
    await click('编辑产出')
    const doc = p.locator('.output-content textarea')
    await doc.fill((await doc.inputValue()) + '\n\n## 补充说明\n旧版批复需要在历史中保留。')
    await click('保存新版本')
    await p.locator('[aria-label="产出版本"]').selectOption('0')
    assert.equal(await p.getByText('旧版批复需要在历史中保留。').count(), 0)
    await p.locator('[aria-label="产出版本"]').selectOption('-1')
    await click('送交确认')
    await click('签署 Spec v2')
    await click('生成任务清单')
    await click('审阅任务清单')
    await click('编辑并确认任务')
    await ui('.plan-editor')
    await shot('04-plan')
    await p.locator('.plan-editor .choice').nth(0).click()
    await p.locator('.plan-editor .choice-detail .check-item input').first().check()
    assert.ok(await p.getByText('确认并生成节点').isDisabled())
    await p.locator('.plan-editor .choice-detail .check-item input').first().uncheck()
    await click('确认并生成节点')
    await ui('[data-id="T1-test"]')
    await shot('05-development')
    assert.equal((await state()).flow.steps.filter(s => s.ticket).length, 9)
    await click('运行流程')
    await waitStep('T1-review')
    await shot('06-progress')
    await waitStep('verify')
    await phase('交付验收')
    await ui('.acceptance .check-item')
    await shot('07-delivery')
    assert.equal(await p.locator('.acceptance .check-item input').count(), 8)
    for (const c of await p.locator('.acceptance .check-item input').all()) {
      await c.click()
      assert.ok(await c.isChecked())
    }
    await p.getByText('已核对 8 / 8 项').waitFor()
    await click('确认交付')
    await waitStep('accept')
    assert.equal((await state()).flow.steps.filter(s => s.status !== 'done').length, 0)
    assert.equal((await state()).flow.steps.length, 19)
    await phase('全流程')
    await ui('[data-id="accept"]')
    await p.locator('.toast').waitFor({ state: 'hidden' })
    assert.equal(await p.locator('.phase-title').count(), 4)
    assert.equal(await p.locator('.overview-card').count(), 13)
    assert.equal(await p.getByText('ELK 不可用，使用纵向排列').count(), 0)
    await shot('08-overview')
    await click('列表视图')
    assert.equal(await p.locator('.step-list .item-line').count(), 13)
    await nav('需求资料')
    await p.locator('.item-line').first().getByRole('button').first().click()
    await ui('.article pre')
    await click('关闭')
    await nav('产出物')
    await ui('.library .item-name')
    await nav('运行记录')
    await p.locator('.library .item-line').first().getByRole('button').first().click()
    await ui('.trace-event')
    await shot('09-log')
    await nav('Matt 技能库')
    await p.locator('.skills .choice').filter({ hasText: 'tdd' }).click()
    await p
      .getByText(/name: tdd/)
      .first()
      .waitFor()
    await shot('10-skills')
    await click('关闭')
    await nav('执行器')
    await ui('.settings .choice')
    await p.locator('.settings .choice').last().click()
    await shot('11-settings')
    console.log(
      'Probes',
      Object.values((await state()).probes).map(x => [x.agent, x.ok, x.host]),
    )
    await click('取消')
    await nav('设置')
    await p.locator('.settings select').first().selectOption('dark')
    await click('保存设置')
    await nav('工作流')
    await phase('需求对齐')
    await step('ask')
    await shot('12-dark')
    await nav('设置')
    await p.locator('.settings select').first().selectOption('light')
    await click('保存设置')
    await p.keyboard.press('Control+n')
    await ui('#project-root')
    const repo = path.join(profile, '独立目录')
    mkdirSync(repo, { recursive: true })
    await p.locator('#project-root').fill(repo)
    await p.getByPlaceholder('例如，报销单多级审批').fill('测试专用工作流')
    await p.locator('.modal textarea').fill('检查节点自定义、导入、切换执行器和存储。')
    await click('创建需求')
    await click('添加需求资料')
    await p.locator('.modal textarea').fill('工作区文档中有一个测试场景。')
    await click('添加资料 (1)')
    await p.locator('.react-flow__node[data-id="read"] .node-owner').click()
    await p.getByLabel('执行器', { exact: true }).selectOption('claude')
    await click('应用')
    await p.locator('.react-flow__node[data-id="ask"] .node-owner').click()
    await p.getByLabel('执行器', { exact: true }).selectOption('dsh')
    await click('应用')
    await step('read')
    await shot('13-native')
    let real = (await state()).flow
    assert.equal(real.demo, false)
    assert.equal(real.steps[0].agent, 'claude')
    assert.equal(real.steps.find(n => n.id === 'ask').agent, 'dsh')
    assert.equal(real.materials.length, 1)
    await click('添加节点')
    await p.locator('.modal input').first().fill('检查需求合法性')
    await p.locator('.modal textarea').fill('梳理当前文件中存在的字段矛盾')
    await p.locator('.modal footer .primary').click()
    await p.getByRole('heading', { name: '检查需求合法性', exact: true }).first().waitFor()
    await click('节点设置')
    await p.locator('button').filter({ hasText: '前置依赖 · ' }).first().click()
    await p
      .locator('.modal select')
      .filter({ has: p.locator('option[value="meeting"]') })
      .selectOption('meeting')
    await click('添加依赖')
    await click('完成')
    real = (await state()).flow
    assert.deepEqual(real.steps.at(-1).deps, ['read', 'meeting'])
    const custom = real.steps.at(-1).id
    const el = p.locator('[data-id="' + custom + '"].react-flow__node')
    await el.waitFor()
    await p.waitForTimeout(400)
    const drag = async (a, b) => {
      await p.mouse.move(a.x, a.y)
      await p.mouse.down()
      await p.mouse.move(b.x, b.y, { steps: 12 })
      await p.mouse.up()
      await p.waitForTimeout(330)
    }
    const rect = await el.boundingBox()
    await drag({ x: rect.x + 40, y: rect.y + 25 }, { x: rect.x + 87, y: rect.y + 43 })
    assert.ok((await state()).flow.steps.at(-1).position)
    await click('自动布局')
    await p.waitForTimeout(430)
    const center = async locator => {
      const b = await locator.boundingBox()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    await drag(
      await center(el.locator('.react-flow__handle.source')),
      await center(p.locator('[data-id="ask"].react-flow__node .react-flow__handle.target')),
    )
    assert.ok((await state()).flow.steps.find(s => s.id === 'ask').deps.includes(custom))
    await phase('全流程')
    await ui('.future')
    await shot('15-before-plan')
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win.isVisible()) throw Error('Expected a hidden window')
      win.setSize(1100, 680)
    })
    await phase('需求对齐')
    await p.waitForTimeout(200)
    await click('新建需求')
    await shot('16-compact')
    assert.ok(
      await p
        .locator('dialog')
        .evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight <= innerHeight),
    )
    await click('取消')
    await p.locator('.project-select').click()
    await p
      .locator('.modal .item-line')
      .filter({ hasText: '报销单审批改版' })
      .getByRole('button')
      .first()
      .click()
    await waitStep('accept')
    await ui('[data-id="accept"]')
    console.log(
      'Workflow completed in Electron',
      (await state()).flow.steps.length,
      'steps,',
      (await state()).runs.length,
      'runs',
    )
    await app.close()
    app = await launch()
    const restored = await app.firstWindow()
    await enterProject(restored)
    await restored.locator('[data-id="accept"]').waitFor({ timeout: 10000 })
    const reopened = await restored.evaluate(async () => window.tandem.invoke({ cmd: 'boot' }))
    assert.equal(reopened.flow.id === real.id, false)
    assert.equal(reopened.summaries.find(s => s.id === real.id).total, 11)
    assert.ok(reopened.flow.steps.every(s => s.status === 'done'))
    assert.deepEqual(errors, [])
    console.log('Dialogs OK', profile, existsSync(path.join(profile, 'studio.sqlite')))
  } catch (e) {
    if (!p.isClosed()) {
      console.error(
        errors,
        await p
          .locator('body')
          .innerText()
          .then(t => t.slice(-850)),
      )
      await shot('failed')
    }
    throw e
  }
} finally {
  await app.close()
}
