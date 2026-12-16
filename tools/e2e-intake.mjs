// End-to-end rehearsal for a real (non-demo) requirement with a deterministic CLI.
// No visible Electron windows, no account access and no reads of the user's projects.
import { captureHidden } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { defaults, agents } from '../src/shared/types.ts'
mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const base = mkdtempSync(resolve('.local', 'intake-'))
const projects = ['refund-service', 'merchant-web', 'order-gateway'].map(name => {
  const dir = join(base, name)
  mkdirSync(dir)
  writeFileSync(join(dir, 'test-source.txt'), 'input-for-' + name)
  return dir
})
const config = structuredClone(defaults)
const fixture = join(base, 'fixture.cjs')
writeFileSync(
  fixture,
  [
    "const fs=require('node:fs')",
    'const args=process.argv.slice(2)',
    "if(args.includes('--version')){console.log('isolated-fixture 2.1.0');process.exit(0)}",
    "if(args.includes('--help')){console.log('headless --json');process.exit(0)}",
    "const p=fs.readFileSync(0,'utf8')",
    "const title=p.split('负责单个节点「')[1]?.split('」')[0]||''",
    "let text='已核对当前需求，退款以申请单号和订单版本去重。'",
    "if(title.startsWith('代码仓库')){if(!args.includes('read-only'))process.exit(6);text=fs.readFileSync('test-source.txt','utf8')}",
    "if(title==='AI 向我提问') text='哪些入口会触发退款？\\n建议文档：接口文档、测试文档'",
    "if(title==='编写 Spec') text='## 退款规则\\n申请单号和订单版本相同时只受理一次。\\n\\n- [ ] 同一申请只退款一次'",
    "if(title.startsWith('编写')&&title!=='编写 Spec')text='## '+title.slice(2)+'\\n\\n按申请单号和订单版本核对幂等行为。'",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))",
    "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:5,output_tokens:3}}))",
  ].join('\n'),
)
for (const a of agents) {
  const executable = join(base, a + '.cmd')
  writeFileSync(executable, '@echo off\r\n"' + process.execPath + '" "%~dp0fixture.cjs" %*\r\n')
  config.agents[a] = { host: 'native', distro: '', model: '', executable }
}
const env = { ...process.env, TANDEM_TEST_HIDDEN: '1', TANDEM_DATA_DIR: join(base, 'profile') }
delete env.ELECTRON_RUN_AS_NODE
const exe = process.argv[2]
const app = await electron.launch({
  ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
  env,
  timeout: 55000,
})
const p = await app.firstWindow()
p.setDefaultTimeout(20000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const field = n => p.getByLabel(n, { exact: true })
const click = (n, scope = p) => scope.getByRole('button', { name: n, exact: true }).first().click()
const hidden = async () =>
  assert.ok(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(w => !w.isVisible() && !w.isFocused()),
    ),
  )
const shot = async name => {
  await hidden()
  await p.waitForTimeout(360)
  await captureHidden(app, resolve('artifacts/' + name + '.png'))
}
const modal = p.locator('dialog[open]')
const call = (cmd, fields = {}) => p.evaluate(q => window.tandem.invoke(q), { cmd, ...fields })
const snap = () => call('boot')
const w = async () => (await snap()).flow
const wait = async fn => {
  const end = Date.now() + 24000
  while (!(await fn())) {
    if (Date.now() > end) throw Error('Timeout ' + fn)
    await p.waitForTimeout(110)
  }
}
try {
  await p.locator('.workbench').waitFor()
  await hidden()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 950))
  await call('saveSettings', { value: config })
  await click('新建需求')
  await p.locator('#project-root').waitFor()
  assert.doesNotMatch(await modal.innerText(), /默认 Agent|仅编排草稿|并行交付演练/)
  assert.equal(await modal.locator('[aria-label="执行器"]').count(), 0)
  await p.getByPlaceholder('例如，报销单多级审批').fill('退货退款 · 防止重复受理')
  await p.locator('#project-root').fill('E:\\Projects\\refund-service')
  await p
    .getByPlaceholder(/希望为谁解决/)
    .fill('同一笔退款请求通过商家后台和网关重复提交时，只允许受理一次。')
  for (let i = 1; i < 3; i++) {
    await click('添加代码仓库')
    await field('附加仓库 ' + i).fill('E:\\Projects\\' + basename(projects[i]))
  }
  await click('添加网址')
  await field('资料网址').fill('https://docs.example.com/refunds')
  await field('资料名称').fill('退款需求原文')
  await click('仅添加链接')
  await click('添加网址')
  await field('资料网址').fill('https://docs.example.com/order')
  await field('资料名称').fill('订单状态说明')
  await field('资料正文').fill('不可重复发起同一个订单版本的退款。')
  await click('加入资料')
  await click('粘贴正文')
  await field('资料名称').fill('验收边界')
  await field('资料正文').fill('已受理的申请，重复提交需返回原结果。')
  await click('加入资料')
  assert.equal(await modal.locator('.modal-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
  await modal.locator('.modal-body').evaluate(el => (el.scrollTop = 0))
  await shot('60-create')
  await p.locator('#project-root').fill(projects[0])
  for (let i = 1; i < 3; i++) await field('附加仓库 ' + i).fill(projects[i])
  await field('附加仓库 2').blur()
  assert.deepEqual(
    await modal.locator('.repository-path-display:visible strong').allTextContents(),
    projects.map(d => basename(d)),
  )
  for (const [i, input] of (await modal.locator('.repository-path input').all()).entries()) {
    assert.equal(await input.inputValue(), projects[i])
    assert.equal(await input.getAttribute('title'), projects[i])
  }
  await click('创建需求')
  await modal.waitFor({ state: 'hidden' })
  await p.locator('[data-id="repository"]').waitFor()
  const demand = await w(),
    flow = demand.id
  const repos = demand.steps.filter(n => n.kind === 'repository')
  assert.equal(repos.length, 3)
  assert.equal(demand.agent, undefined)
  assert.deepEqual(
    demand.materials.map(m => m.sourceType),
    ['link', 'paste', 'paste'],
  )
  assert.ok(demand.steps.every(n => !n.bot || !!n.bot.agent))
  const update = data => call('change', { flow, data })
  const run = async (id, text = '') => {
    const rid = await call('run', { flow, id, text })
    await wait(async () => (await call('runInfo', { id: rid })).status !== 'running')
    const value = await call('runInfo', { id: rid })
    assert.equal(value.status, 'success', value.error)
    return value
  }
  const approve = (id, text) => update({ type: 'approve', id, text })
  await p.locator('.toast').waitFor({ state: 'hidden' })
  await shot('61-repositories')
  await approve('meeting', '重复消息不再重新调用支付渠道。')
  const first = await Promise.all([run('read'), run('repository')])
  assert.match(first[0].prompt, /未读取正文/)
  assert.doesNotMatch(first[1].prompt, /docs.example.com|支付渠道/)
  await Promise.all([run(repos[1].id), run(repos[2].id)])
  const ask = await run('ask')
  for (const root of projects) assert.ok(ask.prompt.includes('input-for-' + basename(root)))
  await run('ask', '商家后台与网关均可提交。')
  await approve('ask')
  await run('challenge', '撤销后再次发起要怎么处理？')
  await p.locator('[data-id="challenge"]').click()
  await click('完成反问')
  await p.locator('.doc-picker').waitFor()
  assert.equal(await modal.locator('input:checked').count(), 2)
  await modal.getByText('实施文档', { exact: true }).click()
  await field('自定义文档名称').fill('联调手册')
  await click('添加文档')
  await field('联调手册要求').fill('包括联调环境、测试数据、调用顺序与责任边界。')
  await modal.locator('.modal-body').evaluate(el => (el.scrollTop = 0))
  await shot('62-documents')
  await click('确认并进入需求拆分')
  await p.locator('[data-id="spec"]').waitFor()
  await click('生成 Spec')
  await click('审阅 Spec')
  await click('确认并展开文档编写')
  const docs = (await w()).steps.filter(n => n.document)
  assert.equal(docs.length, 4)
  assert.equal((await w()).steps.find(n => n.id === 'sign').deps.length, 5)
  await shot('63-dynamic-docs')
  assert.ok(Number((await p.locator('.zoom').innerText()).replace('%', '')) >= 78)

  for (let i = 0; i < 4; i += 2) {
    await Promise.all(docs.slice(i, i + 2).map(n => run(n.id)))
    for (const n of docs.slice(i, i + 2)) await approve(n.id)
  }
  await p.locator('[data-id="sign"]').click()
  await p.locator('.review-docs').waitFor()
  assert.equal(await p.locator('.review-docs details').count(), 5)
  await shot('64-sign')
  await click('签署全部 5 份文档')
  await wait(async () => Object.keys((await w()).signedDocuments || {}).length === 4)
  const zip = join(base, 'docs.zip')
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  }, zip)
  await click('交付总览')
  await p.locator('.document-ledger').waitFor()
  assert.equal(await p.locator('.document-ledger .document-links button').count(), 5)
  await click('导出签署文档 ZIP', p.locator('.document-ledger'))
  // A file can already exist while writeFile is still flushing the archive.
  await p.getByText('已导出签署文档 ZIP', { exact: true }).waitFor()
  const signed = unzipSync(readFileSync(zip))
  assert.equal(Object.keys(signed).length, 5)
  assert.match(strFromU8(signed['01-Spec-v1.md']), /同一申请只退款一次/)
  for (const [i, doc] of docs.entries()) {
    const name = doc.document.name
    const text = strFromU8(signed['0' + (i + 2) + '-' + name + '-v1.md'])
    assert.equal(text, '## ' + name + '\n\n按申请单号和订单版本核对幂等行为。')
  }
  const plan = await call('prompt', { flow, id: 'plan', text: '' })
  for (const d of docs) assert.ok(plan.includes(d.document.name))
  const tid = await call('saveTemplate', { flow, name: '网关需求流程', description: '' })
  const template = await call('template', { id: tid })
  assert.equal(template.steps.length, 10)
  assert.doesNotMatch(JSON.stringify(template), /refund-service|docs.example.com|联调手册|merchant-web/)
  const previous = (await w()).steps.find(n => n.id === 'plan').bot
  await p.locator('[title="工作台设置"]').click()
  await click('Bots', p.locator('.choice-list'))
  await p.locator('[title="编辑 Plan"]').click()
  await field('执行器').selectOption('claude')
  await field('Bot 模型').fill('sonnet')
  await click('保存 Bot')
  await wait(async () =>
    (await snap()).settings.bots.some(
      b => b.id === 'builtin-plan' && b.agent === 'claude' && b.model === 'sonnet',
    ),
  )
  const another = await call('new', {
    data: { name: '第二条需求', root: projects[0], goal: '核对退款失败后的处理方式' },
  })
  const bot = (await call('boot', { flow: another, background: true })).flow.steps.find(
    n => n.id === 'plan',
  ).bot
  assert.equal(bot.agent, 'claude')
  assert.equal(bot.model, 'sonnet')
  assert.deepEqual(
    (await call('boot', { flow, background: true })).flow.steps.find(n => n.id === 'plan').bot,
    previous,
  )
  await click('Agent 沙箱', p.locator('.choice-list'))
  await click('新建沙箱')
  await field('沙箱名称').fill('CR 专用')
  await p.locator('.sandbox-skills input[value="code-review"]').check()
  const upload = field('本地技能文件')
  await upload.setInputFiles({
    name: 'SKILL.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('---\nname: api-check\n---\n列出需改动的 API 契约。'),
  })
  await p.locator('.local-skill summary').click()
  await p.getByText('列出需改动的 API 契约。', { exact: false }).waitFor()
  await p.locator('[title="移除技能 api-check"]').click()
  assert.equal(await p.locator('.local-skill').count(), 0)
  await click('添加 MCP')
  await field('MCP 名称 1').fill('docs')
  await field('MCP 地址 1').fill('https://tools.example.com/mcp')
  await shot('65-sandbox')
  await click('下载并创建')
  await p.getByText('安装独立的 Codex？', { exact: true }).waitFor()
  await click('取消', modal.last())
  await hidden()
  assert.deepEqual(errors, [])
  console.log(
    'PASS · no requirement-level Agent, URLs, three code roots, four parallel companion docs, five versioned deliveries, clean template, Bot snapshots, sandbox consent',
  )
} catch (e) {
  console.error(
    errors,
    await p
      .locator('body')
      .innerText()
      .then(s => s.slice(-800))
      .catch(() => ''),
  )
  await shot('intake-failed').catch(() => {})
  throw e
} finally {
  await app.close()
}
