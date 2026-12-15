import { captureHidden, enterProject } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, copyFileSync, existsSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { zipSync, strToU8 } from 'fflate'
import { defaults, agents } from '../src/shared/types.ts'
import { parsePlan } from '../src/shared/tickets.ts'
import { checklist } from '../src/shared/workflow.ts'

const work = resolve('.local')
mkdirSync(work, { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(join(work, 'tandem-fixture-'))
const repo = join(root, '临时测试 项目')
mkdirSync(repo)
copyFileSync('tools/fixtures/cli.cjs', join(root, 'cli.cjs'))
writeFileSync(join(repo, '.test-workspace'), 'test fixture')
writeFileSync(join(repo, 'tax.cjs'), 'module.exports = amount => amount >= 0\n')
writeFileSync(join(repo, 'unrelated.txt'), 'unrelated\n')
const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true })
git('init', '-q')
git('add', '--', 'tax.cjs')
const env = { ...process.env, TANDEM_TEST_HIDDEN: '1', TANDEM_DATA_DIR: join(root, 'test-data') }
delete env.ELECTRON_RUN_AS_NODE
const config = structuredClone(defaults)
config.bots = [
  {
    id: 'api-reviewer',
    name: '接口复核',
    role: '代码审查员',
    instructions: '根据改动和测试结果独立复核。',
    agent: 'dsh',
    model: 'deepseek-official/deepseek-flash',
  },
  {
    id: 'api-builder',
    name: '后端开发',
    role: '研发工程师',
    instructions: '修改限定范围的代码并跑测试。',
    agent: 'claude',
    model: 'sonnet',
  },
]
for (const a of agents) {
  const executable = join(root, a + '.cmd')
  writeFileSync(executable, '@echo off\r\n"' + process.execPath + '" "%~dp0cli.cjs" ' + a + ' %*\r\n')
  config.agents[a] = { host: 'native', distro: '', model: '', executable }
}
const exe = process.argv[2]
const app = await electron.launch({
  ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
  env,
  timeout: 35000,
})
let id
try {
  const p = await app.firstWindow()
  p.setDefaultTimeout(8500)
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160))
  })
  const invoke = (cmd, fields = {}) => p.evaluate(x => window.tandem.invoke(x), { cmd, flow: id, ...fields })
  const act = data => invoke('change', { data })
  const state = () => invoke('boot')
  const step = async key => (await state()).flow.steps.find(s => s.id === key)
  const wait = async (fn, ms = 16000) => {
    const start = Date.now()
    while (!(await fn())) {
      if (Date.now() - start >= ms) throw Error('Timed out ' + String(fn))
      await p.waitForTimeout(100)
    }
  }
  const run = async (key, text = '', expected = 'success') => {
    const rid = await invoke('run', { id: key, text })
    await wait(async () => (await step(key)).status !== 'running')
    const detailed = await invoke('runInfo', { id: rid })
    assert.equal(detailed.status, expected, key + ' ' + detailed.error)
    return detailed
  }
  const approve = (key, text) => act({ type: 'approve', id: key, text })
  const click = async label => p.getByRole('button', { name: label, exact: true }).first().click()
  await p.locator('.workbench').waitFor()
  await invoke('saveSettings', { value: config })
  await wait(
    async () =>
      Object.values((await state()).probes).filter(
        result => result.path.includes('tandem-fixture-') && result.ok,
      ).length === agents.length,
  )
  const docs = [join(root, '需求.docx'), join(root, 'RULE.pdf')]
  writeFileSync(
    docs[0],
    Buffer.from(
      zipSync({
        'word/document.xml': strToU8('<w:document><w:p><w:t>金额小于零，拒绝提交</w:t></w:p></w:document>'),
      }),
    ),
  )
  const pdf = await app.evaluate(async ({ BrowserWindow, dialog }, paths) => {
    const print = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    await print.loadURL('data:text/html,<h1>Rule PDF</h1>')
    const result = await print.webContents.printToPDF({})
    print.destroy()
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
    return result.toString('base64')
  }, docs)
  writeFileSync(docs[1], Buffer.from(pdf, 'base64'))
  const materials = await invoke('pick', { kind: 'documents' })
  assert.equal(materials.length, 2)
  assert.match(materials[1].content, /Rule PDF/)
  id = await invoke('new', {
    data: { name: '金额校验 · 适配器测试', root: repo, agent: 'codex', goal: '只允许正数' },
    materials,
  })
  await p.reload()
  await enterProject(p, id)
  await p.locator('[data-id="read"]').waitFor()
  await approve('meeting', '会议规则包含金额 0')
  const failed = await run('read', 'ERROR_RUN', 'error')
  assert.doesNotMatch(JSON.stringify(failed), /do_not_save_this_value/)
  assert.equal((await step('read')).status, 'error')
  const slow = await invoke('run', { id: 'read', text: 'SLOW_RUN' })
  await p.waitForTimeout(460)
  await invoke('stop', { id: 'read' })
  await wait(async () => (await step('read')).status === 'cancelled', 5000)
  assert.equal((await invoke('runInfo', { id: slow })).status, 'cancelled')
  await run('read')
  await run('repository')
  await run('ask')
  await act({ type: 'assign', id: 'ask', agent: 'claude' })
  const turn = await run('ask', '零不通过')
  assert.equal(turn.agent, 'claude')
  assert.match(turn.prompt, /金额为零是否可以提交/)
  await approve('ask')
  await act({ type: 'assign', id: 'challenge', agent: 'dsh' })
  await run('challenge', '负数和零呢？')
  await approve('challenge')
  await run('spec')
  await approve('spec')
  await approve('sign')
  await run('plan')
  const tickets = parsePlan((await step('plan')).revisions.at(-1).content)
  await act({ type: 'plan', tickets })
  await act({ type: 'assign', id: 'T1-review', agent: 'dsh' })
  await assert.rejects(invoke('run', { id: 'T1-test', text: '' }), /授权/)
  assert.equal(existsSync(join(repo, 'tax.test.cjs')), false)
  const sibling = await invoke('new', {
    data: { name: '并发测试', root: repo, agent: 'codex', goal: '测试同目录写入互斥' },
  })
  await act({ type: 'write', allow: true })
  const other = await invoke('run', { flow: sibling, id: 'read', text: 'SLOW_RUN' })
  try {
    await assert.rejects(invoke('run', { id: 'T1-test', text: '' }), /同一工程/)
  } finally {
    await invoke('stop', { flow: sibling, id: 'read' })
    await wait(async () => (await invoke('runInfo', { id: other })).status === 'cancelled')
  }
  await act({ type: 'write', allow: false })
  await invoke('delete', { flow: sibling })
  await p.locator('button.stage').filter({ hasText: '开发任务' }).click()
  await p.locator('[data-id="T1-test"]').waitFor()
  await click('运行流程')
  await click('授权并继续')
  await wait(async () => !(await state()).flow.auto)
  const snapshot = await state()
  for (const n of snapshot.flow.steps)
    if (n.id !== 'accept') assert.equal(n.status, 'done', n.id + ' ' + n.lastError)
  assert.ok(snapshot.flow.writeAllowed)
  assert.equal(readFileSync(join(repo, 'tax.cjs'), 'utf8'), 'module.exports = amount => amount > 0\n')
  assert.equal(readFileSync(join(repo, 'unrelated.txt'), 'utf8'), 'unrelated\n')
  const build = snapshot.runs.find(r => r.node === 'T1-build')
  const info = await invoke('runInfo', { id: build.id })
  assert.equal(info.status, 'success')
  assert.deepEqual(
    info.events.find(e => e.kind === 'git').files.map(f => f.path),
    ['tax.cjs'],
  )
  assert.ok(info.events.some(e => e.kind === 'result' && e.detail.includes('node --test')))
  assert.equal(snapshot.runs.find(r => r.node === 'T1-review').agent, 'dsh')
  await click('步骤连线')
  await p.locator('[data-id="T1-build"]').click()
  await click('动向')
  await p.locator('.workspace-delta button').first().click()
  await p.locator('pre.patch .plus').first().waitFor()
  assert.match(await p.locator('pre.patch').textContent(), /amount > 0/)
  await click('关闭')
  const out = join(root, 'history.md')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, out)
  await invoke('export', { history: true })
  const text = readFileSync(out, 'utf8')
  for (const keyword of [
    '签署版本',
    'Rule PDF',
    '动向',
    'tax.cjs',
    '零不通过',
    '发送的上下文',
    '[TANDEM:PASS]',
  ])
    assert.match(text, new RegExp(keyword.replaceAll('[', '\\[').replaceAll(']', '\\]')))
  for (const c of checklist(snapshot.flow)) await act({ type: 'check', key: c.key, value: true })
  await approve('accept')
  assert.equal((await step('accept')).status, 'done')
  await p.waitForTimeout(250)
  await captureHidden(app, resolve('artifacts/14-fixture-events.png'))
  await act({ type: 'reopen', id: 'plan' })
  await act({ type: 'plan', tickets: [{ ...tickets[0], title: '相同编号的新版任务' }] })
  assert.ok((await state()).flow.archived.some(s => s.id === 'T1-build'))
  await invoke('export', { history: true, id: 'T1-build' })
  assert.ok(
    !readFileSync(out, 'utf8').includes('发送的上下文'),
    'regenerated task must not inherit archived prompts',
  )
  await p.locator('button.stage').filter({ hasText: '开发任务' }).click()
  await p.locator('.task-node').filter({ hasText: '相同编号的新版任务' }).waitFor()
  await click('步骤连线')
  await p.locator('[data-id="T1-build"]').click()
  await click('动向')
  await p.getByText('还没有运行记录').waitFor()
  await p.locator('.nav-row[title="运行记录"]').click()
  await p
    .locator('.library .item-line')
    .filter({ hasText: '实现与自测' })
    .first()
    .getByRole('button')
    .first()
    .click()
  await p.getByText('当次完整输入').waitFor()
  await click('关闭')
  assert.deepEqual(errors, [])
  // Two independent branches in a disposable, local repository. No model requests.
  const parallel = join(root, '独立工程')
  mkdirSync(parallel)
  writeFileSync(join(parallel, '.test-workspace'), 'isolated\n')
  const localGit = (...args) =>
    execFileSync('git', args, { cwd: parallel, windowsHide: true, encoding: 'utf8' })
  localGit('init', '-q')
  localGit('add', '.test-workspace')
  localGit(
    '-c',
    'user.name=Local fixture',
    '-c',
    'user.email=local@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '-m',
    'temporary fixture',
  )
  const baseHead = localGit('rev-parse', 'HEAD')
  id = await invoke('new', {
    template: 'blank',
    data: { name: '并行交付验收', root: parallel, agent: 'codex', goal: '合入两条独立分支后执行联调' },
  })
  await act({
    type: 'stages',
    stages: [{ from: 0, name: '需求与范围' }, { name: '并行实施' }, { name: '联合验收' }],
    taskPhase: 1,
  })
  for (const [kind, title, after, phase] of [
    ['spec', '编写 Spec', undefined, 0],
    ['sign', '签署确认', 'spec', 0],
    ['plan', '开始实施', 'sign', 0],
    ['verify', '集成验证', 'plan', 2],
  ])
    await act({ type: 'add', kind, title, after, phase, prompt: '' })
  const verification = (await state()).flow.steps.find(s => s.kind === 'verify').id
  await act({ type: 'add', kind: 'accept', title: '交付验收', after: verification, phase: 2, prompt: '' })
  await act({ type: 'save', id: 'spec', text: '# 需求确认\n- [ ] 实施接口 A\n- [ ] 调整表结构 B' })
  await approve('spec')
  await approve('sign')
  await act({ type: 'assign', id: 'plan', agent: 'claude', model: 'sonnet' })
  const exchange = await invoke('consult', {
    id: 'spec',
    to: 'plan',
    question: '请检查分支边界',
    attach: true,
  })
  await wait(async () => (await invoke('runInfo', { id: exchange })).status !== 'running')
  assert.equal((await invoke('runInfo', { id: exchange })).status, 'success')
  assert.match((await state()).flow.exchanges[0].reply, /联调/)
  assert.equal((await step('plan')).status, 'idle')
  await run('plan')
  await state()
  await p.reload()
  await enterProject(p, id)
  await click('编辑并确认任务')
  assert.equal(await p.getByLabel('任务类型', { exact: true }).inputValue(), 'delivery')
  await p.getByLabel('隔离并行实施', { exact: true }).check()
  await p.getByLabel('要求工具结果', { exact: true }).check()
  await p.getByLabel('自动返修', { exact: true }).selectOption('1')
  await p.waitForTimeout(420)
  await captureHidden(app, resolve('artifacts/20-parallel-plan.png'))
  await p.locator('.role-picker > summary').click()
  await p.locator('.role-assignment > summary').filter({ hasText: '审查与复核' }).click()
  await p.getByLabel('审查与复核 Bot', { exact: true }).selectOption('api-reviewer')
  assert.equal(await p.getByLabel('审查与复核执行器', { exact: true }).inputValue(), 'dsh')
  assert.equal(
    await p.getByLabel('审查与复核模型', { exact: true }).inputValue(),
    'deepseek-official/deepseek-flash',
  )
  await p.locator('.role-assignment > summary').filter({ hasText: '实现与自测' }).click()
  await p.getByLabel('实现与自测 Bot', { exact: true }).selectOption('api-builder')
  await p.getByLabel('实现与自测恢复跟随任务', { exact: true }).click()
  assert.equal(await p.getByLabel('实现与自测 Bot', { exact: true }).inputValue(), '')
  await p.getByLabel('实现与自测 Bot', { exact: true }).selectOption('api-builder')
  assert.equal(await p.getByLabel('实现与自测执行器', { exact: true }).inputValue(), 'claude')
  assert.equal(await p.getByLabel('实现与自测模型', { exact: true }).inputValue(), 'sonnet')
  await p.locator('details.role-picker').evaluate(e => e.scrollIntoView({ block: 'center' }))
  await p.waitForTimeout(220)
  await captureHidden(app, resolve('artifacts/24-roles.png'))
  await click('确认并生成节点')
  await p.locator('[data-id="API-build"]').waitFor()
  assert.deepEqual(
    (await state()).flow.steps.filter(s => s.ticket).map(s => s.id),
    ['API-build', 'API-review', 'API-merge', 'DB-build', 'DB-review', 'DB-merge'],
  )
  assert.equal((await step('DB-build')).agent, 'claude')
  assert.equal((await step('DB-build')).bot.id, 'api-builder')
  assert.equal((await step('API-review')).bot.id, 'api-reviewer')
  assert.equal((await step('API-review')).agent, 'dsh')
  assert.equal((await step('API-review')).model, 'deepseek-official/deepseek-flash')
  await act({ type: 'assign', id: 'API-build', agent: 'codex' })
  await act({ type: 'assign', id: 'DB-review', agent: 'codex' })
  await click('任务图')
  await p.locator('.task-node').first().waitFor()
  await click('运行流程')
  await click('授权并继续')
  await wait(async () => (await state()).flow.steps.filter(s => s.status === 'running').length === 2, 10000)
  await p.waitForTimeout(400)
  await captureHidden(app, resolve('artifacts/21-parallel.png'))
  await wait(async () => !(await state()).flow.auto, 65000)
  const multi = await state()
  const failedTasks = multi.flow.steps.filter(s => s.status === 'error')
  assert.deepEqual(
    failedTasks.map(s => [s.id, s.lastError]),
    [],
  )
  assert.equal((await step('API-review')).status, 'done')
  assert.equal((await step('DB-review')).status, 'done')
  assert.equal(multi.flow.requireToolTrace, true)
  assert.ok(multi.runs.filter(r => /-(test|review|build)$/.test(r.node)).every(r => r.evidence?.results))
  assert.equal(multi.runs.filter(r => r.node === 'API-review').length, 2)
  assert.equal(multi.runs.filter(r => r.node === 'API-build').length, 2)
  assert.equal(multi.runs.filter(r => r.node === 'DB-build').length, 1)
  assert.ok(multi.flow.exchanges.find(x => x.revision && x.reply.includes('数字字符串')))
  assert.equal((await step(verification)).status, 'idle')
  const pair = ['API-build', 'DB-build'].map(
    id => multi.runs.filter(r => r.node === id).sort((a, b) => a.start - b.start)[0],
  )
  assert.equal(pair.length, 2)
  assert.ok(pair[0].start < pair[1].end && pair[1].start < pair[0].end)
  assert.notEqual(pair[0].workspace, pair[1].workspace)
  assert.equal(multi.runs.find(r => r.node === 'DB-build').model, 'sonnet')
  assert.equal(existsSync(join(parallel, 'api.cjs')), false)
  assert.equal(existsSync(join(parallel, 'schema.cjs')), false)
  await p.getByRole('button', { name: '步骤连线', exact: true }).click()
  for (const [code, filename] of [
    ['API', 'api.cjs'],
    ['DB', 'schema.cjs'],
  ]) {
    if (code === 'DB') {
      // Simulate a concurrent user edit between the two approvals. No production project is touched.
      const manual = "// 保留主工程新增\nmodule.exports = ['id']\n"
      writeFileSync(join(parallel, 'schema.cjs'), manual)
      await p.locator('[data-id="DB-merge"]').click()
      await click('重新读取差异')
      await p.locator('.warning-block').filter({ hasText: '文件冲突 · 主工程' }).waitFor()
      await p.locator('.toast').waitFor({ state: 'hidden' })
      assert.ok(await p.locator('.bottom-actions .primary').isDisabled())
      await captureHidden(app, resolve('artifacts/25-conflict.png'))
      assert.equal(readFileSync(join(parallel, 'schema.cjs'), 'utf8'), manual)
      const oldSpace = (await step('DB-merge')).space
      await click('基于主工程重做此项')
      await click('重建此项')
      await wait(async () => (await step('DB-merge')).space !== oldSpace)
      assert.equal((await step('API-merge')).status, 'done')
      await click('运行流程')
      await click('授权并继续')
      await wait(async () => !(await state()).flow.auto, 45000)
      assert.equal((await step('DB-review')).status, 'done')
      assert.equal(readFileSync(join(parallel, 'schema.cjs'), 'utf8'), manual)
      assert.equal((await state()).runs.filter(r => r.node === 'API-build').length, 2)
    }
    await p.locator('[data-id="' + code + '-merge"]').click()
    await p.locator('.merge-patch').waitFor({ timeout: 14000 })
    assert.ok((await p.locator('.merge-patch').textContent()).includes(filename))
    if (code === 'API') {
      await p.waitForTimeout(180)
      await captureHidden(app, resolve('artifacts/22-merge.png'))
    }
    await p.locator('.bottom-actions .primary').click()
    await click('确认合入')
    await wait(async () => (await step(code + '-merge')).status === 'done')
    assert.ok(existsSync(join(parallel, filename)))
  }
  assert.match(readFileSync(join(parallel, 'api.cjs'), 'utf8'), /typeof n/)
  assert.match(readFileSync(join(parallel, 'schema.cjs'), 'utf8'), /保留主工程新增/)
  assert.equal(localGit('rev-parse', 'HEAD'), baseHead)
  assert.equal(localGit('diff', '--cached', '--name-only'), '')
  await click('运行流程')
  await wait(async () => (await step(verification)).status === 'done')
  assert.deepEqual((await step(verification)).deps, ['API-merge', 'DB-merge'])
  assert.deepEqual((await step('accept')).deps, [verification])
  const queue = await state()
  for (const c of checklist(queue.flow)) await act({ type: 'check', key: c.key, value: true })
  await approve('accept')
  assert.ok((await state()).flow.steps.every(s => s.status === 'done'))
  await click('交付总览')
  await p.locator('.delivery-section').first().waitFor()
  await p.locator('.toast').waitFor({ state: 'hidden' })
  assert.equal(await p.locator('.clause-links').count(), 2)
  assert.equal(await p.locator('.delivery .stage-summary').count(), 3)
  await captureHidden(app, resolve('artifacts/23-delivery.png'))
  await invoke('export', { history: false })
  const record = readFileSync(out, 'utf8')
  for (const part of [
    '交付总览',
    'Spec 条款追踪',
    '实施接口 A',
    '调整表结构 B',
    '任务依赖',
    '验证与合入证据',
    '人工验收清单',
    '已签收',
    '审查退回',
    'Claude Code / sonnet',
    '条工具结果',
  ])
    assert.ok(record.includes(part), part)
  assert.doesNotMatch(record, /发送的上下文|检查分支边界|tandem-fixture-/)
  await invoke('export', { history: true })
  assert.match(readFileSync(out, 'utf8'), /请检查分支边界/)
  await click('待核查')
  assert.equal(await p.locator('.proof-row .item-name').count(), 0)
  await p.locator('.delivery-section .batch-views').getByRole('button', { name: '全部', exact: true }).click()
  await p
    .locator('.proof-row .item-name b')
    .filter({ hasText: /^DB · 调整表结构 B$/ })
    .click()
  await p.locator('.tab.active').filter({ hasText: '动向' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS · node consultation and signed Spec → two isolated concurrent development branches → automatic review feedback and rework → human diff review → merged verification → acceptance',
  )
  console.log(
    'PASS · Electron with synthetic CLI processes, real local DOCX/PDF import, blocked write, error, stop, retry, handoff, failing test, implementation, review, verification, Git, export, acceptance',
  )
} catch (err) {
  const p = await app.firstWindow()
  console.error(
    (
      await p
        .locator('body')
        .innerText({ timeout: 1800 })
        .catch(() => '')
    ).slice(-600),
  )
  await captureHidden(app, resolve('artifacts/failed-repo.png')).catch(() => {})
  if (id) await p.evaluate(flow => window.tandem.invoke({ cmd: 'stop', flow }), id).catch(() => {})
  throw err
} finally {
  await app.close()
}
