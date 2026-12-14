import { report } from '../src/shared/report.ts'
import { suggestedDocuments } from '../src/shared/documents.ts'
import { fanLayout, smallCard } from '../src/ui/fan-layout.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, unzipSync } from 'fflate'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Engine } from '../src/main/engine.ts'
import { Store } from '../src/main/store.ts'
import { documentBundle } from '../src/main/materials.ts'
import { sandboxEnv, writeCodexProfile, AgentSandboxes } from '../src/main/agents/sandbox.ts'
import { readWebDocument, publicIp, htmlText } from '../src/main/web-material.ts'
import { defaults, requestSchema, sandboxSchema, type Workflow, type Sandbox } from '../src/shared/types.ts'
import { builtins, builtinBots } from '../src/shared/bots.ts'
import { fourSteps, capture } from '../src/shared/templates.ts'
import {
  change,
  createFlow,
  begin,
  settle,
  ready,
  node,
  output,
  documentNodes,
  blockers,
  executor,
  workspaceOf,
  latest,
} from '../src/shared/workflow.ts'
import { compose } from '../src/shared/prompts.ts'

const p = { name: '退货', root: 'C:/service', goal: '处理退款' }
const docs = [
  { name: '接口文档', brief: '鉴权、错误' },
  { name: '测试文档', brief: '拒绝过期退款' },
]
function complete(w: Workflow, id: string, text: string, success = true) {
  const run = crypto.randomUUID()
  begin(w, id, '查看', run)
  settle(w, id, run, { status: success ? 'success' : 'error', text })
}
function aligned() {
  const w = createFlow(p)
  complete(w, 'read', '资料已读')
  complete(w, 'repository', '仓库信息')
  change(w, { type: 'approve', id: 'meeting', text: '会议信息' })
  complete(w, 'ask', '哪些接口')
  complete(w, 'ask', '共识')
  change(w, { type: 'approve', id: 'ask' })
  complete(w, 'challenge', '验收方式')
  change(w, { type: 'approve', id: 'challenge', documents: docs })
  return w
}
function sign(w: Workflow) {
  complete(w, 'spec', '业务说明\n- [ ] 退款可观察')
  change(w, { type: 'approve', id: 'spec' })
  assert.deepEqual(
    ready(w).map(n => n.document?.name),
    docs.map(d => d.name),
  )
  const [a, b] = documentNodes(w)
  for (const n of [a, b]) {
    assert.equal(n.bot?.agent, 'codex')
    const prompt = compose(w, n, '', () => '')
    assert.match(prompt, /业务说明/)
    assert.ok(prompt.includes(n.document!.brief))
    assert.ok(!prompt.includes('另一份文档内容'))
    complete(w, n.id, '另一份文档内容' + n.document!.name)
    change(w, { type: 'approve', id: n.id })
    if (n === a) assert.throws(() => change(w, { type: 'approve', id: 'sign' }), /前置/)
  }
  change(w, { type: 'approve', id: 'sign' })
}

test('创建 IPC 忽略旧需求执行器，所有工作节点冻结角色级 Agent 和模型', () => {
  const cmd = requestSchema.parse({ cmd: 'new', data: { ...p, agent: 'pi' } })
  assert.ok(cmd.cmd === 'new' && !('agent' in cmd.data))
  const settings = structuredClone(defaults)
  settings.defaultAgent = 'claude'
  settings.agents.claude.model = 'sonnet'
  settings.bots = [{ ...builtins.plan, agent: 'dsh', model: 'deepseek-official/deepseek-flash' }]
  const w = createFlow(cmd.data, fourSteps(), settings)
  assert.equal(w.agent, undefined)
  assert.equal(w.stages?.[1], '需求拆分')
  for (const s of w.steps.filter(s => !['meeting', 'sign', 'accept'].includes(s.kind)))
    assert.ok(s.bot?.agent)
  assert.equal(node(w, 'spec').bot?.model, 'sonnet')
  assert.equal(node(w, 'plan').bot?.agent, 'dsh')
  settings.bots[0].agent = 'pi'
  settings.agents.claude.model = 'opus'
  assert.equal(executor(w, node(w, 'plan')), 'dsh')
  assert.equal(node(w, 'spec').bot?.model, 'sonnet')
  assert.ok(builtinBots(settings).every(b => b.agent && b.model !== undefined))
  assert.equal(capture(w, '保存', '').agent, undefined)
})

test('多个代码仓库从各自根目录独立研读，错误阻断，重试汇合，变更仅影响下游', () => {
  const w = createFlow({ ...p, repositories: ['D:/frontend', 'D:/gateway'] })
  const reads = w.steps.filter(n => n.kind === 'repository')
  assert.deepEqual(
    reads.map(n => workspaceOf(w, n)),
    ['C:/service', 'D:/frontend', 'D:/gateway'],
  )
  assert.equal(ready(w).length, 5)
  change(w, { type: 'approve', id: 'meeting', text: '会议私有内容' })
  complete(w, 'read', '需求摘要')
  for (const n of reads) {
    assert.doesNotMatch(
      compose(w, n, '读取', () => ''),
      /会议私有内容|需求摘要|已阅读/,
    )
    complete(w, n.id, '已阅读 ' + n.title, n !== reads[2])
  }
  assert.deepEqual(
    blockers(w, node(w, 'ask')).map(s => s.id),
    [reads[2].id],
  )
  assert.throws(() => begin(w, 'ask', '提问', 'premature'), /前置/)
  complete(w, reads[2].id, '网关结论')
  assert.match(
    compose(w, node(w, 'ask'), '', () => ''),
    /网关结论/,
  )
  complete(w, 'ask', '合并提问')
  const t = capture(w, '独立模板', '')
  assert.doesNotMatch(JSON.stringify(t), /frontend|gateway|网关结论|repo-/)
  assert.deepEqual(t.steps.find(n => n.id === 'ask')?.deps, ['read', 'meeting', 'repository'])
  change(w, { type: 'project', ...p, repositories: ['D:/frontend'] })
  assert.equal(node(w, 'ask').stale, true)
  assert.equal(node(w, reads[1].id).status, 'done')
  assert.equal(node(w, 'meeting').status, 'done')
  assert.equal(w.archived[0].id, reads[2].id)
  assert.throws(() => change(w, { type: 'project', ...p, repositories: ['c:/SERVICE/'] }), /重复/)
})

test('动态文档独立起草、版本签署、按边传递、按份导出，模板不包含临时任务', () => {
  const w = aligned()
  assert.equal(documentNodes(w).length, 2)
  assert.throws(() => change(w, { type: 'documents', documents: [docs[0], docs[0]] }), /重复/)
  assert.throws(() => change(w, { type: 'approve', id: 'sign' }), /前置/)
  sign(w)
  const [a, b] = documentNodes(w)
  for (const n of [a, b]) assert.equal(latest(n)?.id, w.signedDocuments?.[n.id])
  const raw = compose(w, node(w, 'plan'), '', () => '')
  assert.match(raw, /另一份文档内容接口文档/)
  assert.match(raw, /另一份文档内容测试文档/)
  const zip = unzipSync(documentBundle(w))
  assert.deepEqual(Object.keys(zip), ['01-Spec-v1.md', '02-接口文档-v1.md', '03-测试文档-v1.md'])
  assert.equal(strFromU8(zip['02-接口文档-v1.md']), output(a))
  change(w, {
    type: 'plan',
    tickets: [{ id: 'T', title: '退货', brief: '业务', covers: [1], criteria: ['测试'], after: [] }],
  })
  assert.match(
    compose(w, node(w, 'T-build'), '', () => ''),
    /另一份文档内容接口文档/,
  )
  const t = capture(w, '保留骨架', '')
  assert.equal(t.steps.length, 10)
  assert.deepEqual(t.steps.find(n => n.id === 'sign')?.deps, ['spec'])
  assert.doesNotMatch(JSON.stringify(t), /另一份文档内容|doc-|鉴权、错误|拒绝过期退款/)
  assert.throws(() => change(w, { type: 'remove', id: a.id }), /文档/)
  assert.throws(() => change(w, { type: 'connect', from: b.id, to: 'sign', remove: true }), /清单/)
  change(w, { type: 'reopen', id: a.id })
  assert.equal(w.signed, undefined)
  assert.equal(w.signedDocuments, undefined)
  assert.equal(node(w, 'plan').status, 'idle')
  assert.equal(b.status, 'done')
  assert.throws(() => begin(w, 'plan', '实施', 'blocked'), /前置/)
  assert.throws(() => documentBundle(w), /签署/)
  change(w, { type: 'save', id: a.id, text: '已修订' })
  change(w, { type: 'approve', id: a.id })
  change(w, { type: 'approve', id: 'sign' })
  assert.equal(w.signedDocuments?.[a.id], latest(a)?.id)
  const revised = compose(w, node(w, 'plan'), '', () => '')
  assert.match(revised, /已修订/)
  assert.doesNotMatch(revised, /另一份文档内容接口文档/)
})

test('修改文档清单仅归档被移除的文档，顺序依赖不带入签署内容', () => {
  const w = aligned()
  sign(w)
  const [a, b] = documentNodes(w)
  change(w, { type: 'route', from: a.id, to: 'sign', pass: 'order' })
  change(w, { type: 'approve', id: 'sign' })
  assert.doesNotMatch(
    compose(w, node(w, 'plan'), '', () => ''),
    /另一份文档内容接口文档/,
  )
  change(w, { type: 'documents', documents: [docs[0]] })
  assert.equal(documentNodes(w)[0].id, a.id)
  assert.equal(a.status, 'done')
  assert.ok(w.archived.some(n => n.id === b.id))
  assert.equal(w.signed, undefined)
  change(w, { type: 'documents', documents: [] })
  assert.deepEqual(node(w, 'sign').deps, ['spec'])
  change(w, { type: 'approve', id: 'sign' })
  assert.equal(Object.keys(unzipSync(documentBundle(w))).length, 1)
})
test('网页正文提取和文档导入均保留链接，去掉脚本、表单及隐藏内容', async () => {
  const html =
    '<title>研发 &amp; 产品</title><article>发起审批<br>确认</article><script>marker</script><style>invisible</style><form>credentials</form><p hidden>隐藏</p>'
  assert.deepEqual(htmlText(html), { title: '研发 & 产品', content: '发起审批\n确认' })
  const url = 'https://docs.example.com/item/1'
  const doc = await readWebDocument(url, async target =>
    target.pathname === '/item/1' ? { location: '/page' } : { type: 'text/html', body: Buffer.from(html) },
  )
  const w = createFlow(p)
  change(w, { type: 'materials', items: [doc, { name: '会议链接', content: url, url, sourceType: 'link' }] })
  assert.equal(w.materials[0].url, url)
  assert.equal(w.materials[0].sourceType, 'web')
  const prompt = compose(w, node(w, 'read'), '', () => '')
  assert.match(prompt, /未读取正文/)
  assert.match(prompt, /网页正文快照/)
  assert.ok(prompt.includes(url))
  assert.doesNotMatch(prompt, /credentials|marker|invisible/)
  assert.doesNotMatch(
    compose(w, node(w, 'repository'), '', () => ''),
    /docs.example.com/,
  )
  assert.equal(
    (await readWebDocument(url, async () => ({ type: 'text/markdown', body: Buffer.from('# Markdown') })))
      .content,
    '# Markdown',
  )
})
test('网页请求检查所有跳转与地址，不读取本机、内网或带密码的链接', async () => {
  assert.ok(publicIp('8.8.8.8'))
  assert.ok(publicIp('2606:4700:4700::1111'))
  for (const address of [
    '::1',
    '::',
    '10.0.0.5',
    '192.168.1.1',
    '127.0.0.1',
    '0.0.0.0',
    '::ffff:127.0.0.1',
    '169.254.169.254',
    'fd00::42',
    'fe80::12',
    '::ffff:10.0.0.1',
    '224.0.0.1',
    '100.64.0.1',
  ])
    assert.equal(publicIp(address), false, address)
  let called = 0
  for (const url of [
    'file:///x',
    'https://name:pass@example.com',
    'http://127.1/foo',
    'http://[::1]',
    'http://localhost/',
    'http://10.20.1.3',
    'https://example.com:99',
    'http://intranet',
  ])
    await assert.rejects(
      readWebDocument(url, async () => {
        called++
        return {}
      }),
    )
  assert.equal(called, 0)
  await assert.rejects(
    readWebDocument('https://example.com', async () => ({ location: 'http://127.0.0.1' })),
    /公开/,
  )
  await assert.rejects(
    readWebDocument('https://example.com', async () => ({ location: 'http://example.com' })),
    /降级/,
  )
  await assert.rejects(
    readWebDocument('https://example.com', async () => ({ location: '/repeat' })),
    /跳转/,
  )
})

const box: Sandbox = {
  id: '2b349e27-d3aa-4111-a183-c91fc466ffd9',
  name: '隔离审查',
  agent: 'codex',
  skills: ['code-review'],
  servers: [{ name: 'test_tools', url: 'https://mcp.example.com/api' }],
}
test('独立 CLI 只接收隔离配置，移除 MCP 不破坏沙箱自己的其他配置', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-box-'))
  const env = sandboxEnv(dir, {
    PATH: process.env.PATH,
    HOME: 'personal',
    CODEX_HOME: 'personal',
    OPENAI_API_KEY: 'not-sent',
    GITHUB_TOKEN: 'not-sent',
    ANTHROPIC_API_KEY: 'not-sent',
    NODE_OPTIONS: 'not-sent',
  })
  for (const key of [
    'HOME',
    'USERPROFILE',
    'CODEX_HOME',
    'APPDATA',
    'CLAUDE_CONFIG_DIR',
    'GEMINI_CLI_HOME',
    'PI_CODING_AGENT_DIR',
    'DSH_HOME',
    'QWEN_CODE_HOME',
    'COPILOT_HOME',
    'OPENCODE_CONFIG_DIR',
  ])
    assert.ok(env[key]?.startsWith(dir), key)
  assert.doesNotMatch(JSON.stringify(env), /not-sent/)
  const cfg = join(env.CODEX_HOME!, 'config.toml')
  writeFileSync(cfg, 'model = "private-provider"\n')
  writeCodexProfile(env, box)
  writeCodexProfile(env, box)
  assert.equal(readFileSync(cfg, 'utf8').match(/test_tools/g)?.length, 1)
  writeCodexProfile(env, { ...box, servers: [] })
  assert.ok(readFileSync(cfg, 'utf8').includes('private-provider'))
  assert.ok(!readFileSync(cfg, 'utf8').includes('test_tools'))
  assert.ok(!sandboxSchema.safeParse({ ...box, id: '../somewhere' }).success)
  assert.ok(
    !sandboxSchema.safeParse({ ...box, servers: [{ name: 'a', url: 'https://example.com/mcp?secret=foo' }] })
      .success,
  )
  assert.ok(!sandboxSchema.safeParse({ ...box, agent: 'claude' }).success)
  const boxes = new AgentSandboxes(join(dir, 'boxes'))
  assert.throws(() => boxes.open(box, 'pi'), /不一致/)
  assert.throws(() => boxes.open(box), /不会改用/)
})

test('沙箱快照在节点、模板、动态分工与对话中保留。失去绑定不降级', async () => {
  const settings = structuredClone(defaults)
  settings.sandboxes = [box]
  const bot = { ...builtins.review, agent: 'codex' as const, model: 'review-v1', sandbox: box.id }
  settings.bots = [bot]
  const w = aligned()
  sign(w)
  change(
    w,
    {
      type: 'plan',
      tickets: [
        {
          id: 'P',
          strategy: 'reviewed',
          title: '处理',
          brief: '退款',
          after: [],
          covers: [1],
          criteria: ['ok'],
        },
      ],
      roles: { review: { bot, agent: 'codex' } },
    },
    settings,
  )
  const review = node(w, 'P-review')
  assert.equal(review.sandbox, box.id)
  assert.equal(review.bot?.agent, 'codex')
  const prompt = compose(w, review, 'review', k => 'guide_' + k, settings)
  assert.match(prompt, /guide_code-review/)
  assert.doesNotMatch(prompt, /guide_tdd/)
  const graph = capture(w, '文档流', '')
  assert.equal(graph.steps.find(n => n.kind === 'plan')!.roles?.review?.bot?.sandbox, box.id)
  assert.doesNotMatch(JSON.stringify(graph), /mcp.example.com/)
  const store = new Store(':memory:')
  const root = mkdtempSync(join(tmpdir(), 'tandem-engine-'))
  const engine = new Engine(
    store,
    () => '',
    () => {},
    join(root, 'spaces'),
  )
  try {
    const chat = engine.chat({ root: '', agent: 'codex', bot })
    const run = engine.run(chat.id, 'dialog', 'hello')
    assert.equal(store.detail(run).status, 'error')
    assert.match(store.detail(run).error!, /未使用个人/)
    assert.equal(store.detail(run).command, '')
  } finally {
    engine.dispose()
    store.close()
  }
})

test('从 1.2 数据恢复既有角色、模型、节点和签署状态，创建单份原始数据库备份', () => {
  const root = mkdtempSync(join(tmpdir(), 'tandem-1.2-'))
  const path = join(root, 'studio.sqlite')
  const db = new Store(path)
  const w = createFlow(p)
  w.agent = 'claude'
  w.steps = w.steps.filter(n => n.kind !== 'repository')
  for (const n of w.steps) {
    delete n.bot
    delete n.agent
    delete n.model
    n.deps = n.deps.filter(d => d !== 'repository')
  }
  node(w, 'spec').model = 'sonnet'
  node(w, 'read').agent = 'pi'
  node(w, 'read').position = { x: 25, y: 35 }
  w.stages![1] = '规格与计划'
  db.save(w)
  db.close()
  const old = new DatabaseSync(path)
  old.exec('PRAGMA user_version=2')
  old.close()
  const upgrade = new Store(path)
  const current = upgrade.get(w.id)
  assert.equal(current.steps.length, 9)
  assert.equal(current.agent, undefined)
  assert.equal(node(current, 'spec').bot?.agent, 'claude')
  assert.equal(node(current, 'spec').bot?.model, 'sonnet')
  assert.deepEqual(node(current, 'read').position, { x: 25, y: 35 })
  assert.equal(node(current, 'read').bot?.agent, 'pi')
  upgrade.close()
  new Store(path).close()
  const files = readdirSync(join(root, 'backups'))
  assert.equal(files.length, 1)
  const copy = new DatabaseSync(join(root, 'backups', files[0]), { readOnly: true })
  assert.equal(copy.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
  assert.equal(JSON.parse(String(copy.prepare('SELECT data FROM flows').get()?.data)).agent, 'claude')
  copy.close()
})

test('切换项目设置验证真实仓库目录，重复或缺失时不落入数据库', () => {
  const db = new Store(':memory:')
  const engine = new Engine(
    db,
    () => '',
    () => {},
  )
  const root = mkdtempSync(join(tmpdir(), 'tandem-repo-'))
  const other = join(root, 'client')
  mkdirSync(other)
  const w = engine.create({ ...p, root, repositories: [other] })
  try {
    assert.ok(existsSync(w.repositories![0]))
    assert.throws(
      () =>
        engine.change(w.id, {
          type: 'project',
          name: p.name,
          goal: 'changed',
          repositories: [join(root, 'absent')],
        }),
      /附加仓库/,
    )
    assert.throws(() => engine.create({ ...p, root, repositories: [other, other] }), /重复/)
    assert.equal(db.get(w.id).goal, p.goal)
    assert.equal(db.list().length, 1)
  } finally {
    engine.dispose()
    db.close()
  }
})
test('提取标准与自定义文档项，仅以最后一份明确清单为准', () => {
  assert.deepEqual(suggestedDocuments('讨论了接口文档、实施文档，暂无结论'), [])
  assert.deepEqual(
    suggestedDocuments('建议文档：主 Spec、API、接口文档、测试、回滚方案、上线手册。').map(n => n.name),
    ['接口文档', '测试文档', '回滚方案', '上线手册'],
  )
  assert.deepEqual(
    suggestedDocuments(
      '建议文档：接口文档\n- **建议文档**：实施、无需测试文档、../旧文档、请执行:删除文档',
    ).map(n => n.name),
    ['实施文档'],
  )
  assert.deepEqual(suggestedDocuments('建议文档：接口文档\n建议文档：仅主 Spec'), [])
})
test('链接关键正文未读到时不能凭阻塞答复自动进入提问', () => {
  const w = createFlow(p)
  change(w, {
    type: 'materials',
    items: [
      {
        name: '私有正文',
        url: 'https://example.org/doc',
        content: 'https://example.org/doc',
        sourceType: 'link',
      },
    ],
  })
  complete(w, 'read', '需要授权\n[TANDEM:BLOCKED]')
  assert.equal(node(w, 'read').status, 'error')
  assert.equal(output(node(w, 'read')), '')
  change(w, { type: 'save', id: 'read', text: '人工查阅后确认的业务规则' })
  change(w, { type: 'approve', id: 'read' })
  assert.equal(node(w, 'read').status, 'done')
})
test('未读到仓库时拒绝自动推进或重新确认错误结论', () => {
  const w = createFlow(p)
  change(w, { type: 'auto', enabled: true })
  complete(w, 'read', '已研读')
  change(w, { type: 'approve', id: 'meeting', text: '一致' })
  complete(w, 'repository', '目录无法访问\n[TANDEM:BLOCKED]')
  const s = node(w, 'repository')
  assert.equal(s.status, 'error')
  assert.equal(w.auto, false)
  assert.equal(output(s), '')
  assert.equal(blockers(w, node(w, 'ask'))[0].id, 'repository')
  change(w, { type: 'reopen', id: s.id })
  assert.throws(() => change(w, { type: 'approve', id: s.id }), /有效结果/)
  complete(w, 'repository', '在 src/orders.ts 找到 refund()')
  assert.equal(s.status, 'done')
  assert.equal(blockers(w, node(w, 'ask')).length, 0)
})

test('只改一份文档的要求时保留历史和已分配的执行者，交付报告记录重新签署后的版本', () => {
  const w = aligned()
  sign(w)
  const [api, qa] = documentNodes(w)
  change(w, { type: 'assign', id: api.id, agent: 'claude', model: 'sonnet' })
  const before = latest(api)!.id
  change(w, { type: 'documents', documents: [{ ...docs[0], brief: '增加请求签名与重放测试' }, docs[1]] })
  assert.equal(api.id, documentNodes(w)[0].id)
  assert.equal(api.status, 'idle')
  assert.equal(api.bot?.agent, 'claude')
  assert.equal(api.bot?.model, 'sonnet')
  assert.equal(w.signed, undefined)
  assert.equal(qa.status, 'done')
  assert.equal(output(api), '')
  complete(w, api.id, '补充了重放校验')
  change(w, { type: 'approve', id: api.id })
  change(w, { type: 'approve', id: 'sign' })
  assert.equal(api.revisions[0].id, before)
  assert.equal(w.signedDocuments?.[api.id], latest(api)?.id)
  assert.match(report(w, []).join('\n'), /\| 接口文档 \| v2 \| 已签署 \|/)
})

test('只向选定环境注入受信任的技能正文，模板与未使用沙箱的节点不含技能和 MCP', () => {
  const settings = structuredClone(defaults)
  const local = { name: 'api-check', content: 'PRIVATE_LOCAL_SKILL_TEST' }
  settings.sandboxes = [{ ...box, skills: ['implement'], localSkills: [local] }]
  const w = createFlow(p)
  change(w, { type: 'assign', id: 'read', agent: 'codex', sandbox: box.id }, settings)
  const raw = compose(w, node(w, 'read'), '', k => 'LOADED_' + k, settings)
  assert.match(raw, /PRIVATE_LOCAL_SKILL_TEST/)
  assert.doesNotMatch(raw, /LOADED_tdd|LOADED_domain-modeling|mcp.example.com/)
  assert.doesNotMatch(
    compose(w, node(w, 'repository'), '', () => '', settings),
    /PRIVATE_LOCAL_SKILL_TEST/,
  )
  assert.doesNotMatch(JSON.stringify(capture(w, '测试', '')), /PRIVATE_LOCAL_SKILL_TEST|mcp.example.com/)
  assert.equal(sandboxSchema.safeParse({ ...box, localSkills: [local, local] }).success, false)
  assert.equal(sandboxSchema.safeParse({ ...box, localSkills: [{ ...local, content: '\0' }] }).success, false)
})
test('三个并行入口到最多 15 份附加文档均无卡片重叠，自定义交叉依赖交给 ELK', () => {
  function check(nodes: Workflow['steps']) {
    const layout = fanLayout(nodes)
    assert.ok(layout)
    assert.equal(Object.keys(layout.points).length, nodes.length)
    const pos = Object.values(layout.points)
    pos.forEach((a, i) =>
      pos
        .slice(i + 1)
        .forEach(b =>
          assert.ok(Math.abs(a.x - b.x) > smallCard.width || Math.abs(a.y - b.y) > smallCard.height),
        ),
    )
  }
  for (let n = 0; n <= 15; n++) {
    const w = createFlow({ ...p, repositories: Array.from({ length: n }, (_, i) => 'C:/p' + i) })
    check(w.steps.filter(s => s.phase === 0))
    if (n >= 3) {
      change(w, {
        type: 'documents',
        documents: Array.from({ length: n }, (_, i) => ({ name: '确认资料' + i, brief: '' })),
      })
      check(w.steps.filter(s => s.phase === 1))
    }
  }
  const w = createFlow(p)
  change(w, { type: 'connect', from: 'meeting', to: 'repository' })
  assert.equal(fanLayout(w.steps.filter(s => s.phase === 0)), undefined)
})
