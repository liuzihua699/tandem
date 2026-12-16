import { checklist } from '../src/shared/workflow.ts'
import { parsePlan } from '../src/shared/tickets.ts'
import { captureHidden } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve, dirname, delimiter } from 'node:path'
import { agents, defaults } from '../src/shared/types.ts'
import { gitBinary } from '../src/main/changes.ts'
const top = resolve('.local', 'issues-190')
mkdirSync(top, { recursive: true })
const base = mkdtempSync(join(top, 'e2e-'))
const data = join(base, 'data'),
  home = join(base, 'home')
for (const dir of [data, home, join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')])
  mkdirSync(dir, { recursive: true })
const git = (...args) =>
  execFileSync(
    gitBinary,
    [
      '-c',
      'core.hooksPath=NUL',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ],
    { windowsHide: true, encoding: 'utf8', cwd: base },
  ).trim()
const upstream = join(data, 'test-upstream.git')
git('init', '-q', '-b', 'main', 'project')
writeFileSync(join(base, 'project', 'README.md'), '# Tandem\n')
writeFileSync(
  join(base, 'project', 'meeting.ts'),
  'export function canContinue(notes, skipped, ready) { return Boolean(notes) && ready }\n',
)
writeFileSync(
  join(base, 'project', 'meeting.test.mjs'),
  [
    "import {canContinue} from './meeting.ts'",
    "import assert from 'node:assert/strict'",
    "assert.equal(canContinue('',false,true),false)",
    "assert.equal(canContinue('',true,false),false)",
    "assert.equal(canContinue('notes',false,true),true)",
    "assert.equal(canContinue('',true,true),true)",
  ].join('\n'),
)
git('-C', 'project', 'add', 'README.md', 'meeting.ts', 'meeting.test.mjs')
git('-C', 'project', 'commit', '-qm', 'init')
git('clone', '-q', '--bare', 'project', upstream)
const sha = git('--git-dir=' + upstream, 'rev-parse', 'main')
copyFileSync('tools/fixtures/github.cjs', join(data, 'github.cjs'))
copyFileSync('tools/fixtures/issue-bot.cjs', join(home, 'issue-bot.cjs'))
const file = join(data, 'github.json')
const db = () => JSON.parse(readFileSync(file, 'utf8'))
const update = props => writeFileSync(file, JSON.stringify({ ...db(), ...props }))
writeFileSync(file, JSON.stringify({ items: [] }))
const config = structuredClone(defaults)
for (const agent of agents) {
  const executable = join(home, agent + '.cmd')
  writeFileSync(executable, '@echo off\r\n"' + process.execPath + '" "%~dp0issue-bot.cjs" %*\r\n')
  config.agents[agent] = { host: 'native', distro: '', model: '', executable }
}
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  TANDEM_TEST_HIDDEN: '1',
  TANDEM_DATA_DIR: data,
  TANDEM_TEST_FIXTURES: '1',
  TANDEM_TEST_GH_NODE: process.execPath,
}
for (const k of Object.keys(env))
  if (/^(?:path$|ELECTRON_RUN_AS_NODE|GH_|GITHUB_|GIT_|ANTHROPIC_|GOOGLE_|GEMINI_|COPILOT_|OPENAI_)/i.test(k))
    delete env[k]
env.PATH = [
  home,
  dirname(process.execPath),
  dirname(gitBinary),
  join(process.env.SystemRoot, 'System32'),
  process.env.SystemRoot,
].join(delimiter)
let app, p
const exe = process.argv[2]
const errors = []
const launch = async () => {
  app = await electron.launch({
    ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
    env,
    timeout: 60000,
  })
  p = await app.firstWindow()
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', e => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 250))
  })
  p.setDefaultTimeout(30000)
  await p.locator('.workbench').waitFor()
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data)
  await resize(1360, 860)
}
async function resize(width, height) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const [window] = BrowserWindow.getAllWindows()
      assertHidden(window)
      function assertHidden(win) {
        if (win.isVisible() || win.isFocused()) throw Error('Hidden window expected')
      }
      window.setSize(...size)
    },
    [width, height],
  )
  await p.waitForTimeout(250)
}
const call = (cmd, fields = {}) => p.evaluate(r => window.tandem.invoke(r), { cmd, ...fields })
const view = () => call('issues', { action: { op: 'view' } })
const button = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first()
const click = (name, scope = p) => button(name, scope).click()
const field = name => p.getByLabel(name, { exact: true })
const wait = async fn => {
  const end = Date.now() + 45000
  while (!(await fn())) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + String(fn))
    await p.waitForTimeout(100)
  }
}
const shot = async name => {
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await p.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(a => a.effect?.getComputedTiming().endTime < 1000)
        .map(a => a.finished),
    )
  })
  await p.waitForTimeout(220)
  await captureHidden(app, join(top, name + '.png'))
}
async function iterate(flow) {
  const state = async () => (await call('boot', { flow })).flow
  const step = async id => (await state()).steps.find(s => s.id === id)
  const act = data => call('change', { flow, data })
  const approve = id => act({ type: 'approve', id })
  const run = async (id, text = '') => {
    const key = await call('run', { flow, id, text })
    await wait(async () => (await step(id)).status !== 'running')
    const info = await call('runInfo', { id: key })
    assert.equal(info.status, 'success', id + ' ' + info.error)
    return info
  }
  const reading = await run('read')
  assert.match(reading.prompt, /没有笔记时可以明确跳过/)
  assert.ok(!reading.prompt.includes('不对外的讨论'))
  await run('repository')
  const ask = await run('ask')
  assert.match(ask.prompt, /以 Issue 原文/)
  await run('ask', '仍需等待文档和仓库研读，只交付 Spec。')
  await approve('ask')
  await run('challenge', '跳过会议、文档还没有读完时能进入提问吗？')
  await approve('challenge')
  await run('spec')
  await approve('spec')
  await approve('sign')
  await run('plan')
  await act({
    type: 'plan',
    tickets: parsePlan((await step('plan')).revisions.at(-1).content).map(t => ({
      ...t,
      strategy: 'reviewed',
    })),
    requireToolTrace: true,
  })
  const dev = (await state()).steps.find(s => s.kind === 'build')
  assert.ok(dev)
  await assert.rejects(call('run', { flow, id: dev.id, text: '' }), /写入|授权/)
  await act({ type: 'write', allow: true })
  const execution = await run(dev.id)
  assert.ok(execution.evidence.results, 'Missing real command result')
  assert.equal((await step(dev.id)).status, 'done')
  const review = (await state()).steps.find(s => s.kind === 'review')
  await run(review.id)
  await run('verify')
  const checked = (await step('verify')).revisions.at(-1)
  assert.equal(checked.report.release.level, 'minor')
  assert.match(checked.releaseTree, /^[a-f0-9]{40}$/)
  const checks = checklist(await state())
  assert.ok(checks.length)
  for (const c of checks) await act({ type: 'check', key: c.key, value: true })
  await approve('accept')
  assert.ok((await state()).steps.every(s => s.status === 'done'))
  console.log(
    'Linked demand passed through two-way alignment, signed Spec, one delivery, real test and acceptance',
  )
}
async function run() {
  await launch()
  await call('saveSettings', { value: config })
  await click('Issue 工作台')
  await wait(async () => !!(await view()).synced)
  await shot('empty')
  await click('讨论新 Issue')
  assert.equal(await field('提案 Bot').inputValue(), 'builtin-analysis')
  await field('描述你的想法').fill('没有会议但笔记必须确认，我需要无会议也能继续。这是不对外的讨论。')
  await click('发送想法')
  await p
    .getByText(/建议明确提供/)
    .first()
    .waitFor()
  assert.equal(db().items.length, 0)
  await shot('discussion')
  await click('整理为 Issue')
  await field('Issue 标题').waitFor()
  assert.match(await field('Issue 标题').inputValue(), /无会议/)
  assert.ok(!(await field('Issue 正文').inputValue()).includes('不对外的讨论'))
  await field('Issue 标题').fill('未召开产品会议时允许跳过会议笔记')
  await click('保存提案')
  await wait(async () => (await view()).discussions[0].proposal?.title === '未召开产品会议时允许跳过会议笔记')
  await shot('proposal')
  await click('发布 Issue')
  await click('取消', p.locator('dialog').last())
  assert.equal(db().items.length, 0)
  await click('发布 Issue')
  await click('确认公开发布')
  await field('认领 Bot').waitFor()
  assert.equal(await field('认领 Bot').inputValue(), '')
  assert.equal(await field('认领 Bot').locator('option[value="builtin-analysis"]').count(), 0)
  await field('认领 Bot').selectOption('builtin-build')
  const created = db().items[0]
  const owners = async assignees => {
    update({ items: [{ ...created, assignees }] })
    await click('同步 GitHub')
    await wait(async () => {
      const state = await view()
      return !state.pending.sync && (state.items[0].assignees[0] || '') === (assignees[0]?.login || '')
    })
  }
  await owners([{ login: 'other-maintainer' }])
  await p.getByText(/已有负责人 @other-maintainer/).waitFor()
  assert.ok(await button('认领并生成需求').isDisabled())
  assert.ok(!(await p.locator('.iw-claim').textContent()).includes('@tandem-dev'))
  await owners([])
  await p.getByText(/认领后，GitHub 负责人将是 @tandem-dev/).waitFor()
  assert.ok(await button('认领并生成需求').isEnabled())
  await shot('claim')
  await click('认领并生成需求')
  await click('确认认领')
  await button('打开需求').waitFor({ timeout: 35000 })
  const link = (await view()).links[0]
  const snapshot = await call('boot', { flow: link.flow })
  assert.equal(snapshot.summaries.length, 1)
  assert.equal(snapshot.chats.length, 0)
  assert.equal(snapshot.flow.issue, 42)
  assert.equal(snapshot.flow.steps.length, 9)
  assert.equal(snapshot.runs.length, 0)
  assert.ok(!snapshot.flow.auto && !snapshot.flow.writeAllowed)
  assert.ok(snapshot.flow.root.startsWith(data))
  assert.ok(!JSON.stringify(snapshot.flow).includes('不对外的讨论'))
  await shot('demand')
  await click('打开需求')
  await p.locator('.project-tabs').waitFor()
  await click('Issue #42')
  await click('准备 PR')
  await p.getByText('独立工程还没有可提交的变更。').waitFor()
  await click('返回', p.locator('dialog').last())
  await click('打开需求')
  await p.locator('.project-tabs').waitFor()
  await iterate(link.flow)
  assert.equal(git('--git-dir=' + upstream, 'branch', '--list', 'codex/*'), '')
  const evidence = await call('issues', { action: { op: 'preview', number: 42 } })
  assert.equal(evidence.release.recommended.level, 'minor')
  assert.equal(evidence.release.signals.length, 4)
  assert.equal(evidence.release.incomplete, false)
  await click('Issue #42')
  await click('准备 PR')
  await p
    .getByText(/meetingIsOptional/)
    .first()
    .waitFor()
  await field('查看文件差异').selectOption('meeting.ts')
  await p.getByText(/提交仍将包含/).waitFor()
  await field('查看文件差异').selectOption('')
  await field('PR 说明').fill('支持跳过本次会议，保留对其他前置节点的校验。')
  const pick = field('合并后发布')
  assert.equal(await pick.inputValue(), 'minor')
  await p.getByText('无会议时新增跳过选项，原有笔记和确认流程兼容。', { exact: true }).first().waitFor()
  await pick.selectOption('patch')
  const ack = field('我已核对发布风险')
  assert.ok(await button('提交草稿 PR').isDisabled())
  await ack.check()
  assert.ok(await button('提交草稿 PR').isEnabled())
  await pick.selectOption('major')
  assert.ok(!(await ack.isChecked()))
  await pick.selectOption('minor')
  assert.equal(await ack.count(), 0)
  await click('提交草稿 PR')
  await click('取消', p.locator('dialog').last())
  assert.equal(db().pr, undefined)
  assert.equal(git('--git-dir=' + upstream, 'branch', '--list', 'codex/*'), '')
  await shot('diff')
  await click('提交草稿 PR')
  await click('确认推送并创建')
  await button('查看 PR #43').waitFor({ timeout: 35000 })
  assert.equal(db().pr.draft, true)
  assert.match(db().pr.body, /^<!-- tandem-release:minor -->/)
  assert.match(db().pr.body, /Closes #42/)
  assert.equal(git('--git-dir=' + upstream, 'rev-parse', 'main'), sha)
  assert.match(git('--git-dir=' + upstream, 'show', 'codex/issue-42:meeting.ts'), /meetingIsOptional/)
  assert.ok(!readFileSync(join(data, 'requests.log'), 'utf8').includes('不对外的讨论'))
  await shot('pull')
  const first = db().pr.head.sha
  const docs = join(snapshot.flow.root, 'README.md')
  writeFileSync(docs, '# Tandem\n\nMeeting notes may be skipped explicitly.\n')
  await click('更新 PR')
  await p
    .getByText(/Meeting notes may be skipped/)
    .first()
    .waitFor()
  assert.ok(!(await field('本次变更').textContent()).includes('meetingIsOptional'))
  await field('提交说明').fill('补充使用说明')
  await p.getByText(/原建议已失效/).waitFor()
  assert.ok(await button('推送更新').isDisabled())
  await ack.check()
  update({ pr: { ...db().pr, labels: [{ name: 'release:patch' }] } })
  await click('推送更新')
  await click('确认更新 PR')
  await p.getByText(/已变化，请重新预览/).waitFor()
  assert.equal(git('--git-dir=' + upstream, 'rev-parse', 'codex/issue-42'), first)
  await click('重新预览')
  await p.getByText(/GitHub 标签 · release:patch/).waitFor()
  assert.ok(!(await ack.isChecked()))
  await ack.check()
  await shot('release-review')
  await click('推送更新')
  await click('确认更新 PR')
  await wait(async () => !!db().pr && db().pr.head.sha !== first)
  await wait(async () => !(await view()).links[0].submission.next)
  assert.equal(git('--git-dir=' + upstream, 'rev-parse', 'codex/issue-42^'), first)
  assert.equal(git('--git-dir=' + upstream, 'rev-parse', 'main'), sha)
  const writes = readFileSync(join(data, 'requests.log'), 'utf8')
    .trim()
    .split('\n')
    .map(x => JSON.parse(x))
    .filter(v => v.method === 'POST')
  assert.deepEqual(
    writes.map(x => x.url.split('tandem/')[1]),
    ['issues', 'issues/42/assignees', 'pulls'],
  )
  await app.close()
  await launch()
  update({ offline: true })
  await click('Issue 工作台')
  await p
    .getByText(/gh auth login/)
    .first()
    .waitFor()
  await button('查看 PR #43').waitFor()
  await resize(1040, 666)
  await p.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await shot('narrow')
  update({
    offline: false,
    items: db().items.map(i => ({ ...i, state: 'closed' })),
    pr: { ...db().pr, state: 'closed', merged_at: new Date().toISOString() },
  })
  await click('同步 GitHub')
  await wait(async () => (await view()).links[0].pull?.state === 'merged')
  await click('已关闭')
  await button('查看 PR #43').waitFor()
  assert.deepEqual(errors, [])
  console.log('OK · hidden discussions, claim, isolated demand, PR, offline recovery, sync and restart')
}
try {
  await run()
} catch (e) {
  console.error('Isolated test directory', base, errors)
  if (p && !p.isClosed()) {
    console.error((await p.locator('body').innerText()).slice(-850))
    await captureHidden(app, join(top, 'failed.png')).catch(() => {})
  }
  throw e
} finally {
  if (app) await app.close().catch(() => {})
}
